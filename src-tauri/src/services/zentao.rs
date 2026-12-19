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
use zeroize::Zeroizing;

const CANCELLED: &str = "连接已切换，本次请求已取消";
const EXPIRED: &str = "禅道登录已过期，请重新登录";
const INVALID: &str = "禅道响应不完整或版本不兼容，请核实开源版 18.12 的 REST v1 权限";
const VAULT: &str = "系统凭据管理器不可用，请检查当前 Windows 用户权限";
const LIMIT: u32 = 20;

#[derive(Deserialize)]
pub struct Login {
    server: String,
    account: String,
    password: String,
    remember: bool,
    restore: bool,
    /// 仅本次用户操作有效，不存入数据库。
    allow_http: bool,
}
#[derive(Clone, Serialize)]
pub struct Session {
    server: String,
    account: String,
    name: String,
    generation: u32,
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
struct Auth {
    session: Session,
    token: HeaderValue,
    http: Client,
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
/// 首次 HTTP 登录需要本次明确授权；恢复只可能使用此前已保存的令牌。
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
        return Err("此构建仅支持在 Windows 记住登录".into());
    }
    keyring::Entry::new("com.ahui.agenttips.zentao", "active").map_err(|_| VAULT.into())
}
/// 退出只移除本应用的专有凭据，不触及浏览器或其他客户端的登录。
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
        401 => Err(EXPIRED.into()),
        403 => Err("账号没有查看权限".into()),
        _ => Err(INVALID.into()),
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
    /// 切换时先取消旧网络 Future，互斥锁只用于本地状态和凭据变更，不跨越 await。
    fn reset(&self, clear: bool) -> Result<(u32, CancellationToken), String> {
        let mut state = self.state()?;
        state.detach();
        if clear {
            forget()?
        }
        Ok((state.generation, state.cancel.clone()))
    }
    pub fn logout(&self) -> Result<(), String> {
        self.reset(true).map(|_| ())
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
    /// 使用官方账号密码换取令牌，或从系统凭据库恢复与目标站点严格匹配的令牌。
    /// 网络失败、账号不符或恢复过期均不会自动重试密码。
    pub async fn login(&self, input: Login) -> Result<Session, String> {
        let password = Zeroizing::new(input.password);
        let server = base(&input.server)?;
        if http_consent_missing(&server, input.allow_http, input.restore) {
            return Err("HTTP 会明文传输账号和认证信息，请先确认风险".into());
        }
        let account = input.account.trim();
        let (generation, cancel) = self.reset(!input.restore)?;
        let http = client()?;
        let (expected, secret) = if input.restore {
            let raw = Zeroizing::new(
                vault()?
                    .get_password()
                    .map_err(|_| "没有可恢复的登录，请使用账号登录")?,
            );
            let (site, user, secret): (String, String, String) =
                serde_json::from_str(&raw).map_err(|_| VAULT)?;
            if site != server || (!account.is_empty() && user != account) {
                return Err("保存的登录与当前站点或账号不一致".into());
            }
            (user, Zeroizing::new(secret))
        } else {
            if account.is_empty() || password.is_empty() {
                return Err("请输入登录账号和密码".into());
            }
            let req = http
                .post(format!("{server}/api.php/v1/tokens"))
                .json(&json!({"account":account,"password":password.as_str()}));
            let (code, body) = tokio::select! {_=cancel.cancelled()=>return Err(CANCELLED.into()),result=request(req)=>result?};
            if matches!(code.as_u16(), 400 | 401 | 403) {
                return Err("登录失败，请检查账号、密码或锁定状态。不会自动重试".into());
            }
            if !code.is_success() {
                return Err(INVALID.into());
            }
            (
                account.to_owned(),
                Zeroizing::new(
                    body["token"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or(INVALID)?
                        .to_owned(),
                ),
            )
        };
        let mut token = HeaderValue::from_str(&secret).map_err(|_| INVALID)?;
        token.set_sensitive(true);
        let profile = tokio::select! {_=cancel.cancelled()=>return Err(CANCELLED.into()),result=user(&http,&server,&token,None)=>result};
        let mut state = self.current_state(generation)?;
        let profile = match profile {
            Ok(profile) => profile,
            Err(error) if error == EXPIRED => {
                // 恢复时发现服务端已撤销令牌，应删除不可再用的本地副本并提示重新认证。
                let _ = forget();
                return Err(EXPIRED.into());
            }
            Err(error) => return Err(error),
        };
        if profile["profile"]["account"] != expected {
            return Err("返回账号与登录账号不一致，请重新认证".into());
        }
        let session = Session {
            generation,
            server,
            account: expected,
            name: field(&profile["profile"]["realname"]),
        };
        if input.remember {
            let raw = Zeroizing::new(
                serde_json::to_string(&(&session.server, &session.account, secret.as_str()))
                    .map_err(|_| VAULT)?,
            );
            vault()?.set_password(&raw).map_err(|_| VAULT)?;
        } else if input.restore {
            forget()?
        }
        state.active = Some(Arc::new(Auth {
            session: session.clone(),
            token,
            http,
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
    /// 翻页固定每页 20 条。仅允许从首页一次重验已加载的范围，最多 2000 条，禁止逐页循环查询。
    pub async fn list(&self, generation: u32, page: u32, pages: u32) -> Result<Page, String> {
        if !(1..=100000).contains(&page) || !(1..=100).contains(&pages) || (page != 1 && pages != 1)
        {
            return Err("分页参数异常".into());
        }
        let limit = LIMIT * pages;
        let (auth, cancel) = self.current(generation)?;
        let result = tokio::select! {_=cancel.cancelled()=>return Err(CANCELLED.into()),result=user(&auth.http,&auth.session.server,&auth.token,Some((page,limit)))=>result};
        let mut state = self.current_state(generation)?;
        if result.as_ref().is_err_and(|e| e == EXPIRED)
            || result
                .as_ref()
                .is_ok_and(|v| v["profile"]["account"] != auth.session.account)
        {
            state.active = None;
            state.cancel.cancel();
            let _ = forget();
            return Err(EXPIRED.into());
        }
        drop(state);
        parse_page(&auth.session.server, &result?, page, limit)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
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
        let rows: Vec<_> = (1..=21)
            .map(|id| json!({"id":id,"status":"doing","name":"任务"}))
            .collect();
        let body = json!({"rights":{"admin":true},"task":{"total":21,"tasks":rows},"bug":{"total":0,"bugs":[]}});
        assert_eq!(
            parse_page("https://example.invalid", &body, 1, LIMIT * 2)
                .unwrap()
                .tasks
                .len(),
            21
        );
        assert!(parse_page("https://example.invalid", &body, 1, LIMIT).is_err());
    }
    #[test]
    fn permission_and_short_list_paging() {
        let mut data = json!({"rights":{"rights":{"my":{"work":false}}},"task":{"total":21,"tasks":[{"id":21,"status":"doing","name":"任务"}]},"bug":{"total":1,"bugs":[{"id":1,"title":"旧页","status":"active"}]}});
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
        };
        let result = tauri::async_runtime::block_on(Connection::default().login(input));
        assert!(result.is_err_and(|e| e.contains("HTTP")));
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
