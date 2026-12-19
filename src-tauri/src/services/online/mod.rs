//! 在线提示词库。来源配置、令牌及网络缓存与工作台快照完全隔离。渲染层只选来源，不可指定任意带凭据的 URL。
//! 目录先下载到内存，单条记录、变量及组合依赖由共享的前端解析器完整校验后，使用同一票据原子落盘。
//! @author ahui
mod credentials;
mod sources;
mod store;
#[cfg(test)]
mod tests;
mod transport;

use credentials::{Secret, TestCredential};
use serde::{Deserialize, Serialize};
use serde_json::Value;
pub(crate) use sources::Settings;
use sources::{Auth, Source};
use std::{path::PathBuf, sync::Mutex};
use store::Store;
use tauri::State;
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

const STALE: &str = "STALE:来源或配置已经变更，请重新测试或刷新";

/// ETag 留在后端，条件请求与账号隔离。checked_at 是接收成功时的 UTC Unix 毫秒数。
#[derive(Serialize, Deserialize)]
struct Cache {
    catalog: Value,
    checked_at: u64,
    etag: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogResult {
    catalog: Value,
    checked_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    ticket: Option<u64>,
}

/// 只保留一次试连的原始响应，保存时仍需前端明确提交解析成功的票据。
/// 原来源 ID 用于区分新增和编辑，source.id 是试连分配的临时身份，可能与正式保存的 ID 不同。
struct TestedCatalog {
    original_id: Option<String>,
    source: Source,
    fresh_token: bool,
    credential: Option<TestCredential>,
    bytes: Zeroizing<Vec<u8>>,
    checked_at: u64,
}

/// 连接测试与目录刷新互不抢占。不沿用前端传入的请求 ID 作授权票据，
/// 该 ID 仅供抽屉在取消或身份变化后精确终止自己的请求。
struct Probe {
    request_id: String,
    /// 仅复用既有凭据时记录。另一来源的权限失效不能终止正在检查的新令牌。
    saved_id: Option<String>,
    cancel: CancellationToken,
    catalog: Option<TestedCatalog>,
}

/// 只保留最近一次下载的待确认结果，私有目录在此之前便以当前账号的密钥加密。
struct Session {
    store: Store,
    epoch: u64,
    cancel: CancellationToken,
    pending: Option<Vec<u8>>,
    probe: Option<Probe>,
    test_ticket: u64,
}

impl Session {
    /// 新的列表刷新只撤销旧刷新票据，不能让同一编辑会话刚测试成功的结果丢失。
    fn invalidate_refresh(&mut self) {
        self.cancel.cancel();
        self.cancel = CancellationToken::new();
        self.pending = None;
        self.epoch += 1;
    }

    fn cancel_test(&mut self) {
        if let Some(probe) = self.probe.take() {
            probe.cancel.cancel();
        }
    }

    /// 配置变更、重置或授权失效会同时终止测试和刷新。切回同一来源也不能复用旧票据。
    fn invalidate(&mut self) {
        self.invalidate_refresh();
        self.cancel_test();
    }

    fn replace(
        &mut self,
        next: Settings,
        remove: Option<&Source>,
        replacement: Option<(&Source, &Secret)>,
    ) -> Result<Settings, String> {
        self.store.replace(next, remove, replacement, None)?;
        self.invalidate();
        Ok(self.store.settings.clone())
    }

    fn verify(&self, id: &str, ticket: u64) -> Result<&Source, String> {
        if ticket != self.epoch {
            return Err(STALE.into());
        }
        self.store.settings.active(id)
    }

    /// 读取缓存、刷新、测试或编辑时沿用本机身份，统一处理系统凭据被删除或损坏的情况。
    /// 只在确认身份确实失效时撤销关联缓存，暂时无法访问凭据管理器时不删除数据。
    fn saved_secret(&mut self, source: &Source) -> Result<Option<Secret>, String> {
        self.checked_auth(Some(&source.id), self.epoch, source.secret())
    }

    /// 仅已保存的身份明确失效时撤销缓存。测试草稿令牌失败、网络波动和旧代次响应不会影响现有账号。
    /// 测试非当前来源允许清理它自己的缓存，但不能中断另一个来源的正常下载。
    fn checked_auth<T>(
        &mut self,
        saved_id: Option<&str>,
        epoch: u64,
        result: Result<T, String>,
    ) -> Result<T, String> {
        if epoch != self.epoch {
            return Err(STALE.into());
        }
        if let (Some(id), Err(error)) = (saved_id, &result) {
            if error.starts_with("AUTH:") {
                if self.store.settings.current == id {
                    self.invalidate_refresh();
                }
                if self.probe.as_ref().and_then(|p| p.saved_id.as_deref()) == Some(id) {
                    self.cancel_test();
                }
                self.store
                    .forget_cache(id)
                    .map_err(|e| format!("AUTH:{e}"))?;
            }
        }
        result
    }

