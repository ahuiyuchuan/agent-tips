//! 只读目录传输。响应中的链接、认证指令、脚本和嵌套地址一律不参与网络访问。
//! @author ahui
use super::{credentials::Secret, Auth, Cache, Source};
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::{HeaderValue, ACCEPT, AUTHORIZATION, ETAG, IF_NONE_MATCH},
    RequestBuilder, StatusCode,
};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::{Host, Url};
use zeroize::Zeroizing;

const MAX: usize = 5 * 1024 * 1024;
const TOO_LARGE: &str = "SIZE:目录超过 5 MiB，请联系来源维护者精简内容";
const INVALID: &str = "FORMAT:目录格式不正确，请联系来源维护者检查 catalog.json";
const DNS: &str = "DNS:无法解析该域名，请检查地址并确认已连接公司内网或 VPN";
const EXTERNAL: &str = "HTTP:HTTP 仅限内网或本机，公网来源需要使用 HTTPS";

/// 只允许明确的 RFC 1918、ULA 与回环。IPv4 映射先还原再判断，IPv6 过渡地址不作为私网。
/// 常见链路本地和运营商共享地址不在名单内；另排除使用 ULA 的云元数据地址。
pub(super) fn check_ip(ip: IpAddr) -> Result<(), String> {
    let allowed = match ip.to_canonical() {
        IpAddr::V4(v4) => v4.is_private() || v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || (v6.is_unique_local() && v6.segments() != [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254])
        }
    };
    if allowed {
        Ok(())
    } else {
        Err(EXTERNAL.into())
    }
}

/// 一个请求一个解析器。除了本次已核验的域名与全部候选地址，不存在回退到系统 DNS 的路径。
/// 保留原始 URL 和 Host，避免改写成 IP 后访问不同的虚拟主机。
struct PinnedHost {
    host: String,
    addresses: Vec<SocketAddr>,
}

