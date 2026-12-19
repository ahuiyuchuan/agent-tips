//! 来源定义与地址边界。管理员发布的目录没有更改来源、认证或外部导航目的地的能力。
//! @author ahui
use super::super::updates::HOME;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use url::{Host, Url};
use uuid::Uuid;

const OFFICIAL: &str = "official";
const NO_SOURCE: &str = "找不到该来源，请重新打开来源管理";
/// 官方来源与原文件跳转都固定到正式发布渠道。团队目录只能通过来源配置添加。
const CATALOG: &str = "https://ahuiyuchuan.github.io/agent-tips/prompts/catalog.json";

/// 认证方式只能从固定列表选择。令牌不属于此结构，禁止保存用户指定的任意请求头。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Auth {
    None,
    Bearer,
    Gitlab,
    Token,
}

/// 公开给界面的配置。hasToken 为服务端计算的标志，前端回传的值不参与授权判断。
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    #[serde(default)]
    pub(super) id: String,
    pub(super) name: String,
    pub(super) url: String,
    pub(super) auth: Auth,
    #[serde(skip_serializing_if = "Option::is_none")]
    home: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    feedback: Option<String>,
    #[serde(default)]
    has_token: bool,
    /// 仅 HTTP 保存确认时持久化，精确绑定本来源的规范化地址。旧 HTTPS 数据不新增字段。
    /// 缺失或内容失配的记录可在离线状态打开编辑，但绝不能作为已授权地址发起网络访问。
    #[serde(
        default,
        deserialize_with = "read_confirmation",
        skip_serializing_if = "Option::is_none"
    )]
    http_confirmed_url: Option<String>,
}

/// 对单个损坏的确认标志按未确认处理，不能让布尔值等无效值授权，也不应锁死整个来源列表。
/// 地址与来源本身仍要经过严格校验；类型正确但不匹配的旧记录在读取时清除。
fn read_confirmation<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<String>, D::Error> {
    let value = serde_json::Value::deserialize(input)?;
    Ok(value.as_str().map(str::to_owned))
}

const BAD_URL: &str =
    "URL:请输入完整的目录文件地址，移除账号、凭据与片段，仅可带一个 ref 或 sha 参数";
const HTTP_AUTH: &str = "AUTH_MODE:HTTP 无法安全传输访问令牌，请使用 HTTPS 地址";

/// URL 已经由标准解析器处理协议、主机、默认端口和路径。比较身份时只还原 RFC 3986 无保留字符，
/// 其余转义统一十六进制大写，例如保留 GitLab 的 %2F。实际请求及旧凭据键继续使用原 URL 拼写。
/// 同时检查严格 UTF-8 和编码后的控制符，防止编辑、分享和实际请求各自解释成不同地址。
fn address_key(address: &str) -> Result<String, String> {
    let mut key = String::with_capacity(address.len());
    let mut decoded = Vec::with_capacity(address.len());
    let mut chars = address.chars();
    while let Some(c) = chars.next() {
        if c == '%' {
            let mut digit = || chars.next().and_then(|x| x.to_digit(16)).ok_or(BAD_URL);
            let byte = (digit()? * 16 + digit()?) as u8;
            decoded.push(byte);
            if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                key.push(char::from(byte));
            } else {
                use std::fmt::Write;
                write!(key, "%{byte:02X}").map_err(|_| BAD_URL)?;
            }
        } else {
            key.push(c);
            decoded.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
        }
    }
    let readable = std::str::from_utf8(&decoded).map_err(|_| BAD_URL)?;
    if readable.chars().any(char::is_control) || readable.contains('\\') {
        return Err(BAD_URL.into());
    }
    // 已知令牌前缀和显式认证参数不能伪装在路径或 ref 内。不能据此推断任意文本中都没有机密。
    let lower = readable.to_ascii_lowercase();
    if [
        "github_pat_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "glpat-",
        "token=",
        "password=",
        "authorization=",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return Err("URL:请从地址移除访问令牌，使用 HTTPS 并单独填写只读访问令牌".into());
    }
    Ok(key)
}