    /// 只接受本次真实请求的原始结果，前端不回传缓存内容。过期或重复确认不会创建额外的记录。
    fn accept(&mut self, id: &str, ticket: u64) -> Result<(), String> {
        let source = self.verify(id, ticket)?;
        let bytes = self.pending.as_deref().ok_or(STALE)?;
        self.store.save_cache(source, bytes)?;
        self.pending = None;
        Ok(())
    }
}

pub struct Online {
    path: PathBuf,
    session: Mutex<Option<Session>>,
}

impl Online {
    /// path 由桌面端的用户数据目录决定。初始化时不打开数据库、不联网。
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            session: Mutex::new(None),
        }
    }

    /// 重置期间固定当前来源、令牌身份与缓存。调用方先持有本地库互斥量，
    /// 再在同一个 SQLite 事务中应用两库变更。失败不会取消原请求或丢弃待确认结果。
    pub(crate) fn with_library_reset<T>(
        &self,
        kind: crate::database::ResetKind,
        apply: impl FnOnce(&std::path::Path, Option<&str>) -> Result<T, String>,
    ) -> Result<T, String> {
        use crate::database::ResetKind;
        self.access(|session| {
            session.store.verify_settings()?;
            let next = match kind {
                ResetKind::Builtins => None,
                ResetKind::Settings => {
                    let mut prefs = session.store.settings.clone();
                    let defaults = Settings::default();
                    prefs.enabled = defaults.enabled;
                    prefs.auto_refresh = defaults.auto_refresh;
                    Some(prefs)
                }
                ResetKind::Factory => Some(Settings::default()),
            };
            let content = next
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|_| "无法校验在线提示词库设置，已取消重置")?;
            let result = apply(&self.path, content.as_deref())?;
            if let Some(next) = next {
                session.store.settings = next;
                session.invalidate();
            }
            Ok(result)
        })
    }

    /// 只恢复经过来源白名单校验的设置，保留 ID 关联。缓存不进入活动库，旧 HTTP
    /// 授权作废。私有来源再次使用时仍须匹配本机密钥库中的来源 ID、地址与认证方式。
    pub(crate) fn inspect_backup(db: &rusqlite::Connection) -> Result<Settings, String> {
        crate::database::check_schema(db)?;
        db.prepare("SELECT id,url,content FROM catalogs LIMIT 0")
            .map_err(|_| "备份中的在线目录结构不兼容")?;
        let mut next = Store::read_settings(db)?;
        next.enabled = false;
        for source in &mut next.sources {
            source.revoke_confirmation();
        }
        Ok(next)
    }

    /// 成功提交本地库和在线库后才撤销旧票据。保留原会话代次递增，防止重开的请求复用旧票据。
    pub(crate) fn with_backup_restore<T>(
        &self,
        next: Settings,
        apply: impl FnOnce(&std::path::Path, &str) -> Result<T, String>,
    ) -> Result<T, String> {
        self.access(|s| {
            s.store.verify_settings()?;
            let content = serde_json::to_string(&next).map_err(|_| "备份中的来源设置不可用")?;
            let result = apply(&self.path, &content)?;
            s.invalidate();
            s.store.settings = next;
            Ok(result)
        })
    }

    /// 互斥量保护短暂的本机存取及请求代次，网络请求和系统浏览器调用均在锁外执行。
    fn access<T>(
        &self,
        action: impl FnOnce(&mut Session) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut session = self
            .session
            .lock()
            .map_err(|_| "在线提示词库暂不可用，请重新启动应用")?;
        let active = match session.as_mut() {
            Some(session) => session,
            None => session.insert(Session {
                store: Store::open(&self.path)?,
                epoch: 0,
                cancel: CancellationToken::new(),
                pending: None,
                probe: None,
                test_ticket: 0,
            }),
        };
        action(active)
    }
}

/// 读取非敏感来源配置，不触发访问仓库。空配置首次使用官方目录。
#[tauri::command]
pub async fn online_settings(state: State<'_, Online>) -> Result<Settings, String> {
    state.access(|s| Ok(s.store.settings.clone()))
}

