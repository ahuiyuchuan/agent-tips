//! 禅道开源版 18.12 REST v1。user 的 task、bug 字段委托 my.work，保留服务端
//! 对多人任务、执行状态和权限的判定；不遍历产品、执行或逐条读取详情。
//! @author ahui
use super::{client, request};
use reqwest::{header::HeaderValue, Client};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio_util::sync::CancellationToken;
use url::Url;
use zeroize::{Zeroize, Zeroizing};

const CANCELLED: &str = "连接已切换，本次请求已取消";
const EXPIRED: &str = "禅道登录已过期，请重新登录";
const INVALID: &str = "禅道响应不完整或版本不兼容，请核实开源版 18.12 的 REST v1 权限";
const VAULT: &str = "系统凭据管理器不可用，请检查当前 Windows 用户权限";
const RECOVERY_PAUSE_FAILED: &str =
    "登录失败，未能保存暂停自动登录的状态，请检查 Windows 凭据管理器";
/// 首次加载和手动翻页的固定批次大小。首屏直接加载 100 条，减少用户重复点击。
const LIMIT: u32 = 100;

#[derive(Deserialize)]
pub struct Login {
    server: String,
    account: String,
    password: String,
    remember: bool,
    restore: bool,
    /// 仅本次用户操作有效，不存入数据库。
    allow_http: bool,
    /// 仅用户明确同意本次登录和后续自动恢复时提供。旧客户端缺省不授权。
    #[serde(default)]
    allow_http_restore: bool,
    #[serde(default)]
    binding: Option<String>,
}
#[derive(Deserialize, Serialize)]
struct StoredCredential {
    server: String,
    account: String,
    token: String,
    #[serde(default)]
    password: Option<String>,
    /// 与此条 Windows 凭据中的规范化地址、账号一起保存，旧记录只能恢复 HTTP 令牌。
    #[serde(default)]
    http_restore: bool,
    #[serde(default)]
    binding: Option<String>,
    #[serde(default)]
    recovery_disabled: bool,
}
/// 从 Windows 凭据管理器临时送回设置表单的登录信息，不写入应用配置或日志。
#[derive(Serialize)]
pub struct RememberedCredentials {
    account: String,
    password: String,
}
impl Drop for RememberedCredentials {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}
#[derive(Clone, Serialize)]
pub struct Session {
    server: String,
    account: String,
    name: String,
    /// 当前会话可用但系统凭据写入失败时，前端应提示用户核实下次自动恢复。
    warning: Option<String>,
    generation: u32,
    binding: Option<String>,
}
#[derive(Serialize)]
pub struct Page {
    tasks: Vec<Issue>,
    bugs: Vec<Issue>,
    task_total: u32,
    bug_total: u32,
}
#[derive(Serialize)]
struct Issue {
    id: u64,
    title: String,
    status: String,
    priority: String,
    project: String,
    product: String,
    execution: String,
    deadline: String,
    link: String,
}
/// 唯一活跃的连接只保留敏感请求头，不保存账号口令。
#[derive(Clone)]
struct Auth {
    session: Session,
    token: HeaderValue,
    http: Client,
    /// 只允许本会话实际记住的身份用于待办请求过期后的恢复。
    remembered: bool,
    /// 同一身份并发收到 401 时只允许一笔换取请求。
    renewal: Arc<tokio::sync::Mutex<()>>,
}
#[derive(Default)]
struct Inner {
    generation: u32,
    cancel: CancellationToken,
    active: Option<Arc<Auth>>,
}
impl Inner {
    /// 只注销内存会话并撤销旧请求。重置提示词库时保留系统凭据供原始备份恢复后使用。
    fn detach(&mut self) {
        self.cancel.cancel();
        self.active = None;
        self.cancel = CancellationToken::new();
        self.generation = self.generation.wrapping_add(1);
    }
}
#[derive(Default)]
pub struct Connection(Mutex<Inner>);