/// 只检查地址的基本结构，保留旧版 HTTPS 记录的读取边界，不访问 DNS。
/// 旧版可能保存了非标准转义或末尾多余的 &。它们应能打开编辑，但不具有联网或跳转授权。
fn parse_structure(raw: &str) -> Result<Url, String> {
    if raw.chars().any(char::is_control) || raw.contains('\\') {
        return Err(BAD_URL.into());
    }
    let raw = raw.trim();
    let url = Url::parse(raw).map_err(|_| BAD_URL)?;
    let (scheme, rest) = raw.split_once("://").ok_or(BAD_URL)?;
    let authority = rest.split(['/', '?', '#']).next().ok_or(BAD_URL)?;
    if authority.is_empty()
        || !scheme.eq_ignore_ascii_case(url.scheme())
        || authority.contains('@')
        || url.host().is_none()
        || !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.as_str().len() > 2048
    {
        return Err(BAD_URL.into());
    }
    if url.query().is_some() {
        let mut params = url.query_pairs();
        if !params.next().is_some_and(|(k, v)| {
            matches!(k.as_ref(), "ref" | "sha")
                && !v.trim().is_empty()
                && !v.chars().any(char::is_control)
        }) || params.next().is_some()
        {
            return Err(BAD_URL.into());
        }
    }
    Ok(url)
}

/// 所有新配置、目录请求与外部网页都要通过本次严格校验。禁止由旧版兼容逻辑授权请求。
fn parse_address(raw: &str) -> Result<Url, String> {
    let url = parse_structure(raw)?;
    if url.port() == Some(0) || url.query().is_some_and(|query| query.contains('&')) {
        return Err(BAD_URL.into());
    }
    address_key(url.as_str())?;
    Ok(url)
}

/// HTTP 许可仅适用于用户主动配置的企业无认证来源。明确的公网 IP 和公开 GitHub 站点离线即拒绝。
/// 普通域名不在配置加载时解析，联网前必须再检查本次解析的全部地址。
fn catalog_address(raw: &str, auth: Auth) -> Result<Url, String> {
    let url = parse_address(raw)?;
    if url.scheme() == "http" {
        if auth != Auth::None {
            return Err(HTTP_AUTH.into());
        }
        match url.host().ok_or(BAD_URL)? {
            Host::Domain(host) => {
                let host = host.trim_end_matches('.');
                if host.is_empty()
                    || ["github.com", "githubusercontent.com", "github.io"]
                        .iter()
                        .any(|zone| host == *zone || host.ends_with(&format!(".{zone}")))
                {
                    return Err("HTTP:公网来源需要使用 HTTPS，请更换安全的目录地址".into());
                }
            }
            Host::Ipv4(ip) => super::transport::check_ip(ip.into())?,
            Host::Ipv6(ip) => super::transport::check_ip(ip.into())?,
        }
    }
    Ok(url)
}

/// 网页只接受用户保存的独立配置。HTTP 主页及反馈必须与已确认目录同协议、同主机、同端口。
/// 打开前还要复核 DNS，应用无法约束系统浏览器之后的解析和跳转。
fn page_address(raw: &str, catalog: &Url, field: &str) -> Result<String, String> {
    let url = parse_address(raw)
        .map_err(|_| format!("{field}:请填写完整网页地址，移除账号、凭据、片段和多余参数"))?;
    if url.scheme() == "http" && url.origin() != catalog.origin() {
        return Err(format!(
            "{field}:HTTP 网页必须和 HTTP 目录使用相同的主机和端口"
        ));
    }
    Ok(url.to_string())
}

/// 官方链接只能指向 prompts 目录的直接子文件，不能退出目录、添加外部查询或解释为协议地址。
fn official_file(path: &str) -> Result<String, String> {
    let invalid = "无效的官方提示词路径";
    let name = path
        .strip_prefix("prompts/templates/")
        .and_then(|s| s.strip_suffix(".md"))
        .or_else(|| {
            path.strip_prefix("prompts/combinations/")
                .and_then(|s| s.strip_suffix(".json"))
        })
        .ok_or(invalid)?;
    if path.len() > 240
        || name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(invalid.into());
    }
    Ok(format!("{HOME}/blob/main/{path}"))
}