/// 只修改本次传入的偏好。来源选择与是否允许联网分开，方便企业在首次访问之前切换来源。
#[tauri::command]
pub async fn online_configure(
    state: State<'_, Online>,
    enabled: Option<bool>,
    auto_refresh: Option<bool>,
    current: Option<String>,
) -> Result<Settings, String> {
    state.access(|s| {
        let mut next = s.store.settings.clone();
        if let Some(enabled) = enabled {
            next.enabled = enabled;
        }
        if let Some(auto) = auto_refresh {
            next.auto_refresh = auto;
        }
        if let Some(id) = current {
            next.find(&id)?;
            next.current = id;
        }
        s.replace(next, None, None)
    })
}

/// 登录信息为空时只允许沿用原地址的凭据，不得将其他来源的令牌发送给新的地址。
fn new_token(source: &Source, token: Option<&str>) -> Result<Option<Secret>, String> {
    if !source.private() {
        if token.is_some_and(|value| !value.is_empty()) {
            return Err(
                "AUTH_MODE:无需认证的来源不能携带访问令牌，请清除令牌或改用 HTTPS 认证".into(),
            );
        }
        return Ok(None);
    }
    token.filter(|v| !v.is_empty()).map(Secret::new).transpose()
}

/// 新增或编辑来源，成功后激活该来源。失败保留旧配置、缓存及凭据。
/// test_ticket 仅在本次连接测试通过客户端完整校验后传入；allow_offline 仅用于用户确认临时网络故障。
#[tauri::command]
pub async fn online_save_source(
    state: State<'_, Online>,
    source: Source,
    token: Option<String>,
    test_ticket: Option<u64>,
    allow_offline: Option<bool>,
) -> Result<Settings, String> {
    save_source(
        &state,
        source,
        token,
        test_ticket,
        allow_offline.unwrap_or_default(),
    )
    .await
}

impl Session {
    /// 从已校验的同一编辑会话取回后端原始响应，绝不接受前端指定缓存正文、时间或 ETag。
    /// 更名及编辑网页不改变连接身份；来源、地址、认证方式或凭据变化必须作废这次试连。
    fn tested_bytes(
        &self,
        ticket: u64,
        old: Option<&Source>,
        current: &Source,
        secret: Option<&Secret>,
        fresh: bool,
    ) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        let data = self
            .probe
            .as_ref()
            .and_then(|p| p.catalog.as_ref())
            .ok_or(STALE)?;
        if self.test_ticket != ticket
            || data.original_id.as_deref() != old.map(|s| s.id.as_str())
            || !current.same_endpoint(&data.source)
            || fresh != data.fresh_token
        {
            return Err(STALE.into());
        }
        let mut bytes = data.bytes.clone();
        match (&data.credential, secret) {
            (Some(proof), Some(key)) => {
                proof.rebind(&data.source.id, &current.id, key, &mut bytes)?
            }
            (None, None) => {}
            _ => return Err(STALE.into()),
        }
        // 试连后若后台刷新已经在同一身份下接受了更晚的数据，不要把目录和检查时间倒回去。
        if !fresh
            && old.is_some_and(|s| s.id == current.id)
            && self
                .store
                .cached(current, secret)?
                .is_some_and(|saved| saved.checked_at > data.checked_at)
        {
            return Ok(None);
        }
        Ok(Some(bytes))
    }
}

/// 保存不重发 GET。只在已开启且新增或改变 HTTP 目标时单独复核域名，已有确认的改名支持离线执行。
/// 验证期间不持锁，随后必须再次核实代次，防止停用、删除、重置或另一次保存后重新写入旧设置。
async fn save_source(
    state: &Online,
    source: Source,
    token: Option<String>,
    test_ticket: Option<u64>,
    allow_offline: bool,
) -> Result<Settings, String> {
    let token = token.map(Zeroizing::new);
    let (next, old, epoch, cancel) = state.access(|s| {
        let (next, old) = s.store.settings.prepare(source)?;
        Ok((next, old, s.epoch, s.cancel.clone()))
    })?;
    let current = next.find(&next.current)?;
    let address = current.confirmed_address()?;
    let fresh = new_token(current, token.as_ref().map(|t| t.as_str()))?;
    let changed = old.as_ref().is_none_or(|saved| saved.id != current.id);
    let was_confirmed = old
        .as_ref()
        .is_some_and(|saved| !changed && saved.confirmed_address().is_ok());
    if next.enabled && !was_confirmed && test_ticket.is_none() && address.scheme() == "http" {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(STALE.into()),
            verified = transport::validate_target(&address, allow_offline) => verified?,
        }
    }
    state.access(|s| {
        if s.epoch != epoch {
            return Err(STALE.into());
        }
        let retained = if current.private() && fresh.is_none() {
            if changed {
                return Err("TOKEN:请为此目录填写只读访问令牌".into());
            }
            s.saved_secret(current)?
        } else {
            None
        };
        let discard = old.as_ref().filter(|_| changed || fresh.is_some());
        let replacement = fresh.as_ref().map(|value| (current, value));
        let tested = if let Some(ticket) = test_ticket {
            s.tested_bytes(
                ticket,
                old.as_ref(),
                current,
                fresh.as_ref().or(retained.as_ref()),
                fresh.is_some(),
            )?
        } else {
            None
        };
        s.store.replace(
            next.clone(),
            discard,
            replacement,
            tested.as_ref().map(|b| b.as_slice()),
        )?;
        s.invalidate();
        Ok(next.clone())
    })
}