/// 只接受 HTTP(S) 站点或子目录，剥离用户从首页复制的 index.php，拒绝带凭据、查询和片段的地址。
fn base(server: &str) -> Result<String, String> {
    let msg = "请填写完整的 HTTP(S) 站点根地址，可包含端口和子目录";
    let mut url = Url::parse(server.trim()).map_err(|_| msg)?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(msg.into());
    }
    if url.path().ends_with("/index.php") {
        url.path_segments_mut().map_err(|_| msg)?.pop();
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}
/// 手动 HTTP 登录必须确认。自动恢复先校验旧令牌，再按凭据中独立记录的授权判断密码用途。
fn http_consent_missing(server: &str, allow_http: bool, restore: bool) -> bool {
    server.starts_with("http:") && !allow_http && !restore
}
fn detail_url(server: &str, kind: &str, id: u64) -> String {
    format!("{server}/index.php?m={kind}&f=view&{kind}ID={id}")
}
/// 18.12 未认证的 user 入口会返回 401。只检查连通性，不重用已有登录。
pub async fn test(server: &str) -> Result<(), String> {
    let (code, body) = request(client()?.get(format!("{}/api.php/v1/user", base(server)?))).await?;
    match code.as_u16() {
        401 if body.is_object() => Ok(()),
        200 if body["profile"]["account"].is_string() => Ok(()),
        403 => Err("接口访问被拒绝，请检查权限".into()),
        _ => Err(format!("未识别禅道 v1 用户接口（HTTP {code}）")),
    }
}
fn vault() -> Result<keyring::Entry, String> {
    if !cfg!(windows) {
        return Err("此构建仅支持在 Windows 记住账号和密码".into());
    }
    keyring::Entry::new("com.ahui.agenttips.zentao", "active").map_err(|_| VAULT.into())
}
impl Drop for StoredCredential {
    fn drop(&mut self) {
        self.token.zeroize();
        if let Some(password) = self.password.as_mut() {
            password.zeroize();
        }
    }
}
impl StoredCredential {
    /// 旧版本仅保存站点、账号、令牌三元组。地址、端口、子目录及指定账号必须精确匹配。
    fn parse(
        raw: &str,
        server: &str,
        account: &str,
        binding: Option<&str>,
    ) -> Result<Self, String> {
        let record = serde_json::from_str::<Self>(raw)
            .or_else(|_| {
                let (server, account, token) =
                    serde_json::from_str::<(String, String, String)>(raw)?;
                Ok::<_, serde_json::Error>(Self {
                    server,
                    account,
                    token,
                    password: None,
                    http_restore: false,
                    binding: None,
                    recovery_disabled: false,
                })
            })
            .map_err(|_| "保存的登录信息不可用，请重新登录")?;
        if record.server != server
            || record.account.is_empty()
            || (record.binding.is_some() && record.binding.as_deref() != binding)
            || (!record.recovery_disabled && record.token.is_empty())
            || (!account.is_empty() && record.account != account)
        {
            return Err("保存的登录与当前站点或账号不一致".into());
        }
        let mut record = record;
        // 旧凭据仍可验证令牌，但其中没有本机绑定的口令不得自动发送。
        if record.binding.is_none() && record.password.is_some() {
            record.password = None;
            record.http_restore = false
        }
        Ok(record)
    }
    fn load(server: &str, account: &str, binding: Option<&str>) -> Result<Self, String> {
        let raw = Zeroizing::new(vault()?.get_password().map_err(|e| match e {
            keyring::Error::NoEntry => "没有可恢复的登录，请使用账号登录",
            _ => VAULT,
        })?);
        Self::parse(&raw, server, account, binding)
    }
    fn save(&self) -> Result<(), String> {
        let raw = Zeroizing::new(serde_json::to_string(self).map_err(|_| VAULT)?);
        vault()?.set_password(&raw).map_err(|_| VAULT.into())
    }
    /// HTTP 与 HTTPS 都只在服务器明确拒绝旧令牌后调用一次。没有针对当前身份的授权就停止。
    fn recovery_password(&self, allow_http: bool) -> Option<&str> {
        self.password.as_deref().filter(|p| {
            !p.is_empty()
                && !self.recovery_disabled
                && (self.server.starts_with("https:") || (self.http_restore && allow_http))
        })
    }
}