impl Source {
    pub(super) fn builtin() -> Self {
        Self {
            id: OFFICIAL.into(),
            name: "官方精选".into(),
            url: CATALOG.to_owned(),
            auth: Auth::None,
            home: Some(HOME.into()),
            feedback: Some(format!("{HOME}/issues")),
            has_token: false,
            http_confirmed_url: None,
        }
    }

    pub(super) fn private(&self) -> bool {
        self.auth != Auth::None
    }
    pub(super) fn official(&self) -> bool {
        self.id == OFFICIAL
    }
    pub(super) fn same_endpoint(&self, other: &Self) -> bool {
        self.auth == other.auth
            && (self.url == other.url
                || matches!((address_key(&self.url),address_key(&other.url)), (Ok(a),Ok(b)) if a == b))
    }

    /// 离线读取配置时不要求当前内网可用，但任何 HTTP 请求、保存和网页访问前都要核实确认。
    pub(super) fn confirmed_address(&self) -> Result<Url, String> {
        let url = catalog_address(&self.url, self.auth)?;
        if url.scheme() == "http"
            && (self.official() || self.http_confirmed_url.as_deref() != Some(url.as_str()))
        {
            return Err("HTTP:请编辑来源并确认受信任的内部 HTTP 地址".into());
        }
        Ok(url)
    }

    /// 无效的旧确认记录不能进入页面、剪贴板或下一次设置保存，来源本身仍保留供用户重新确认。
    pub(super) fn discard_invalid_confirmation(&mut self) {
        if !self.url.starts_with("http://") || self.http_confirmed_url.as_ref() != Some(&self.url) {
            self.http_confirmed_url = None;
        }
    }

    /// 旧副本只能找回地址，不能代表当前用户同意继续通过未加密的网络访问。
    pub(super) fn revoke_confirmation(&mut self) {
        self.http_confirmed_url = None;
    }

    /// 仅允许打开用户先前确认的站点或本应用固定的官方位置。私有来源缺链接时不回退到公共地址。
    pub(super) fn target(
        &self,
        kind: &str,
        path: Option<&str>,
        pr: Option<u64>,
    ) -> Result<String, String> {
        let catalog = self.confirmed_address()?;
        match kind {
            "home" => self
                .home
                .as_deref()
                .map(|raw| page_address(raw, &catalog, "HOME"))
                .transpose()?,
            "feedback" => self
                .feedback
                .as_deref()
                .map(|raw| page_address(raw, &catalog, "FEEDBACK"))
                .transpose()?,
            "file" if self.official() => Some(official_file(path.ok_or("未提供来源路径")?)?),
            "pr" if self.official() => pr.filter(|p| *p > 0).map(|p| format!("{HOME}/pull/{p}")),
            _ => None,
        }
        .ok_or_else(|| "此来源未提供相应链接".into())
    }

    /// 仅在离线读取或原样保留既有条目时兼容旧版已规范化的 HTTPS 地址。
    /// 不改写路径、来源身份或凭据键。与旧版一样，账号、密码、片段及不支持的参数始终禁止。
    fn stored_https(&self) -> bool {
        self.has_token == self.private()
            && self.http_confirmed_url.is_none()
            && !self.name.is_empty()
            && self.name == self.name.trim()
            && self.name.encode_utf16().count() <= 40
            && !self.name.chars().any(char::is_control)
            && [Some(&self.url), self.home.as_ref(), self.feedback.as_ref()]
                .into_iter()
                .flatten()
                .all(|raw| {
                    parse_structure(raw)
                        .is_ok_and(|url| url.scheme() == "https" && url.as_str() == raw)
                })
    }