/// 只删除来源配置、私有凭据及目录缓存，不访问本地提示词库。
#[tauri::command]
pub async fn online_delete_source(
    state: State<'_, Online>,
    id: String,
) -> Result<Settings, String> {
    state.access(|s| {
        let old = s.store.settings.find(&id)?.clone();
        let next = s.store.settings.without(&id)?;
        s.replace(next, Some(&old), None)
    })
}

/// 用户显式试连：单次 GET 即可获得目录。只有随后保存且确认同一票据才持久化。
/// 测试新令牌失败不能撤销现有账号；原凭据失效仍执行标准的受限缓存撤销流程。
#[tauri::command]
pub async fn online_test_source(
    state: State<'_, Online>,
    source: Source,
    token: Option<String>,
    request_id: Option<String>,
) -> Result<CatalogResult, String> {
    test_source(&state, source, token, request_id.unwrap_or_default()).await
}

/// 调用者在取消测试或丢弃草稿时可按编辑请求 ID 中止 DNS、下载或释放未提交结果。
/// 取消旧编辑会话不会破坏下一次请求，重复取消没有副作用。
#[tauri::command]
pub async fn online_cancel_test(
    state: State<'_, Online>,
    request_id: String,
) -> Result<(), String> {
    state.access(|s| {
        if s.probe.as_ref().is_some_and(|p| p.request_id == request_id) {
            s.cancel_test();
        }
        Ok(())
    })
}

async fn test_source(
    state: &Online,
    source: Source,
    token: Option<String>,
    request_id: String,
) -> Result<CatalogResult, String> {
    let token = token.map(Zeroizing::new);
    let (current, original_id, key, saved_id, ticket, cancel) = state.access(|s| {
        if request_id.len() > 128 {
            return Err(STALE.into());
        }
        let (next, old) = s.store.settings.prepare(source)?;
        let current = next.active(&next.current)?;
        let (key, saved_id) = match new_token(current, token.as_ref().map(|t| t.as_str()))? {
            Some(key) => (Some(key), None),
            None if current.private() && old.as_ref().is_some_and(|o| o.id == current.id) => {
                (s.saved_secret(current)?, Some(current.id.clone()))
            }
            None if current.private() => return Err("TOKEN:请填写只读访问令牌".into()),
            None => (None, None),
        };
        s.cancel_test();
        let cancel = CancellationToken::new();
        s.test_ticket += 1;
        s.probe = Some(Probe {
            request_id,
            saved_id: saved_id.clone(),
            cancel: cancel.clone(),
            catalog: None,
        });
        Ok((
            current.clone(),
            old.map(|o| o.id),
            key,
            saved_id,
            s.test_ticket,
            cancel,
        ))
    })?;
    drop(token);
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(STALE.into()),
        data = transport::download(&current, key.as_ref(), None) => data,
    };
    let cache = state.access(|s| {
        // 切换配置或更新的试连可能刚好与网络完成同时发生，检查后再处理失效凭据。
        if s.test_ticket != ticket || cancel.is_cancelled() {
            return Err(STALE.into());
        }
        let checked = s.checked_auth(saved_id.as_deref(), s.epoch, result);
        if checked.is_err() {
            s.cancel_test();
        }
        checked
    })?;
    let mut bytes = Zeroizing::new(serde_json::to_vec(&cache).map_err(|_| "无法读取测试目录")?);
    let credential = if let Some(key) = &key {
        key.seal(&current.id, &mut bytes)?;
        Some(key.test_credential()?)
    } else {
        None
    };
    state.access(|s| {
        if s.test_ticket != ticket || cancel.is_cancelled() {
            return Err(STALE.into());
        }
        s.probe.as_mut().ok_or(STALE)?.catalog = Some(TestedCatalog {
            original_id,
            source: current,
            fresh_token: key.is_some() && saved_id.is_none(),
            credential,
            bytes,
            checked_at: cache.checked_at,
        });
        Ok(CatalogResult {
            catalog: cache.catalog,
            checked_at: cache.checked_at,
            ticket: Some(ticket),
        })
    })
}