const REJECTED: &str = "登录失败，请检查账号、密码或账号锁定状态";
/// 状态码本身无法区分过期令牌、权限与代理拦截。只在本地匹配错误，不透传原文。
fn response_marker(body: &Value) -> String {
    ["error", "message", "code", "status"]
        .into_iter()
        .filter_map(|key| body.get(key).and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}
fn expired_token(body: &Value) -> bool {
    // 禅道 18.12 的 framework/api/entry.class.php 在 isLogon() 失败时调用
    // sendError(401, 'Unauthorized')，正文只有 error 字段。仅接受用户接口的精确格式，
    // 不把其他接口的 401、代理页面或带权限说明的响应当成口令恢复依据。
    if body.as_object().is_some_and(|obj| obj.len() == 1) && body["error"] == "Unauthorized" {
        return true;
    }
    let text = response_marker(body);
    text.contains("token expired")
        || text.contains("expired token")
        || text.contains("invalid token")
        || text.contains("令牌已过期")
        || text.contains("令牌无效")
}
fn rejected_password(body: &Value) -> bool {
    let text = response_marker(body);
    // tokens 接口还会返回剩余次数或锁定提示，不能让下次启动继续消耗尝试次数。
    text.contains("invalid credential")
        || text.contains("incorrect password")
        || text.contains("wrong password")
        || text.contains("账号或密码")
        || text.contains("密码错误")
        || text.contains("请检查您的用户名或密码")
        || text.contains("次尝试机会")
        || text.contains("密码尝试次数太多")
        || text.contains("please check your account and password")
        || text.contains("you can try ")
        || text.contains("unlock your account")
}
/// 手动认证与令牌过期共用单次换取流程。临时故障和不明确响应不会误删保存的身份。
async fn exchange(
    http: &Client,
    server: &str,
    account: &str,
    password: &str,
    cancel: &CancellationToken,
) -> Result<Zeroizing<String>, String> {
    let req = http
        .post(format!("{server}/api.php/v1/tokens"))
        .json(&json!({"account":account,"password":password}));
    let (code, body) = tokio::select! { biased; _=cancel.cancelled()=>return Err(CANCELLED.into()), result=request(req)=>result? };
    if matches!(code.as_u16(), 400 | 401) && rejected_password(&body) {
        return Err(REJECTED.into());
    }
    if code.as_u16() == 401 {
        return Err("登录响应无法确认账号密码是否有效，请检查禅道连接后重试".into());
    }
    if code.as_u16() == 403 {
        return Err("登录被拒绝，请检查账号权限".into());
    }
    if !code.is_success() {
        return Err(INVALID.into());
    }
    Ok(Zeroizing::new(
        body["token"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID)?
            .to_owned(),
    ))
}
/// 保持令牌仅在请求头和凭据管理器中可用，调试信息中不可见。
fn token_header(secret: &str) -> Result<HeaderValue, String> {
    let mut token = HeaderValue::from_str(secret).map_err(|_| INVALID)?;
    token.set_sensitive(true);
    Ok(token)
}
/// 关闭记忆时只移除本应用的专有凭据，不触及浏览器或其他客户端的登录。
fn forget() -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    match vault()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(VAULT.into()),
    }
}
fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse().ok())
}
fn field(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
fn label(v: &Value, name: &str, id: &str) -> String {
    let text = field(&v[name]);
    if !text.is_empty() {
        return text;
    }
    number(&v[id])
        .filter(|n| *n > 0)
        .map(|n| format!("#{n}"))
        .unwrap_or_default()
}
/// 只投影列表所需字段。18.12 在同页合并父子任务，children 可能是按 ID 索引的对象。
fn issues(server: &str, kind: &str, data: &Value) -> Result<(u32, Vec<Issue>), String> {
    let total = number(&data["total"])
        .and_then(|n| u32::try_from(n).ok())
        .ok_or(INVALID)?;
    let rows = data[format!("{kind}s")].as_array().ok_or(INVALID)?;
    let mut flat = Vec::new();
    for row in rows {
        flat.push(row);
        if kind == "task" {
            match &row["children"] {
                Value::Array(children) => flat.extend(children),
                Value::Object(children) => flat.extend(children.values()),
                Value::Null => (),
                _ => return Err(INVALID.into()),
            }
        }
    }
    let mut items = Vec::new();
    for row in flat {
        let id = number(&row["id"]).filter(|i| *i > 0).ok_or(INVALID)?;
        let title = field(&row[if kind == "task" { "name" } else { "title" }]);
        let mut status = field(&row["statusName"]);
        if status.is_empty() {
            status = field(&row["status"])
        }
        if title.trim().is_empty() || status.is_empty() {
            return Err(INVALID.into());
        }
        let date = field(&row["deadline"]);
        items.push(Issue {
            id,
            title,
            status,
            priority: field(&row["pri"]),
            project: label(row, "projectName", "project"),
            product: label(row, "productName", "product"),
            execution: label(row, "executionName", "execution"),
            deadline: if date.starts_with("0000-") {
                String::new()
            } else {
                date
            },
            link: detail_url(server, kind, id),
        });
    }
    Ok((total, items))
}
fn parse_page(server: &str, body: &Value, page: u32, limit: u32) -> Result<Page, String> {
    // 无 my.work 权限时该版本可返回空数组；显式检查权限，不能把它当作零待办。
    let permission = &body["rights"]["rights"]["my"]["work"];
    if body["rights"]["admin"] != true
        && !(permission == true || number(permission).is_some_and(|v| v > 0))
    {
        return Err("当前账号缺少地盘待处理权限或无法核实权限".into());
    }
    let (task_total, mut tasks) = issues(server, "task", &body["task"])?;
    let (bug_total, mut bugs) = issues(server, "bug", &body["bug"])?;
    let start = (page - 1) * limit;
    if start >= task_total.max(bug_total) && page > 1 {
        return Err("页码已失效，请刷新列表".into());
    }
    for (total, rows) in [(task_total, &mut tasks), (bug_total, &mut bugs)] {
        // 两类待办共享页码。兼容短列表越界时服务端将页码限制在末页的行为。
        if page > 1 && start >= total {
            rows.clear();
        }
        let expected = total.saturating_sub(start).min(limit) as usize;
        if rows.len() != expected
            || rows
                .iter()
                .map(|i| i.id)
                .collect::<std::collections::HashSet<_>>()
                .len()
                != rows.len()
        {
            return Err("分页数据不完整或已变更，请刷新列表".into());
        }
    }
    Ok(Page {
        tasks,
        bugs,
        task_total,
        bug_total,
    })
}
/// 每个请求使用同一固定身份，在接收响应后再次验证 profile，避免账号切换后混用数据。
async fn user(
    http: &Client,
    server: &str,
    token: &HeaderValue,
    page: Option<(u32, u32)>,
) -> Result<Value, String> {
    let mut req = http
        .get(format!("{server}/api.php/v1/user"))
        .header("Token", token.clone());
    if let Some((page, limit)) = page {
        req = req.query(&[
            ("fields", "task,bug,rights"),
            ("type", "assignedTo"),
            ("order", "id_desc"),
            ("page", &page.to_string()),
            ("limit", &limit.to_string()),
        ]);
    }
    let (code, body) = request(req).await?;
    match code.as_u16() {
        200 if body["profile"]["account"].is_string() => Ok(body),
        401 if expired_token(&body) => Err(EXPIRED.into()),
        401 => Err("无法确认禅道登录状态，请检查服务器地址和访问权限".into()),
        403 => Err("账号没有查看权限".into()),
        502..=504 => Err("禅道服务暂时不可用，请稍后重试".into()),
        _ => Err(INVALID.into()),
    }
}

/// 并发待办请求共享同一笔令牌续期。等待期间允许连接切换或退出及时取消。
async fn renewal_guard<'a>(
    auth: &'a Auth,
    cancel: &CancellationToken,
) -> Result<(tokio::sync::MutexGuard<'a, ()>, bool), String> {
    match auth.renewal.try_lock() {
        Ok(guard) => Ok((guard, false)),
        Err(_) => {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => Err(CANCELLED.into()),
                guard = auth.renewal.lock() => Ok((guard, true)),
            }
        }
    }
}