impl Resolve for PinnedHost {
    fn resolve(&self, name: Name) -> Resolving {
        let matches = name.as_str().eq_ignore_ascii_case(&self.host);
        let addresses = self.addresses.clone();
        Box::pin(async move {
            if !matches {
                return Err("unapproved host".into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

/// 混合解析结果整体拒绝。空集合属于暂时性解析失败，绝不能尝试不带限制的二次解析。
fn permitted_addresses(addresses: &[SocketAddr]) -> Result<(), String> {
    if addresses.is_empty() {
        return Err(DNS.into());
    }
    let permitted = addresses
        .iter()
        .filter(|a| check_ip(a.ip()).is_ok())
        .count();
    if permitted == 0 {
        return Err(EXTERNAL.into());
    }
    if permitted != addresses.len() {
        return Err("HTTP:域名同时指向内网和不允许的地址，请使用 HTTPS 或联系管理员".into());
    }
    Ok(())
}

/// 在配置锁和 SQLite 事务之外解析。调用方的取消信号同时覆盖 DNS、建立连接和响应体读取。
/// 离线确认保存仅能容忍暂时无法解析，任何已知的越界结果仍必须拒绝。
async fn http_target(url: &Url, allow_offline: bool) -> Result<Option<PinnedHost>, String> {
    if url.scheme() != "http" {
        return Ok(None);
    }
    match url.host().ok_or(EXTERNAL)? {
        Host::Ipv4(ip) => check_ip(ip.into())?,
        Host::Ipv6(ip) => check_ip(ip.into())?,
        Host::Domain(host) => {
            let port = url.port_or_known_default().ok_or(EXTERNAL)?;
            let lookup = tokio::net::lookup_host((host, port));
            let addresses: Vec<_> = match tokio::time::timeout(Duration::from_secs(6), lookup).await
            {
                Ok(Ok(addrs)) => addrs.collect(),
                _ => Vec::new(),
            };
            if allow_offline && addresses.is_empty() {
                return Ok(None);
            }
            permitted_addresses(&addresses)?;
            return Ok(Some(PinnedHost {
                host: host.into(),
                addresses,
            }));
        }
    }
    Ok(None)
}

/// 仅用于新配置保存或主动打开内部网页，不访问目录、不缓存 DNS；下次请求仍需重新检查。
pub(super) async fn validate_target(url: &Url, allow_offline: bool) -> Result<(), String> {
    http_target(url, allow_offline).await.map(|_| ())
}

/// 令牌仅从显式输入或与来源精确匹配的本机凭据读取。禁止自动重定向及 URL 凭据。
pub(super) async fn request(
    source: &Source,
    key: Option<&Secret>,
    etag: Option<&str>,
) -> Result<RequestBuilder, String> {
    let url = source.confirmed_address()?;
    let client = if url.scheme() == "http" {
        if key.is_some() {
            return Err("AUTH_MODE:HTTP 无法安全传输访问令牌，请使用 HTTPS 地址".into());
        }
        let mut builder = super::super::client_builder(false).no_proxy();
        if let Some(target) = http_target(&url, false).await? {
            builder = builder.dns_resolver(Arc::new(target));
        }
        builder.build().map_err(|_| "无法初始化网络客户端")?
    } else {
        super::super::build_client(!source.official())?
    };
    let accept =
        if url.host_str() == Some("api.github.com") || url.path().contains("/api/v3/repos/") {
            "application/vnd.github.raw+json"
        } else {
            "application/json, text/plain;q=0.9, */*;q=0.1"
        };
    let mut req = client.get(url).header(ACCEPT, accept);
    if source.private() {
        let token = key.ok_or(super::credentials::MISSING)?.token()?;
        let (name, prefix) = match source.auth {
            Auth::Bearer => (AUTHORIZATION.as_str(), "Bearer "),
            Auth::Token => (AUTHORIZATION.as_str(), "token "),
            Auth::Gitlab => ("private-token", ""),
            Auth::None => return Err("来源认证配置不一致".into()),
        };
        let value = Zeroizing::new(format!("{prefix}{token}"));
        let mut header =
            HeaderValue::from_str(&value).map_err(|_| "TOKEN:请检查只读访问令牌格式")?;
        header.set_sensitive(true);
        req = req.header(name, header);
    }
    if let Some(etag) = etag {
        req = req.header(IF_NONE_MATCH, etag);
    }
    Ok(req)
}

/// 只输出固定分类，不传递 reqwest 错误、URL、服务端正文或底层系统细节。
/// 安全握手期间的无效数据也可能是服务端协议配置错误，避免武断断言是证书到期。
fn network_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        return "NETWORK:暂时无法连接来源，请检查网络、公司 VPN 或服务地址".into();
    }
    if e.is_connect() && e.url().is_some_and(|url| url.scheme() == "https") {
        let mut chain = std::error::Error::source(&e);
        while let Some(cause) = chain {
            if cause
                .downcast_ref::<std::io::Error>()
                .is_some_and(|err| err.kind() == std::io::ErrorKind::InvalidData)
            {
                return "CERT:无法建立安全连接，请联系管理员检查服务器证书和企业信任配置".into();
            }
            chain = cause.source();
        }
    }
    "NETWORK:无法读取目录，请检查网络、公司 VPN、服务地址及证书".into()
}

/// 试连与刷新走同一条安全路径。将 DNS 耗时纳入 16 秒总预算，维持原请求超时上限。
pub(super) async fn download(
    source: &Source,
    key: Option<&Secret>,
    previous: Option<Cache>,
) -> Result<Cache, String> {
    tokio::time::timeout(Duration::from_secs(16), async {
        let etag = previous.as_ref().and_then(|c| c.etag.as_deref());
        let builder = request(source, key, etag).await?;
        fetch(builder, source.private(), previous).await
    })
    .await
    .map_err(|_| "NETWORK:暂时无法连接来源，请检查网络、公司 VPN 或服务地址")?
}

/// 限制实际接收大小，不能依赖服务器声明的长度。304 只复用同一身份、同一地址已验证的缓存。
/// Rust 先核实目录外层，字段、组合依赖和变量语义由前端共享校验器再次验证后显式接受。
pub(super) async fn fetch(
    request: RequestBuilder,
    private: bool,
    previous: Option<Cache>,
) -> Result<Cache, String> {
    let mut response = request.send().await.map_err(network_error)?;
    let status = response.status();
    let checked_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "请检查本机系统时间")?
        .as_millis() as u64;
    let etag = response
        .headers()
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .filter(|s| {
            s.len() <= 1024 && s.ends_with('"') && (s.starts_with('"') || s.starts_with("W/\""))
        })
        .map(str::to_owned);
    match status {
        StatusCode::NOT_MODIFIED => {
            let mut cache = previous
                .filter(|c| c.etag.is_some())
                .ok_or("未找到对应的已验证缓存，请重新刷新")?;
            cache.etag = etag.or(cache.etag);
            cache.checked_at = checked_at;
            return Ok(cache);
        }
        StatusCode::OK => {}
        // 私有 Git 服务可能用 404 隐藏未授权资源。拒绝继续显示旧账号缓存，但不要断言令牌已过期。
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            let prefix = if private {
                "AUTH"
            } else if status == StatusCode::NOT_FOUND {
                "NOT_FOUND"
            } else {
                "DENIED"
            };
            let message = match status {
                StatusCode::UNAUTHORIZED if private => "无法验证访问令牌，请检查令牌是否有效",
                StatusCode::UNAUTHORIZED => "此目录需要认证，请使用 HTTPS 并配置只读访问令牌",
                StatusCode::FORBIDDEN => "当前账号可能没有读取权限，请检查仓库授权",
                _ => "无法访问目录，请检查仓库权限、文件路径和分支名称",
            };
            return Err(format!("{prefix}:{message}"));
        }
        StatusCode::TOO_MANY_REQUESTS => {
            return Err("RATE:当前来源限制了请求频率，请稍后再试".into())
        }
        code if code.is_redirection() => {
            return Err("REDIRECT:目录地址发生重定向，请填写能够直接读取目录的最终地址".into())
        }
        code if code.is_server_error() => {
            return Err("NETWORK:来源服务暂时不可用，请稍后重试或联系管理员".into())
        }
        _ => return Err("DENIED:来源拒绝了读取请求，请检查服务地址和仓库权限".into()),
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX as u64)
    {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(part) = response.chunk().await.map_err(network_error)? {
        if bytes.len() + part.len() > MAX {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&part);
    }
    let catalog: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| {
        // HTML 可能是普通浏览页或登录页，只根据常见标签提供建议，绝不展示原始正文。
        let start = bytes.trim_ascii_start();
        if start.starts_with(b"<") {
            "FORMAT:当前地址返回网页，可能需要登录，请使用文件读取接口并核对认证方式"
        } else {
            INVALID
        }
    })?;
    if catalog.get("schemaVersion").is_none()
        && catalog["content"].is_string()
        && catalog["encoding"].is_string()
        && (catalog["path"].is_string() || catalog["file_path"].is_string())
    {
        return Err("FORMAT:当前接口返回文件信息，请使用能直接读取文件内容的地址".into());
    }
    if !catalog["schemaVersion"].is_u64() {
        return Err(INVALID.into());
    }
    if catalog["schemaVersion"] != 1 {
        return Err("VERSION:当前软件暂不支持该目录版本，请检查软件更新".into());
    }
    if !catalog["prompts"].is_array() || !catalog["combinations"].is_array() {
        return Err(INVALID.into());
    }
    Ok(Cache {
        catalog,
        checked_at,
        etag,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 不尝试连接这些地址。合成 DNS 答案验证全部许可、禁止混合、下次重新校验和禁止回退。
    #[test]
    fn only_this_resolution_can_be_used_for_http() {
        let addresses = vec![
            "10.2.3.4:80".parse().unwrap(),
            "[fd12::42]:80".parse().unwrap(),
        ];
        assert!(permitted_addresses(&addresses).is_ok());
        assert!(permitted_addresses(&[]).unwrap_err().starts_with("DNS:"));
        let external = "203.0.113.1:80".parse().unwrap();
        assert!(permitted_addresses(&[addresses[0], external])
            .unwrap_err()
            .starts_with("HTTP:"));
        assert!(permitted_addresses(&[external]).is_err());
        let pin = PinnedHost {
            host: "team.invalid".into(),
            addresses: addresses.clone(),
        };
        tauri::async_runtime::block_on(async {
            let actual: Vec<_> = pin
                .resolve("team.invalid".parse().unwrap())
                .await
                .unwrap()
                .collect();
            assert_eq!(actual, addresses);
            assert!(pin.resolve("other.invalid".parse().unwrap()).await.is_err());
        });
    }

    #[test]
    fn mapped_ips_and_special_ranges_cannot_evade_scope() {
        for value in [
            "127.0.0.1",
            "127.1.1.1",
            "10.3.4.5",
            "172.16.0.1",
            "172.31.1.1",
            "192.168.10.1",
            "::1",
            "fc00::1",
            "fdff::12",
            "::ffff:10.1.0.1",
            "::ffff:127.0.0.1",
        ] {
            assert!(check_ip(value.parse().unwrap()).is_ok(), "{value}");
        }
        for value in [
            "0.0.0.0",
            "255.255.255.255",
            "172.15.255.255",
            "172.32.0.1",
            "192.0.2.5",
            "100.100.100.200",
            "169.254.169.254",
            "224.0.0.1",
            "8.8.8.8",
            "::",
            "fe80::1",
            "ff02::1",
            "fd00:ec2::254",
            "::ffff:169.254.169.254",
            "::ffff:8.8.8.8",
            "::10.1.0.1",
            "2001:db8::1",
        ] {
            assert!(check_ip(value.parse().unwrap()).is_err(), "{value}");
        }
    }
}