/// 用户主动打开已配置页面。内部 HTTP 网页只允许与目录相同的受信站点。
/// 交给系统浏览器前在锁外复核解析结果并再次确认来源，后续浏览器重定向不受应用控制。
#[tauri::command]
pub async fn online_open(
    state: State<'_, Online>,
    id: String,
    kind: String,
    path: Option<String>,
    pr: Option<u64>,
) -> Result<(), String> {
    let (url, cancel) = state.access(|s| {
        let target = s
            .store
            .settings
            .active(&id)?
            .target(&kind, path.as_deref(), pr)?;
        Ok((target, s.cancel.clone()))
    })?;
    if url.starts_with("http://") {
        let address = url::Url::parse(&url).map_err(|_| "无法识别该来源的网页地址")?;
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(STALE.into()),
            verified = transport::validate_target(&address, false) => verified?,
        }
    }
    state.access(|s| {
        let current = s
            .store
            .settings
            .active(&id)?
            .target(&kind, path.as_deref(), pr)?;
        if current == url {
            Ok(())
        } else {
            Err(STALE.into())
        }
    })?;
    super::shell::open_web(url).await
}

/// 返回同一账号上次已确认的缓存。尚未获取或缓存不可用时返回空，不联网。
#[tauri::command]
pub async fn online_cache(
    state: State<'_, Online>,
    id: String,
) -> Result<Option<CatalogResult>, String> {
    state.access(|s| {
        let source = s.store.settings.active(&id)?.clone();
        let secret = s.saved_secret(&source)?;
        Ok(s.store
            .cached(&source, secret.as_ref())?
            .map(|saved| CatalogResult {
                catalog: saved.catalog,
                checked_at: saved.checked_at,
                ticket: None,
            }))
    })
}

/// 同一来源的手动及自动刷新由页面合并，意外重复调用由后端撤销旧请求。仅最后一次响应有权写入缓存。
/// skip_cache 为 true 表示本机缓存缺失或无法通过客户端校验，勿再用同一 ETag 换取无效的 304 响应。
#[tauri::command]
pub async fn online_refresh(
    state: State<'_, Online>,
    id: String,
    skip_cache: Option<bool>,
) -> Result<CatalogResult, String> {
    refresh(&state, id, skip_cache.unwrap_or(false)).await
}

/// 下载过程中不持有配置互斥量。在任何缓存写入之前验证请求代次，防止旧来源结果污染当前来源。
async fn refresh(state: &Online, id: String, skip_cache: bool) -> Result<CatalogResult, String> {
    let (source, secret, cached, ticket, cancel) = state.access(|s| {
        let source = s.store.settings.active(&id)?.clone();
        let secret = s.saved_secret(&source)?;
        let previous = if skip_cache {
            None
        } else {
            s.store.cached(&source, secret.as_ref())?
        };
        s.invalidate_refresh();
        Ok((source, secret, previous, s.epoch, s.cancel.clone()))
    })?;
    let result = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Err(STALE.into()),
        data=transport::download(&source,secret.as_ref(),cached)=>data,
    };
    let cache = state.access(|s| s.checked_auth(Some(&id), ticket, result))?;
    let mut bytes = serde_json::to_vec(&cache).map_err(|_| "无法保存当前目录")?;
    if let Some(secret) = secret {
        secret.seal(&id, &mut bytes)?;
    }
    state.access(|s| {
        s.verify(&id, ticket)?;
        s.pending = Some(bytes);
        Ok(CatalogResult {
            catalog: cache.catalog,
            checked_at: cache.checked_at,
            ticket: Some(ticket),
        })
    })
}

/// 渲染层完成协议、模板及组合校验后确认下载。过期请求或写入失败时保留上一次有效缓存。
#[tauri::command]
pub async fn online_accept(
    state: State<'_, Online>,
    id: String,
    ticket: u64,
) -> Result<(), String> {
    state.access(|s| s.accept(&id, ticket))
}