impl Connection {
    fn state(&self) -> Result<MutexGuard<'_, Inner>, String> {
        self.0.lock().map_err(|_| "连接状态异常，请重启应用".into())
    }
    /// 网络响应与切换账号可能同时到达。校验后持锁完成凭据变更，防止旧响应清除新登录。
    fn current_state(&self, generation: u32) -> Result<MutexGuard<'_, Inner>, String> {
        let state = self.state()?;
        if state.generation != generation {
            return Err(CANCELLED.into());
        }
        Ok(state)
    }
    /// 自动恢复被服务器拒绝且暂停状态无法持久化时，只关闭当前会话的自动尝试。
    fn disable_recovery(&self, generation: u32, auth: &Arc<Auth>) -> Result<(), String> {
        let mut state = self.current_state(generation)?;
        if state
            .active
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, auth))
        {
            state.active = Some(Arc::new(Auth {
                remembered: false,
                ..(**auth).clone()
            }));
        }
        Ok(())
    }
    /// 切换时先取消旧网络 Future，互斥锁只用于本地状态和凭据变更，不跨越 await。
    fn reset(&self, clear: bool) -> Result<(u32, CancellationToken), String> {
        let mut state = self.state()?;
        state.detach();
        if clear {
            forget()?
        }
        Ok((state.generation, state.cancel.clone()))
    }
    /// 登录准备阶段只记录当前会话代次和取消令牌，认证失败时不改变活跃会话。
    fn candidate(&self) -> Result<(u32, CancellationToken), String> {
        let state = self.state()?;
        Ok((state.generation, state.cancel.clone()))
    }
    pub fn logout(&self) -> Result<(), String> {
        self.reset(true).map(|_| ())
    }
    /// 结束内存会话但保留用户明确记住的系统凭据，供下次启动继续恢复。
    pub fn sign_out(&self) -> Result<(), String> {
        self.reset(false).map(|_| ())
    }
    /// 只按当前规范化站点和绑定读取系统凭据，供桌面设置表单恢复已记住的输入。
    pub fn remembered_credentials(
        &self,
        server: &str,
        binding: Option<&str>,
    ) -> Result<Option<RememberedCredentials>, String> {
        let server = base(server)?;
        match StoredCredential::load(&server, "", binding) {
            Ok(record) => Ok(record
                .password
                .as_ref()
                .map(|password| RememberedCredentials {
                    account: record.account.clone(),
                    password: password.clone(),
                })),
            Err(error)
                if error == "没有可恢复的登录，请使用账号登录"
                    || error == "保存的登录与当前站点或账号不一致" =>
            {
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }
    /// 关闭凭据记忆时只清理系统凭据，保留当前内存会话继续可用。
    pub fn forget_credentials(&self) -> Result<(), String> {
        let mut state = self.state()?;
        // 使尚未返回的恢复请求失效，保留已经验证的内存身份和代次。
        state.cancel.cancel();
        state.cancel = CancellationToken::new();
        if let Some(active) = state.active.as_mut() {
            Arc::make_mut(active).remembered = false;
        }
        // 和登录提交使用同一把锁，避免在释放锁后误删刚保存的新身份。
        forget()
    }
    /// 仅在出厂重置最终提交时短暂阻止旧登录写回。失败时保留会话，成功后不调用清除凭据的退出命令。
    pub(crate) fn commit_factory_reset(
        &self,
        commit: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let mut state = self.state()?;
        commit()?;
        state.detach();
        Ok(())
    }
    /// 自动恢复只针对已匹配的记录发送一次口令。身份切换、关闭记忆或退出后禁止旧请求改写凭据。
    async fn renew(
        &self,
        record: &mut StoredCredential,
        http: &Client,
        generation: u32,
        cancel: &CancellationToken,
    ) -> Result<HeaderValue, String> {
        // 密码恢复只使用保存于同一站点、账号和绑定标识下的明确授权；HTTP 的授权
        // 在用户确认后写入系统凭据，不能由地址变化或旧令牌本身推导出来。
        let Some(password) = record.recovery_password(true) else {
            // 旧记录缺少密码或授权时只要求本次手动认证，不改写可能已被替换的凭据。
            return Err(
                if record.password.is_some() && record.server.starts_with("http:") {
                    "禅道登录已过期，请在任务来源确认 HTTP 风险并登录".into()
                } else {
                    EXPIRED.into()
                },
            );
        };
        let next = exchange(http, &record.server, &record.account, password, cancel).await;
        if next.as_ref().is_err_and(|e| e == REJECTED) {
            let _state = self.current_state(generation)?;
            if cancel.is_cancelled() {
                return Err(CANCELLED.into());
            }
            record.recovery_disabled = true;
            record.token.zeroize();
            record.token.clear();
            record
                .save()
                .map_err(|_| RECOVERY_PAUSE_FAILED.to_owned())?;
        }
        let next = next?;
        let token = token_header(&next)?;
        record.token.zeroize();
        record.token = next.to_string();
        Ok(token)
    }
    /// 启动时只对暂时不可达的只读身份校验退避重试。密码换取令牌和后续校验在
    /// 重试范围之外，避免请求已经送达却因响应丢失而重复提交密码。取消覆盖等待期。
    async fn verify_login(
        &self,
        record: &mut StoredCredential,
        http: &Client,
        generation: u32,
        cancel: &CancellationToken,
        restore: bool,
    ) -> Result<(Value, HeaderValue, bool), String> {
        let mut token = token_header(&record.token)?;
        let check = async |token: &HeaderValue| {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => Err(CANCELLED.into()),
                result = user(http, &record.server, token, None) => result,
            }
        };
        let mut profile = check(&token).await;
        if restore {
            for _ in 0..2 {
                if !profile.as_ref().is_err_and(|error| {
                    matches!(
                        error.as_str(),
                        "请求超时，请检查网络或 VPN"
                            | "连接失败，请检查网络、地址和证书"
                            | "禅道服务暂时不可用，请稍后重试"
                    )
                }) {
                    break;
                }
                tokio::select! {
                    _ = cancel.cancelled() => return Err(CANCELLED.into()),
                    _ = tokio::time::sleep(std::time::Duration::from_millis(350)) => {}
                }
                profile = check(&token).await;
            }
        }
        let refreshed = restore && profile.as_ref().is_err_and(|e| e == EXPIRED);
        let profile = if refreshed {
            token = self.renew(record, http, generation, cancel).await?;
            tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(CANCELLED.into()),
                result = user(http, &record.server, &token, None) => result?,
            }
        } else {
            profile?
        };
        if profile["profile"]["account"] != record.account {
            return Err("返回账号与登录账号不一致，请重新认证".into());
        }
        Ok((profile, token, refreshed))
    }
    /// 先校验候选会话，成功后再替换旧身份。旧记录缺少 HTTP 自动恢复授权时只尝试令牌。
    pub async fn login(&self, input: Login) -> Result<Session, String> {
        let password = Zeroizing::new(input.password);
        let server = base(&input.server)?;
        if http_consent_missing(&server, input.allow_http, input.restore) {
            return Err("HTTP 会明文传输账号和认证信息，请先确认风险".into());
        }
        let account = input.account.trim();
        let (generation, cancel) = self.candidate()?;
        let http = client()?;
        let mut record = if input.restore {
            if !input.remember {
                return Err("已关闭账号和密码记忆".into());
            }
            StoredCredential::load(&server, account, input.binding.as_deref())?
        } else {
            if account.is_empty() || password.is_empty() {
                return Err("请输入登录账号和密码".into());
            }
            let token = exchange(&http, &server, account, &password, &cancel).await?;
            StoredCredential {
                server: server.clone(),
                account: account.to_owned(),
                token: token.to_string(),
                password: input.remember.then(|| password.to_string()),
                http_restore: server.starts_with("http:")
                    && input.remember
                    && input.allow_http
                    && input.allow_http_restore,
                binding: input.remember.then(|| {
                    input
                        .binding
                        .clone()
                        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
                }),
                recovery_disabled: false,
            }
        };
        if record.recovery_disabled {
            return Err("已停止自动尝试，请在此表单重新输入账号和密码".into());
        }
        let (profile, token, refreshed) = self
            .verify_login(&mut record, &http, generation, &cancel, input.restore)
            .await?;
        let mut state = self.current_state(generation)?;
        if cancel.is_cancelled() {
            return Err(CANCELLED.into());
        }
        // 令牌仍有效时不要重写旧记录，更不能把本次成功验证升级为 HTTP 密码授权。
        let saved = if !input.remember {
            forget()
        } else if !input.restore || refreshed {
            record.save()
        } else {
            Ok(())
        };
        if input.remember && record.binding.is_none() {
            record.binding = Some(uuid::Uuid::new_v4().to_string());
        }
        // 只有凭据持久化失败才在会话反馈中告知用户。令牌恢复能力已由连接页问号说明，
        // 不在每次成功恢复时重复显示内部授权状态或要求用户重复认证。
        let warning = saved.as_ref().err().map(|_| {
            "已登录，但系统凭据更新失败，旧凭据可能仍在，请检查 Windows 凭据管理器".into()
        });
        state.detach();
        let session = Session {
            generation: state.generation,
            binding: record.binding.clone(),
            server,
            account: record.account.clone(),
            name: field(&profile["profile"]["realname"]),
            warning,
        };
        state.active = Some(Arc::new(Auth {
            session: session.clone(),
            token,
            http,
            remembered: input.remember && saved.is_ok(),
            renewal: Default::default(),
        }));
        Ok(session)
    }
    fn current(&self, generation: u32) -> Result<(Arc<Auth>, CancellationToken), String> {
        let state = self.current_state(generation)?;
        Ok((state.active.clone().ok_or(EXPIRED)?, state.cancel.clone()))
    }
    pub fn detail(&self, generation: u32, kind: &str, id: u64) -> Result<String, String> {
        Ok(detail_url(
            &self.current(generation)?.0.session.server,
            kind,
            id,
        ))
    }
    /// 翻页固定每页 100 条。仅允许从首页一次重验已加载的范围，最多 10000 条，禁止逐页循环查询。
    pub async fn list(&self, generation: u32, page: u32, pages: u32) -> Result<Page, String> {
        if !(1..=100000).contains(&page) || !(1..=100).contains(&pages) || (page != 1 && pages != 1)
        {
            return Err("分页参数异常".into());
        }
        let limit = LIMIT * pages;
        let (auth, cancel) = self.current(generation)?;
        let fetch = async |token: HeaderValue| {
            tokio::select! {biased; _=cancel.cancelled()=>Err(CANCELLED.into()),result=user(&auth.http,&auth.session.server,&token,Some((page,limit)))=>result}
        };
        let mut result = fetch(auth.token.clone()).await;
        // 运行中令牌过期时仅重放原分页一次。同一账号验证成功后才替换令牌，保留工单与备注。
        if auth.remembered && result.as_ref().is_err_and(|e| e == EXPIRED) {
            let (_guard, waited_for_renewal) = renewal_guard(&auth, &cancel).await?;
            let active = {
                let state = self.current_state(generation)?;
                if cancel.is_cancelled()
                    || !state
                        .active
                        .as_ref()
                        .is_some_and(|current| current.session.binding == auth.session.binding)
                {
                    return Err(CANCELLED.into());
                }
                state.active.as_ref().cloned().ok_or(CANCELLED)?
            };
            // 其他并发请求可能已完成续期。复用内存中的新令牌重放原分页，避免把
            // 同一轮授权失败误报为取消，也不再重复发送已换得的令牌或保存的密码。
            if active.token.as_bytes() != auth.token.as_bytes() {
                result = tokio::select! {
                    biased;
                    _ = cancel.cancelled() => Err(CANCELLED.into()),
                    response = user(
                        &active.http,
                        &active.session.server,
                        &active.token,
                        Some((page, limit)),
                    ) => response,
                };
            } else if active.remembered && !waited_for_renewal {
                let mut record = {
                    let state = self.current_state(generation)?;
                    if cancel.is_cancelled()
                        || !state
                            .active
                            .as_ref()
                            .is_some_and(|active| Arc::ptr_eq(active, &auth))
                    {
                        return Err(CANCELLED.into());
                    }
                    StoredCredential::load(
                        &auth.session.server,
                        &auth.session.account,
                        auth.session.binding.as_deref(),
                    )
                };
                if let Ok(ref mut saved) = record {
                    if saved.token.as_bytes() == auth.token.as_bytes()
                        && saved.recovery_password(true).is_some()
                    {
                        match self.renew(saved, &auth.http, generation, &cancel).await {
                            Ok(next) => {
                                result = fetch(next.clone()).await;
                                if result
                                    .as_ref()
                                    .is_ok_and(|v| v["profile"]["account"] == auth.session.account)
                                {
                                    let mut state = self.current_state(generation)?;
                                    if cancel.is_cancelled() {
                                        return Err(CANCELLED.into());
                                    }
                                    let saved_ok = saved.save().is_ok();
                                    state.active = Some(Arc::new(Auth {
                                        token: next,
                                        remembered: saved_ok,
                                        ..(*auth).clone()
                                    }));
                                    if !saved_ok {
                                        return Err(
                                            "已恢复登录，但令牌保存失败，请检查 Windows 凭据管理器"
                                                .into(),
                                        );
                                    }
                                }
                            }
                            Err(error) => {
                                if error == RECOVERY_PAUSE_FAILED {
                                    self.disable_recovery(generation, &auth)?;
                                }
                                result = Err(format!("禅道登录已过期，{error}"));
                            }
                        }
                    }
                }
            } else if waited_for_renewal {
                // 本次并发续期未更新令牌时，不再次提交同一份口令。之后用户主动重试
                // 新请求时仍可重新尝试，避免不确定的网络结果导致并发重复登录。
            }
        }
        let state = self.current_state(generation)?;
        if cancel.is_cancelled() {
            return Err(CANCELLED.into());
        }
        if result
            .as_ref()
            .is_err_and(|e| e.starts_with("禅道登录已过期"))
            || result
                .as_ref()
                .is_ok_and(|v| v["profile"]["account"] != auth.session.account)
        {
            return Err(result.err().unwrap_or_else(|| EXPIRED.into()));
        }
        drop(state);
        parse_page(&auth.session.server, &result?, page, limit)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn test_auth(remembered: bool) -> Arc<Auth> {
        Arc::new(Auth {
            session: Session {
                server: "https://example.invalid".into(),
                account: "demo".into(),
                name: String::new(),
                warning: None,
                generation: 0,
                binding: Some("fixture-binding".into()),
            },
            token: HeaderValue::from_static("old"),
            http: Client::new(),
            remembered,
            renewal: Default::default(),
        })
    }

    /// 显式指定测试环境后才发起一次无凭据请求，离线测试不访问外部服务。
    #[test]
    #[ignore]
    fn live_connection() {
        let server = std::env::var("AGENT_TIPS_TEST_SERVER").unwrap();
        tauri::async_runtime::block_on(test(&server)).unwrap();
    }
    #[test]
    fn late_response_cannot_modify_new_login() {
        // 模拟网络与取消同时就绪，整个测试只切换内存状态，不访问系统凭据。
        let connection = Connection::default();
        let (old, cancelled) = connection.reset(false).unwrap();
        let (current, _) = connection.reset(false).unwrap();
        assert!(cancelled.is_cancelled());
        assert!(connection.current_state(old).is_err_and(|e| e == CANCELLED));
        assert!(connection.current_state(current).is_ok());
    }
    #[tokio::test]
    async fn concurrent_expired_requests_wait_for_renewal_and_honor_cancel() {
        let auth = test_auth(true);
        let cancel = CancellationToken::new();
        let (guard, waited) = renewal_guard(&auth, &cancel).await.unwrap();
        assert!(!waited);
        drop(guard);

        let guard = auth.renewal.lock().await;
        let cancel = CancellationToken::new();
        let waiting = {
            let auth = auth.clone();
            let cancel = cancel.clone();
            tokio::spawn(async move {
                renewal_guard(&auth, &cancel)
                    .await
                    .map(|(_, waited)| waited)
            })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());
        drop(guard);
        assert!(waiting.await.unwrap().is_ok_and(|waited| waited));

        let guard = auth.renewal.lock().await;
        let cancel = CancellationToken::new();
        let waiting = {
            let auth = auth.clone();
            let cancel = cancel.clone();
            tokio::spawn(async move {
                renewal_guard(&auth, &cancel)
                    .await
                    .map(|(_, waited)| waited)
            })
        };
        tokio::task::yield_now().await;
        assert!(!waiting.is_finished());
        cancel.cancel();
        assert!(waiting
            .await
            .unwrap()
            .is_err_and(|error| error == CANCELLED));
        drop(guard);
    }
    #[test]
    fn failed_recovery_pause_only_disables_current_session() {
        let connection = Connection::default();
        let auth = test_auth(true);
        connection.state().unwrap().active = Some(auth.clone());

        connection.disable_recovery(0, &auth).unwrap();
        assert!(!connection.current(0).unwrap().0.remembered);

        let replacement = test_auth(true);
        connection.state().unwrap().active = Some(replacement.clone());
        connection.disable_recovery(0, &auth).unwrap();
        assert!(connection.current(0).unwrap().0.remembered);
    }
    /// 仅模拟本地提交成败，不调用 Windows 凭据 API 或远程禅道。
    #[test]
    fn factory_reset_only_expires_sessions_after_commit() {
        let connection = Connection::default();
        let (old, request) = connection.reset(false).unwrap();
        assert!(connection
            .commit_factory_reset(|| Err("fixture".into()))
            .is_err());
        assert!(!request.is_cancelled());
        assert!(connection.current_state(old).is_ok());
        connection.commit_factory_reset(|| Ok(())).unwrap();
        assert!(request.is_cancelled());
        assert!(connection.current_state(old).is_err_and(|e| e == CANCELLED));
    }
    #[test]
    fn subdirectory_and_input_boundary() {
        assert_eq!(
            base("https://example.invalid:8443/zentao/index.php").unwrap(),
            "https://example.invalid:8443/zentao"
        );
        assert!(base("file:///local").is_err());
        assert!(base("https://user@example.invalid").is_err());
    }
    #[test]
    fn refresh_window_validates_all_loaded_pages() {
        let rows: Vec<_> = (1..=101)
            .map(|id| json!({"id":id,"status":"doing","name":"任务"}))
            .collect();
        let body = json!({"rights":{"admin":true},"task":{"total":101,"tasks":rows},"bug":{"total":0,"bugs":[]}});
        assert_eq!(
            parse_page("https://example.invalid", &body, 1, LIMIT * 2)
                .unwrap()
                .tasks
                .len(),
            101
        );
        assert!(parse_page("https://example.invalid", &body, 1, LIMIT).is_err());
    }
    #[test]
    fn permission_and_short_list_paging() {
        let mut data = json!({"rights":{"rights":{"my":{"work":false}}},"task":{"total":101,"tasks":[{"id":101,"status":"doing","name":"任务"}]},"bug":{"total":1,"bugs":[{"id":1,"title":"旧页","status":"active"}]}});
        assert!(parse_page("https://example.invalid", &data, 2, LIMIT).is_err());
        data["rights"]["rights"]["my"]["work"] = json!(true);
        let page = parse_page("https://example.invalid", &data, 2, LIMIT).unwrap();
        assert_eq!(page.tasks.len(), 1);
        assert!(page.bugs.is_empty());
        assert!(parse_page("https://example.invalid", &data, 1, LIMIT).is_err());
    }
    #[test]
    fn http_requires_explicit_consent_before_authentication() {
        assert!(http_consent_missing("http://example.invalid", false, false));
        assert!(!http_consent_missing("http://example.invalid", true, false));
        assert!(!http_consent_missing("http://example.invalid", false, true));
        assert!(!http_consent_missing(
            "https://example.invalid",
            false,
            false
        ));
        let input = Login {
            server: "http://example.invalid".into(),
            account: String::new(),
            password: String::new(),
            remember: false,
            restore: false,
            allow_http: false,
            allow_http_restore: false,
            binding: None,
        };
        let result = tauri::async_runtime::block_on(Connection::default().login(input));
        assert!(result.is_err_and(|e| e.contains("HTTP")));
    }
    /// 旧令牌只能按站点和账号恢复，HTTP 口令每次发送都需要当前表单确认。
    #[test]
    fn recovery_is_bound_to_site_account_and_explicit_http_scope() {
        let site = "http://example.invalid:83/zentao";
        let legacy = json!([site, "demo", "fixture"]).to_string();
        let old = StoredCredential::parse(&legacy, site, "", None).unwrap();
        assert!(old.password.is_none());
        let sample = json!({"server":site,"account":"demo","password":"fixture","token":"sample","http_restore":true,"binding":"fixture-binding"});
        let raw = sample.to_string();
        let record = StoredCredential::parse(&raw, site, "demo", Some("fixture-binding")).unwrap();
        assert!(record.recovery_password(false).is_none());
        assert_eq!(record.recovery_password(true), Some("fixture"));
        assert!(StoredCredential::parse(&raw, site, "another", Some("fixture-binding")).is_err());
        assert!(StoredCredential::parse(&raw, site, "demo", Some("other-binding")).is_err());
        for other in [
            "http://example.invalid/zentao",
            "http://example.invalid:83/other",
            "https://example.invalid:83/zentao",
        ] {
            assert!(StoredCredential::parse(&raw, other, "demo", Some("fixture-binding")).is_err());
        }
    }
    #[test]
    fn ambiguous_unauthorized_never_uses_password() {
        assert!(!expired_token(&json!({})));
        assert!(!expired_token(&json!({"message":"Unauthorized"})));
        assert!(!expired_token(
            &json!({"error":"Unauthorized","message":"permission denied"})
        ));
        assert!(!expired_token(&json!({"message":"permission denied"})));
        assert!(expired_token(&json!({"error":"token expired"})));
        assert!(rejected_password(&json!({"message":"incorrect password"})));
        assert!(rejected_password(&json!({"error":"您还有2次尝试机会。"})));
        assert!(rejected_password(
            &json!({"error":"登录失败，请检查您的用户名或密码是否填写正确。"})
        ));
        assert!(!rejected_password(
            &json!({"message":"service unavailable"})
        ));
    }
    /// 以 18.12 的实际错误结构模拟启动。只校验内存中的样例记录，不加载或提交系统凭据。
    /// 每个响应限定请求方法、子目录和令牌，防止误把重试范围扩大到密码提交。
    #[test]
    fn restore_checks_token_before_one_authorized_exchange() {
        use std::io::{BufRead, BufReader, Read, Write};
        const UNAUTHORIZED: &str = r#"{"error":"Unauthorized"}"#;
        const PROFILE: &str = r#"{"profile":{"account":"demo"}}"#;
        let cases = [
            (
                true,
                vec![
                    (401, UNAUTHORIZED),
                    (201, r#"{"token":"new"}"#),
                    (200, PROFILE),
                ],
                true,
            ),
            (
                true,
                vec![
                    (401, UNAUTHORIZED),
                    (201, r#"{"token":"new"}"#),
                    (401, UNAUTHORIZED),
                ],
                false,
            ),
            (true, vec![(401, UNAUTHORIZED), (503, "{}")], false),
            (false, vec![(401, UNAUTHORIZED)], false),
            (true, vec![(401, "<html>Unauthorized</html>")], false),
            (true, vec![(403, UNAUTHORIZED)], false),
            (true, vec![(503, "{}"), (503, "{}"), (200, PROFILE)], true),
            (true, vec![(503, "{}"); 3], false),
            (
                true,
                vec![(200, r#"{"profile":{"account":"other"}}"#)],
                false,
            ),
        ];
        for (authorized, replies, success) in cases {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let site = format!("http://{}/zentao", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let mut renewed = false;
                for (code, body) in replies {
                    let (mut socket, _) = listener.accept().unwrap();
                    socket
                        .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                        .unwrap();
                    let mut reader = BufReader::new(&socket);
                    let mut headers = String::new();
                    loop {
                        assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
                        if headers.ends_with("\r\n\r\n") {
                            break;
                        }
                    }
                    let headers = headers.to_ascii_lowercase();
                    if headers.starts_with("post /zentao/api.php/v1/tokens ") {
                        assert!(authorized && !renewed);
                        let size: usize = headers
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length: "))
                            .unwrap()
                            .parse()
                            .unwrap();
                        let mut data = vec![0; size];
                        reader.read_exact(&mut data).unwrap();
                        assert_eq!(
                            serde_json::from_slice::<Value>(&data).unwrap(),
                            json!({"account":"demo","password":"fixture"})
                        );
                        renewed = true;
                    } else {
                        assert!(headers.starts_with("get /zentao/api.php/v1/user "));
                        assert!(headers
                            .lines()
                            .any(|line| line == if renewed { "token: new" } else { "token: old" }));
                    }
                    write!(socket, "HTTP/1.1 {code} Fixture\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
                }
            });
            let mut record = StoredCredential {
                server: site,
                account: "demo".into(),
                token: "old".into(),
                password: Some("fixture".into()),
                http_restore: authorized,
                binding: Some("sample".into()),
                recovery_disabled: false,
            };
            let connection = Connection::default();
            let (generation, cancel) = connection.candidate().unwrap();
            let http = super::super::client_builder(false)
                .no_proxy()
                .build()
                .unwrap();
            let result = tauri::async_runtime::block_on(connection.verify_login(
                &mut record,
                &http,
                generation,
                &cancel,
                true,
            ));
            assert_eq!(result.is_ok(), success);
            if let Ok((_, header, refreshed)) = result {
                assert_eq!(refreshed, record.token == "new");
                assert_eq!(header.as_bytes(), record.token.as_bytes());
            }
            server.join().unwrap();
        }
    }
    /// HTTP 令牌过期时，只能使用绑定当前站点和账号的已保存明确授权。
    #[test]
    fn http_expiry_uses_only_target_bound_saved_consent() {
        let site = "http://example.invalid:83/zentao";
        let mut record = StoredCredential {
            server: site.into(),
            account: "demo".into(),
            token: "old".into(),
            password: Some("fixture".into()),
            http_restore: true,
            binding: Some("fixture-binding".into()),
            recovery_disabled: false,
        };
        assert!(record.recovery_password(false).is_none());
        assert_eq!(record.recovery_password(true), Some("fixture"));
        record.recovery_disabled = true;
        assert!(record.recovery_password(true).is_none());
        assert!(record.password.is_some());
    }
    #[test]
    fn parent_tasks_and_bug_have_distinct_identity() {
        let data = json!({"rights":{"rights":{"my":{"work":true}}},"task":{"total":"2","tasks":[{"id":1,"name":"父任务","status":"doing","children":{"2":{"id":"2","name":"子任务","status":"wait"}}}]},"bug":{"total":1,"bugs":[{"id":1,"title":"<b>纯文本</b>","status":"resolved"}]}});
        let page = parse_page("https://example.invalid/z", &data, 1, LIMIT).unwrap();
        assert_eq!(page.tasks.len(), 2);
        assert_ne!(page.tasks[0].link, page.bugs[0].link);
        assert!(page.bugs[0].link.ends_with("bugID=1"));
        assert!(parse_page("https://example.invalid", &data, 2, LIMIT).is_err());
        assert!(parse_page("https://example.invalid", &json!({}), 1, LIMIT).is_err());
    }
}