    fn normalized(mut self) -> Result<Self, String> {
        let name = self.name.trim();
        if name.is_empty()
            || name.encode_utf16().count() > 40
            || self.name.chars().any(char::is_control)
        {
            return Err("NAME:来源名称需为 1 至 40 个字符，不能包含控制符".into());
        }
        self.name = name.to_owned();
        let catalog = catalog_address(&self.url, self.auth)?;
        self.url = catalog.to_string();
        self.discard_invalid_confirmation();
        for (link, field) in [(&mut self.home, "HOME"), (&mut self.feedback, "FEEDBACK")] {
            *link = link
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|raw| page_address(raw, &catalog, field))
                .transpose()?;
        }
        self.has_token = self.private();
        Ok(self)
    }
}

/// 同一时间只有一个来源允许读取、刷新。关闭在线库不会清空配置。
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub(super) enabled: bool,
    pub(crate) auto_refresh: bool,
    pub(super) current: String,
    pub(super) sources: Vec<Source>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            auto_refresh: true,
            current: OFFICIAL.into(),
            sources: vec![Source::builtin()],
        }
    }
}

impl Settings {
    pub(super) fn find(&self, id: &str) -> Result<&Source, String> {
        self.sources
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| NO_SOURCE.into())
    }

    pub(super) fn active(&self, id: &str) -> Result<&Source, String> {
        if !self.enabled {
            return Err("在线提示词库已关闭".into());
        }
        if self.current != id {
            return Err(super::STALE.into());
        }
        self.find(id)
    }

    /// 反序列化时传入 None，保存时传入原配置。只有读取或完全未修改的 HTTPS 来源可按原协议保留，
    /// 防止一条旧链接使整份设置和重置备份不可读。所有新增和修改的来源必须符合当前安全规则。
    pub(super) fn validate(&self, previous: Option<&Self>) -> Result<(), String> {
        self.find(&self.current)?;
        let mut names = HashSet::new();
        let mut urls = HashSet::new();
        let mut ids = HashSet::new();
        if self.sources.len() > 51 {
            return Err("最多添加 50 个自定义来源".into());
        }
        for s in &self.sources {
            if !names.insert(s.name.to_lowercase()) {
                return Err("NAME:已存在同名来源".into());
            }
            // 旧版按标准 URL 原样判重。历史上等价转义可能已各自保存，读取时不得合并或丢掉任一凭据。
            // 旧构建可能已把正式地址保存为自定义来源。换回官方地址时保留该身份和偏好，
            // 仍按来源 ID 隔离缓存。新建或换址由 prepare 对含官方在内的全表判重。
            if !s.official() && !urls.insert(&s.url) {
                return Err("URL:已存在相同地址的来源".into());
            }
            let unchanged = previous.is_none_or(|old| old.sources.contains(s));
            let compatible = unchanged && s.stored_https();
            if !ids.insert(&s.id)
                || (!s.official() && Uuid::parse_str(&s.id).is_err())
                || (!compatible && s.clone().normalized()? != *s)
                || (s.official() && s != &Source::builtin())
            {
                return Err("来源配置不完整，请重新核对".into());
            }
            if !unchanged {
                s.confirmed_address()?;
            }
        }
        Ok(())
    }

    /// 编辑的地址或认证方式变化时分配新身份，避免来自其他仓库的同名 ID 关联已有本地副本。
    pub(super) fn prepare(&self, input: Source) -> Result<(Self, Option<Source>), String> {
        if input.official() {
            return Err("官方来源不可编辑".into());
        }
        let mut source = input.normalized()?;
        source.confirmed_address()?;
        let old = if source.id.is_empty() {
            None
        } else {
            Some(self.find(&source.id)?.clone())
        };
        if let Some(saved) = &old {
            // 等价转义不能改变凭据键或请求路径，亦不能带着已保存的令牌跳到别的实际地址。
            if saved.same_endpoint(&source) {
                source.url.clone_from(&saved.url);
                if source.url.starts_with("http://") {
                    source.http_confirmed_url = Some(source.url.clone());
                }
            }
        }
        if !old.as_ref().is_some_and(|s| s.same_endpoint(&source)) {
            // 只有新身份需要检查等价转义。改名保留已有 URL 和凭据，不要求用户先整理旧配置。
            let key = address_key(&source.url)?;
            for existing in &self.sources {
                // 旧的不规范转义不能阻止用户新增其他合法来源。自定义地址原文仍须唯一。
                if existing.id != source.id
                    && address_key(&existing.url).is_ok_and(|other| other == key)
                {
                    return Err("URL:已存在相同地址的来源".into());
                }
            }
            source.id = Uuid::new_v4().to_string();
        }
        let mut next = self.clone();
        next.current = source.id.clone();
        if let Some(item) = old
            .as_ref()
            .and_then(|old| next.sources.iter_mut().find(|s| s.id == old.id))
        {
            *item = source;
        } else {
            next.sources.push(source);
        }
        next.validate(Some(self))?;
        Ok((next, old))
    }

    /// 删除正在使用的私有来源时不自动访问官方来源。允许在关闭联网后继续配置其他来源。
    pub(super) fn without(&self, id: &str) -> Result<Self, String> {
        if self.find(id)?.official() {
            return Err("官方来源不可删除".into());
        }
        let mut next = self.clone();
        next.sources.retain(|s| s.id != id);
        if self.current == id {
            if let Some(other) = next.sources.iter().find(|s| !s.official()) {
                next.current = other.id.clone();
            } else {
                next.current = OFFICIAL.into();
                next.enabled = false;
            }
        }
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source() -> Source {
        Source {
            id: String::new(),
            name: "团队".into(),
            url: "https://git.example/team/catalog.json?ref=main".into(),
            auth: Auth::None,
            home: None,
            feedback: None,
            has_token: false,
            http_confirmed_url: None,
        }
    }

    #[test]
    fn confirmation_and_navigation_are_limited_to_the_saved_target() {
        let mut user = source();
        user.url = "HTTP://Team.Local:80/a?ref=one".into();
        let expected = "http://team.local/a?ref=one";
        assert!(Settings::default().prepare(user.clone()).is_err());
        user.http_confirmed_url = Some(expected.into());
        user.home = Some("http://TEAM.local:80/group".into());
        user.feedback = Some("https://issues.example/board".into());
        let (settings, _) = Settings::default().prepare(user).unwrap();
        let saved = settings.find(&settings.current).unwrap();
        assert_eq!(saved.url, expected);
        assert_eq!(
            saved.target("home", None, None).unwrap(),
            "http://team.local/group"
        );
        assert!(saved
            .target("file", Some("prompts/templates/test.md"), None)
            .is_err());
        let mut edited = saved.clone();
        edited.name = "团队改名".into();
        assert_eq!(
            settings.prepare(edited.clone()).unwrap().0.current,
            saved.id
        );
        for url in [
            "http://team.local/a?ref=two",
            "http://team.local:81/a?ref=one",
            "http://team.local/b?ref=one",
            "http://other/a?ref=one",
        ] {
            edited.url = url.into();
            assert!(settings.prepare(edited.clone()).is_err());
        }
        for page in [
            "http://other/issues",
            "http://team.local:81/issues",
            "http://team.local:80/@me?token=redacted",
        ] {
            let mut item = saved.clone();
            item.feedback = Some(page.into());
            assert!(settings
                .prepare(item)
                .err()
                .unwrap()
                .starts_with("FEEDBACK:"));
        }
        let mut https = source();
        https.home = Some("http://git.example/issues".into());
        assert!(Settings::default().prepare(https).is_err());
        for mode in [Auth::Token, Auth::Bearer, Auth::Gitlab] {
            assert!(catalog_address(expected, mode)
                .unwrap_err()
                .starts_with("AUTH_MODE:"));
        }
        assert!(super::super::new_token(saved, Some("draft")).is_err());
    }

    #[test]
    fn equivalent_paths_preserve_original_identity_without_merging_refs() {
        let mut initial = source();
        initial.url = "https://GIT.EXAMPLE:443/pro%6Dpts%2fcatalog.json?ref=main".into();
        let (settings, _) = Settings::default().prepare(initial).unwrap();
        let saved = settings.find(&settings.current).unwrap();
        let mut edit = saved.clone();
        edit.url = "https://git.example/prompts%2Fcatalog.json?ref=main".into();
        let (unchanged, _) = settings.prepare(edit.clone()).unwrap();
        assert_eq!(unchanged.find(&unchanged.current).unwrap().url, saved.url);
        assert_eq!(unchanged.current, settings.current);
        edit.id.clear();
        edit.name = "重复地址".into();
        assert!(settings
            .prepare(edit.clone())
            .err()
            .unwrap()
            .starts_with("URL:"));
        for distinct in [
            "prompts%2Fcatalog.json?ref=Main",
            "prompts%2Fcatalog.json?sha=main",
            "prompts/catalog.json?ref=main",
            "Prompts%2Fcatalog.json?ref=main",
        ] {
            edit.url = format!("https://git.example/{distinct}");
            assert!(settings.prepare(edit.clone()).is_ok());
        }
    }

    #[test]
    fn rejects_unsafe_destinations_and_token_parameters() {
        assert_eq!(
            Source::builtin().url,
            "https://ahuiyuchuan.github.io/agent-tips/prompts/catalog.json"
        );
        assert_eq!(
            official_file("prompts/templates/demo.md").unwrap(),
            format!("{HOME}/blob/main/prompts/templates/demo.md")
        );
        for input in [
            "ftp://a",
            "http://github.com",
            "http://raw.githubusercontent.com./demo",
            "http://owner.github.io/path",
            "http://0xA9FEA9FE",
            "http://[::ffff:203.0.113.1]",
            "http://team:0/path",
            "https://user@host/",
            "https://@host/",
            "https:///host/",
            "https:host/path://example",
            "https://host/%00",
            "https://host/%fe",
            "https://host/%",
            "https://host/?ref=main%0A",
            "https://host/?ref=main&",
            "https://host/?ref=  ",
            "https://host/?ref=token%3Ddemo",
            "https://host/%67hp_placeholder",
            "https://host/\r",
            "https://x@a",
            "https://user:pass@a",
            "https://host/?token=x",
            "https://host/#abc",
            "https://host/?ref=a&token=b",
            "https://host/?ref=a&sha=b",
            "https://host/?%74oken=abc",
            "https:\\host",
        ] {
            assert!(catalog_address(input, Auth::None).is_err());
        }
        assert!(catalog_address(
            "https://git.example:8443/api/team%2Ffile/raw?ref=feature%2Fv2",
            Auth::Bearer
        )
        .is_ok());
        assert!(source().target("pr", None, Some(1)).is_err());
        assert!(source().target("feedback", None, None).is_err());
        assert!(official_file("prompts/templates/demo-2.md").is_ok());
        for bad in [
            "prompts/templates/../a.md",
            "prompts/combinations/%2f.json",
            "file:///x.md",
            "prompts/templates/x.md?test=1",
        ] {
            assert!(official_file(bad).is_err());
        }
    }

    #[test]
    fn changes_are_isolated_and_cannot_replace_official() {
        let initial = Settings::default();
        assert!(initial.without(OFFICIAL).is_err());
        assert!(initial.prepare(Source::builtin()).is_err());
        let (first, _) = initial.prepare(source()).unwrap();
        assert!(first.prepare(source()).is_err());
        let mut edited = first.find(&first.current).unwrap().clone();
        edited.name = "新名称".into();
        let (renamed, _) = first.prepare(edited.clone()).unwrap();
        assert_eq!(renamed.current, first.current);
        edited.auth = Auth::Token;
        let (changed, _) = first.prepare(edited).unwrap();
        assert_ne!(changed.current, first.current);
        let removed = changed.without(&changed.current).unwrap();
        assert!(!removed.enabled);
        assert!(removed.active(OFFICIAL).is_err());
    }
}
