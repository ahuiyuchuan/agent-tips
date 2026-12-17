//! 只读网络服务共用的传输边界。禁止跟随重定向，避免认证头发送至其他站点。
//! @author ahui
pub mod packages;
pub mod references;
pub mod search_focus;
pub mod shell;
pub mod updates;
pub mod zentao;
use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::Value;
use std::time::Duration;

/// 为单个服务建立独立的客户端；不载入浏览器 Cookie，不忽略 TLS 证书错误。
pub fn client() -> Result<Client, String> {
    Client::builder()
        .user_agent(concat!("Agent-Tips/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(16))
        .build()
        .map_err(|_| "无法初始化网络客户端".into())
}
/// 限制单页响应体为 8 MiB，按实际接收的字节数控制动态响应。错误只透传分类，绝不包含 URL、认证头或正文。
pub async fn request(builder: RequestBuilder) -> Result<(StatusCode, Value), String> {
    const MAX: usize = 8 * 1024 * 1024;
    let error = |e: reqwest::Error| {
        if e.is_timeout() {
            "请求超时，请检查网络或 VPN"
        } else {
            "连接失败，请检查网络、地址和证书"
        }
    };
    let mut response = builder.send().await.map_err(error)?;
    let code = response.status();
    if code.is_redirection() {
        return Err("服务返回重定向，请直接配置最终地址".into());
    }
    let mut bytes = zeroize::Zeroizing::new(Vec::new());
    while let Some(part) = response.chunk().await.map_err(error)? {
        if bytes.len() + part.len() > MAX {
            return Err("单页数据过大，请联系管理员检查服务响应".into());
        }
        bytes.extend_from_slice(&part);
    }
    let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if code.is_success() && json.is_null() {
        return Err("服务未返回有效 JSON，请核实 API 地址与版本".into());
    }
    Ok((code, json))
}
