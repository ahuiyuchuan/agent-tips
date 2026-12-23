//! 重置仅操作应用登记的两个 SQLite 文件。使用回滚日志下的跨库事务，备份验证成功后才允许写库。
//! 自动备份与用户导出的个人备份隔离，不读取、修改或复制 Windows 凭据。
//! @author ahui
use super::{backups, Library, ResetKind};
use crate::services::{online::Online, zentao};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashSet, path::Path};
use uuid::Uuid;

const INVALID: &str = "重置数据、草稿或会话偏好格式错误，已取消操作";
const CONFLICT: &str = "提示词库已变化，请重新加载后再试";
#[cfg(test)]
use backups::BACKUP;
const ONLINE: &str = "在线提示词库损坏、被占用或无法备份，请检查 online-prompts.db";
const SAVE: &str = "数据重置失败，请检查文件占用、磁盘空间和写入权限";

pub(super) struct Request {
    pub revision: u32,
    pub content: String,
    pub before: String,
    pub kind: ResetKind,
    pub session: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    pub(super) revision: u32,
    pub(super) backup_path: String,
}

/// 限制 IPC 里的配置和会话字段，草稿变量字典由用户命名，不将其误判成程序登录凭据。
pub(super) fn contains_credential(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.iter().any(|(key, item)| {
            matches!(
                key.to_ascii_lowercase().as_str(),
                "password"
                    | "secret"
                    | "token"
                    | "authorization"
                    | "accesstoken"
                    | "access_token"
                    | "refreshtoken"
                    | "api_key"
                    | "apikey"
            ) || (!matches!(key.as_str(), "values" | "imported") && contains_credential(item))
        }),
        Value::Array(items) => items.iter().any(contains_credential),
        _ => false,
    }
}

/// 业务字段完整校验由前端共用 librarySchema 执行。原生侧独立保护版本、组合依赖与凭据边界，
/// 避免普通保存接口可接受的任意非空对象被误用为重置结果。
pub(super) fn snapshot(raw: &str) -> Result<Value, String> {
    let data = parse_snapshot(raw, false)?;
    if !data["integration"].is_object()
        || !data["workspaceDrafts"].is_array()
        || !data["shortcutIds"].is_array()
    {
        return Err(INVALID.into());
    }
    Ok(data)
}

/// 早期原始快照允许省略工作台草稿、追问和禅道设置，恢复后仍由共享业务格式补全默认项。
pub(super) fn archived_snapshot(raw: &str) -> Result<Value, String> {
    parse_snapshot(raw, true)
}

/// 旧库中的快捷追问只是一组快捷入口，按 librarySchema 启动规则过滤已删除和重复的引用。
/// 新提交的引用必须真实存在。两种模式均拒绝缺失的组合成员，避免恢复后改变组合输出。
fn parse_snapshot(raw: &str, archived: bool) -> Result<Value, String> {
    let mut data: Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    super::check_format(&data)?;
    if data.get("integration").is_some_and(|v| !v.is_object())
        || !data["remember"].is_boolean()
        || !matches!(data["theme"].as_str(), Some("system" | "dark" | "light"))
        || !data["history"].is_array()
        || data.get("workspaceDrafts").is_some_and(|v| !v.is_array())
        || contains_credential(&data)
    {
        return Err(INVALID.into());
    }
    let mut ids = HashSet::new();
    for prompt in data["prompts"].as_array().ok_or(INVALID)? {
        let id = prompt["id"].as_str().ok_or(INVALID)?;
        if id.is_empty()
            || !ids.insert(id)
            || !prompt["body"]
                .as_str()
                .is_some_and(|x| !x.trim().is_empty())
            || !prompt["name"]
                .as_str()
                .is_some_and(|x| !x.trim().is_empty())
        {
            return Err(INVALID.into());
        }
    }
    let mut combos = HashSet::new();
    for combo in data["combos"].as_array().ok_or(INVALID)? {
        let entries = combo["ids"].as_array().ok_or(INVALID)?;
        let mut seen = HashSet::new();
        if !combos.insert(combo["id"].as_str().ok_or(INVALID)?)
            || entries.is_empty()
            || !entries.iter().all(|entry| {
                entry
                    .as_str()
                    .is_some_and(|id| ids.contains(id) && seen.insert(id))
            })
        {
            return Err(INVALID.into());
        }
    }
    if let Some(shortcuts) = data.get("shortcutIds") {
        let list = shortcuts.as_array().ok_or(INVALID)?;
        let mut kept = Vec::new();
        for item in list {
            let id = item.as_str().ok_or(INVALID)?;
            if ids.remove(id) {
                kept.push(item.clone());
            } else if !archived {
                return Err(INVALID.into());
            }
        }
        if kept.len() != list.len() {
            data["shortcutIds"] = Value::Array(kept);
        }
    }
    Ok(data)
}

/// 暂存位和工作台保存点共用同一组约束。无论最终是否放入前八份，都先校验再写会话文件。
fn draft_id(draft: &Value) -> Result<&str, String> {
    let id = draft["id"].as_str().ok_or(INVALID)?;
    if Uuid::parse_str(id).is_err()
        || !draft["name"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 80)
        || !draft["ids"]
            .as_array()
            .is_some_and(|list| list.len() <= 2000 && list.iter().all(Value::is_string))
        || !matches!(draft["mode"].as_str(), Some("all" | "task" | "bug"))
        || !draft["lastFlow"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 120)
        || draft.get("stageId").is_some_and(|v| {
            !v.as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 120)
        })
        || !draft["include"].is_boolean()
        || !draft["notesOn"].is_boolean()
        || draft.get("values").is_some_and(|v| !v.is_object())
    {
        return Err(INVALID.into());
    }
    Ok(id)
}

/// 只在用户确认重置或恢复后合入临时草稿。即时和定期备份不经过这里。
/// 旧版会话可省略 savedWorkspace，保存点独立于八个暂存位，完整列表另存 session.json。
fn include_drafts(data: &mut Value, session: &mut Value) -> Result<(), String> {
    let fields = session.as_object().ok_or(INVALID)?;
    let drafts = session["drafts"].as_array().ok_or(INVALID)?;
    let valid_view = |view: &Value| {
        view.as_object().is_some_and(|v| v.len() == 2)
            && matches!(view["kind"].as_str(), Some("task" | "bug"))
            && matches!(view["sort"].as_str(), Some("id" | "priority" | "deadline"))
    };
    if drafts.len() > 8
        || contains_credential(session)
        || !fields.keys().all(|k| {
            matches!(
                k.as_str(),
                "currentDraft" | "savedWorkspace" | "drafts" | "sidebarCollapsed" | "zenView"
            )
        })
        || fields
            .get("sidebarCollapsed")
            .is_some_and(|v| !v.is_boolean())
        || fields.get("zenView").is_some_and(|v| !valid_view(v))
    {
        return Err(INVALID.into());
    }
    // 开启持久化时只信任原库中的保存点。关闭后，工作台仍能在本次会话中取回最近保存的版本。
    if let Some(saved) = fields.get("savedWorkspace") {
        if data["persistDrafts"] != false {
            return Err(INVALID.into());
        }
        data["savedWorkspace"] = saved.clone();
    }
    let mut seen = HashSet::new();
    if let Some(saved) = data.get("savedWorkspace") {
        seen.insert(draft_id(saved)?);
    }
    let mut merged = Vec::new();
    for draft in fields
        .get("currentDraft")
        .into_iter()
        .chain(drafts)
        .chain(data["workspaceDrafts"].as_array().ok_or(INVALID)?)
    {
        if seen.insert(draft_id(draft)?) && merged.len() < 8 {
            merged.push(draft.clone());
        }
    }
    // 工作台读取时同 ID 的保存点优先于暂存列表。把最新编辑写入该位置，原版本留给用户核对。
    if let Some(current) = fields.get("currentDraft") {
        if data["savedWorkspace"]["id"] == current["id"] {
            session["savedWorkspace"] =
                std::mem::replace(&mut data["savedWorkspace"], current.clone());
        }
    }
    data["workspaceDrafts"] = Value::Array(merged);
    Ok(())
}

impl Request {
    /// 限定非出厂操作的影响范围。内置重置允许重映射旧的组合、草稿与项目规则引用，
    /// 但不能借此改变连接站点或用户偏好。出厂重置不保留原来的站点和登录记忆开关。
    fn verify_scope(&self, before: &Value, after: &Value) -> Result<(), String> {
        let keep = |keys: &[&str]| keys.iter().all(|k| before[*k] == after[*k]);
        let integration = |keys: &[&str]| {
            keys.iter()
                .all(|k| before["integration"][*k] == after["integration"][*k])
        };
        let valid = match self.kind {
            ResetKind::Settings => {
                keep(&[
                    "prompts",
                    "combos",
                    "shortcutIds",
                    "history",
                    "previousPrompts",
                    "organization",
                ]) && integration(&["server", "remember", "binding", "rules"])
            }
            ResetKind::Builtins => {
                keep(&[
                    "remember",
                    "globalSearch",
                    "theme",
                    "persistDrafts",
                    "dismissStar",
                ]) && integration(&["enabled", "cache", "server", "remember", "binding"])
            }
            ResetKind::Factory => {
                after["integration"]["server"] == ""
                    && after["integration"]["remember"] == false
                    && after["savedWorkspace"].is_null()
                    && after["history"].as_array().is_some_and(Vec::is_empty)
                    && after["workspaceDrafts"]
                        .as_array()
                        .is_some_and(Vec::is_empty)
            }
        };
        if !valid {
            return Err("提交的数据超出本次重置范围，请重新检查".into());
        }
        Ok(())
    }

    /// 锁顺序固定为本地库、在线会话、禅道提交。持锁期间不联网、不调用凭据管理器。
    /// 工作台和在线业务的常规保存只能发生在本事务之前或之后。
    pub(super) fn apply(
        self,
        library: &Library,
        online: &Online,
        zen: &zentao::Connection,
    ) -> Result<Receipt, String> {
        let before = snapshot(&self.before)?;
        self.verify_scope(&before, &snapshot(&self.content)?)?;
        let guard = library.0.lock().map_err(|_| SAVE)?;
        let local = Path::new(guard.path().ok_or(SAVE)?);
        online.with_library_reset(self.kind, |remote, settings| {
            self.replace(local, remote, settings, before, zen, false)
        })
    }

    /// 恢复本机副本与三种重置共用同一事务边界和草稿保护。恢复时数据由只读快照提供，
    /// 只替换已验证的业务行，绝不复制备份中的 SQL 对象、凭据或未验证缓存。
    pub(super) fn replace(
        self,
        local: &Path,
        remote: &Path,
        settings: Option<&str>,
        before: Value,
        zen: &zentao::Connection,
        restoring: bool,
    ) -> Result<Receipt, String> {
        let next = self.revision.checked_add(1).ok_or("数据版本超出上限")?;
        let mut db = prepare_pair(local, remote)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| SAVE)?;
        let mut original = original_data(&tx, self.revision, Some(before))?;
        let mut session = self.session;
        include_drafts(&mut original, &mut session)?;
        // 应用仅在持久化开启时读回草稿。只修改可还原的备份副本，原开关记录在会话文件中。
        let persist = original["persistDrafts"].as_bool().unwrap_or(true);
        session["persistDrafts"] = Value::Bool(persist);
        if !persist
            && (original.get("savedWorkspace").is_some()
                || original["workspaceDrafts"]
                    .as_array()
                    .is_some_and(|s| !s.is_empty()))
        {
            original["persistDrafts"] = Value::Bool(true);
        }
        // BEGIN IMMEDIATE 已阻止其他写入。备份连接只读两个源库，验证成功前不执行 UPDATE。
        let prefix = if restoring { "restore" } else { "reset" };
        let backup_path = backups::publish(local, remote, &original, &session, prefix, None)?;
        let changed = tx
            .execute(
                "UPDATE library SET revision=?1,content=?2 WHERE id=1 AND revision=?3",
                params![next, self.content, self.revision],
            )
            .map_err(|_| SAVE)?;
        if changed != 1 {
            return Err(CONFLICT.into());
        }
        if let Some(settings) = settings {
            tx.execute(
                "INSERT OR REPLACE INTO online.settings(id,content) VALUES(1,?1)",
                [settings],
            )
            .map_err(|_| ONLINE)?;
        }
        if restoring || self.kind == ResetKind::Factory {
            tx.execute("DELETE FROM online.catalogs", [])
                .map_err(|_| ONLINE)?;
            zen.commit_factory_reset(|| tx.commit().map_err(|_| SAVE.into()))?;
        } else {
            tx.commit().map_err(|_| SAVE)?;
        }
        Ok(Receipt {
            revision: next,
            backup_path,
        })
    }
}

/// 读到的修订号与界面确认时一致才允许操作。全新库的空行使用内置值，其他情况始终以磁盘为准。
pub(super) fn original_data(
    tx: &Connection,
    expected: u32,
    before: Option<Value>,
) -> Result<Value, String> {
    let (revision, stored): (u32, Option<String>) = tx
        .query_row("SELECT revision,content FROM library WHERE id=1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(super::storage_error)?;
    if revision != expected {
        return Err(CONFLICT.into());
    }
    // 初次启动的空行采用前端初始化值。已有数据以 SQLite 原文为准，
    // 避免升级时的字段补全或渲染层排序无意覆盖重置前的原始内容。
    let mut original: Value = match stored {
        None if revision == 0 => before.ok_or(INVALID)?,
        Some(raw) => serde_json::from_str(&raw).map_err(|_| INVALID)?,
        None => return Err(INVALID.into()),
    };
    super::check_format(&original)?;
    if contains_credential(&original) {
        return Err(INVALID.into());
    }
    if original.get("workspaceDrafts").is_none() {
        original["workspaceDrafts"] = Value::Array(Vec::new());
    }
    Ok(original)
}

/// 重置和快照都使用独立的双库连接，避免将 ATTACH 和日志模式泄露给后续的普通写入。
pub(super) fn prepare_pair(local: &Path, remote: &Path) -> Result<Connection, String> {
    // 独立连接关闭即释放 ATTACH。禁用 WAL、内存日志等不具备跨文件崩溃一致性的模式。
    let db = pair(local, remote)?;
    super::check_schema(&db)?;
    if db
        .query_row("PRAGMA online.user_version", [], |r| r.get::<_, i64>(0))
        .map_err(super::storage_error)?
        != 0
    {
        return Err("在线数据库结构版本不兼容，请下载兼容的新版本".into());
    }
    for pragma in ["PRAGMA main.journal_mode", "PRAGMA online.journal_mode"] {
        let mode: String = db
            .query_row(pragma, [], |row| row.get(0))
            .map_err(super::storage_error)?;
        if !matches!(mode.as_str(), "delete" | "persist" | "truncate") {
            return Err("当前数据库日志模式不支持安全重置，未修改任何数据".into());
        }
    }
    db.execute_batch(
        "PRAGMA main.synchronous=FULL;
                 PRAGMA online.synchronous=FULL;
                 PRAGMA online.secure_delete=ON;",
    )
    .map_err(super::storage_error)?;
    Ok(db)
}

/// 只打开已存在的数据库，不在路径失效时意外创建空库。文件名用参数绑定，禁止 IPC 指定路径。
pub(super) fn pair(local: &Path, remote: &Path) -> Result<Connection, String> {
    let db = Connection::open_with_flags(local, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(super::storage_error)?;
    db.execute(
        "ATTACH DATABASE ?1 AS online",
        [remote.to_str().ok_or(ONLINE)?],
    )
    .map_err(super::storage_error)?;
    Ok(db)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, path::PathBuf};

    /// 测试从不打开用户目录。为了验证跨文件回滚，使用本次测试专有的磁盘数据库。
    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("agent-tips-reset-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn databases(&self) -> (Library, Online) {
            let library = Library::open(self.0.join("library.db")).unwrap();
            let path = self.0.join("online-prompts.db");
            // 模拟企业来源，故意将两项偏好关闭，检查重置设置后不会切换到官方库。
            let online = Online::new(path.clone());
            online
                .with_library_reset(ResetKind::Builtins, |_, _| Ok(()))
                .unwrap();
            let settings = json!({
                "current":"596cac22-143e-45ca-8c86-8d537ec47170","enabled":false,"autoRefresh":false,
                "sources":[{"id":"596cac22-143e-45ca-8c86-8d537ec47170","name":"内部测试",
                    "url":"https://catalog.example/one.json","auth":"none"}]
            });
            let db = Connection::open(&path).unwrap();
            db.execute("INSERT INTO settings VALUES(1,?1)", [settings.to_string()])
                .unwrap();
            db.execute(
                "INSERT INTO catalogs VALUES(?1,?2,?3)",
                params![
                    settings["current"].as_str().unwrap(),
                    "https://catalog.example/one.json",
                    b"cache"
                ],
            )
            .unwrap();
            drop(db);
            drop(online);
            (library, Online::new(path))
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
            assert!(self
                .0
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("agent-tips-reset-"));
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn input(kind: ResetKind) -> Request {
        let before = json!({"version":1, "catalogVersion":2, "theme":"dark","remember":true,"integration":{"enabled":true,"remember":false,"server":"","cache":true,"rules":[]},
            "prompts":[{"name":"测试","id":"test","body":"正文","star":false,"category":"复核"}],"combos":[],"history":[],"workspaceDrafts":[],"shortcutIds":[],"previousPrompts":[]});
        let mut after = before.clone();
        if kind != ResetKind::Builtins {
            after["theme"] = json!("system");
        }
        let session = json!({"currentDraft":{"id":Uuid::new_v4().to_string(),"name":"编辑中","ids":["test"],"values":{"名字":"输入"},"lastFlow":"通用","include":true,"notesOn":true,"mode":"all"},
            "drafts":[],"zenView":{"kind":"bug","sort":"priority"},"sidebarCollapsed":true});
        Request {
            revision: 0,
            kind,
            content: after.to_string(),
            before: before.to_string(),
            session,
        }
    }

    fn read_online(path: &Path) -> (Value, usize) {
        let db = Connection::open(path.join("online-prompts.db")).unwrap();
        let (raw, rows): (String, usize) = db
            .query_row(
                "SELECT content, (SELECT COUNT(*) FROM catalogs) FROM settings WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        (serde_json::from_str(&raw).unwrap(), rows)
    }

    #[test]
    fn all_scopes_back_up_full_data_and_change_only_requested_online_state() {
        for kind in [ResetKind::Factory, ResetKind::Settings, ResetKind::Builtins] {
            let root = Fixture::new();
            let (library, online) = root.databases();
            let before = read_online(&root.0);
            let request = input(kind);
            let expected = request.content.clone();
            let mut session = request.session.clone();
            session["persistDrafts"] = Value::Bool(true);
            let result = request
                .apply(&library, &online, &zentao::Connection::default())
                .unwrap();
            assert_eq!(result.revision, 1);
            let backup = Path::new(&result.backup_path);
            let restored = Library::open(backup.join("library.db"))
                .unwrap()
                .read()
                .unwrap();
            assert_eq!(restored.revision, 0);
            let original: Value = serde_json::from_str(&restored.content.unwrap()).unwrap();
            assert_eq!(original["theme"], "dark");
            assert_eq!(original["workspaceDrafts"][0], session["currentDraft"]);
            assert_eq!(
                serde_json::from_slice::<Value>(&fs::read(backup.join("session.json")).unwrap())
                    .unwrap(),
                session
            );
            assert_eq!(library.read().unwrap().content, Some(expected));
            assert_eq!(read_online(backup), before);
            let after = read_online(&root.0);
            match kind {
                ResetKind::Factory => {
                    assert_eq!(after.0["current"], "official");
                    assert_eq!(after.0["sources"].as_array().unwrap().len(), 1);
                    assert_eq!(after.1, 0);
                }
                ResetKind::Settings => {
                    assert_eq!(after.0["current"], before.0["current"]);
                    assert_eq!(after.0["enabled"], true);
                    assert_eq!(after.0["autoRefresh"], true);
                    assert_eq!(after.1, 1);
                }
                ResetKind::Builtins => assert_eq!(after, before),
            }
        }
    }

    #[test]
    fn stale_invalid_and_unwritable_resets_never_change_existing_data() {
        let root = Fixture::new();
        let (library, online) = root.databases();
        let zen = zentao::Connection::default();
        let current = input(ResetKind::Factory).before;
        library.write(0, &current).unwrap();
        let before = read_online(&root.0);
        assert_eq!(
            input(ResetKind::Factory)
                .apply(&library, &online, &zen)
                .unwrap_err(),
            CONFLICT
        );
        let mut req = input(ResetKind::Factory);
        req.revision = 1;
        req.session["token"] = json!("unexpected");
        assert_eq!(req.apply(&library, &online, &zen).unwrap_err(), INVALID);
        let mut req = input(ResetKind::Factory);
        req.revision = 1;
        req.content = r#"{"version":1}"#.into();
        assert_eq!(req.apply(&library, &online, &zen).unwrap_err(), INVALID);
        assert!(!root.0.join("backups").exists());
        fs::write(root.0.join("backups"), b"existing").unwrap();
        let mut req = input(ResetKind::Factory);
        req.revision = 1;
        assert_eq!(req.apply(&library, &online, &zen).unwrap_err(), BACKUP);
        assert_eq!(library.read().unwrap().content, Some(current));
        assert_eq!(library.read().unwrap().revision, 1);
        assert_eq!(read_online(&root.0), before);
    }

    #[test]
    fn first_use_opens_online_storage_and_keeps_nonpersistent_drafts_recoverable() {
        let root = Fixture::new();
        let library = Library::open(root.0.join("library.db")).unwrap();
        let path = root.0.join("online-prompts.db");
        let online = Online::new(path.clone());
        let mut req = input(ResetKind::Builtins);
        let mut before: Value = serde_json::from_str(&req.before).unwrap();
        before["persistDrafts"] = json!(false);
        req.before = before.to_string();
        req.content = req.before.clone();
        let mut drafts = Vec::new();
        for _ in 0..8 {
            let mut draft = req.session["currentDraft"].clone();
            draft["id"] = json!(Uuid::new_v4().to_string());
            drafts.push(draft);
        }
        req.session["drafts"] = json!(&drafts);
        assert!(!path.exists());
        let result = req
            .apply(&library, &online, &zentao::Connection::default())
            .unwrap();
        assert!(path.exists());
        let backup = Path::new(&result.backup_path);
        assert!(backup.join("online-prompts.db").exists());
        let restored = Library::open(backup.join("library.db"))
            .unwrap()
            .read()
            .unwrap();
        let data: Value = serde_json::from_str(&restored.content.unwrap()).unwrap();
        assert_eq!(data["persistDrafts"], true);
        assert_eq!(data["workspaceDrafts"].as_array().unwrap().len(), 8);
        let session: Value =
            serde_json::from_slice(&fs::read(backup.join("session.json")).unwrap()).unwrap();
        assert_eq!(session["persistDrafts"], false);
        assert_eq!(session["drafts"], json!(drafts));
        assert_eq!(session["currentDraft"], data["workspaceDrafts"][0]);
        assert_eq!(library.read().unwrap().content, Some(before.to_string()));
    }

    #[test]
    fn session_only_checkpoint_survives_reset_without_using_a_staging_slot() {
        // 重启后未取回工作台，随后关闭草稿持久化。保存点已从活动库移除，界面仍允许本次使用。
        for count in [0, 8] {
            let root = Fixture::new();
            let (library, online) = root.databases();
            let mut req = input(ResetKind::Factory);
            let mut before: Value = serde_json::from_str(&req.before).unwrap();
            before["persistDrafts"] = json!(false);
            req.before = before.to_string();
            req.revision = library.write(0, &req.before).unwrap();
            let saved = req.session["currentDraft"].clone();
            let drafts: Vec<_> = (0..count)
                .map(|_| {
                    let mut draft = saved.clone();
                    draft["id"] = json!(Uuid::new_v4().to_string());
                    draft
                })
                .collect();
            req.session = json!({"savedWorkspace":saved,"drafts":drafts});
            let expected = req.content.clone();
            let result = req
                .apply(&library, &online, &zentao::Connection::default())
                .unwrap();
            let dir = Path::new(&result.backup_path);
            let backup = Library::open(dir.join("library.db"))
                .unwrap()
                .read()
                .unwrap();
            let archived: Value = serde_json::from_str(&backup.content.unwrap()).unwrap();
            assert_eq!(archived["persistDrafts"], true);
            assert_eq!(archived["savedWorkspace"], saved);
            assert_eq!(archived["workspaceDrafts"], json!(drafts));
            let session: Value =
                serde_json::from_slice(&fs::read(dir.join("session.json")).unwrap()).unwrap();
            assert_eq!(session["persistDrafts"], false);
            assert_eq!(session["savedWorkspace"], saved);
            assert_eq!(library.read().unwrap().content, Some(expected));
        }
    }

    #[test]
    fn edits_win_over_a_matching_checkpoint_but_keep_the_original_in_session() {
        for persist in [true, false] {
            let mut session = input(ResetKind::Builtins).session;
            let mut saved = session["currentDraft"].clone();
            saved["values"]["名字"] = json!("此前保存的版本");
            let mut data = json!({"persistDrafts":persist,"workspaceDrafts":[]});
            if persist {
                data["savedWorkspace"] = saved.clone();
            } else {
                session["savedWorkspace"] = saved.clone();
            }
            include_drafts(&mut data, &mut session).unwrap();
            assert_eq!(data["savedWorkspace"], session["currentDraft"]);
            assert_eq!(data["workspaceDrafts"], json!([]));
            assert_eq!(session["savedWorkspace"], saved);
        }
    }

    #[test]
    fn invalid_or_unexpected_session_checkpoint_is_rejected_before_backup() {
        let saved = input(ResetKind::Builtins).session["currentDraft"].clone();
        let mut malformed = saved.clone();
        malformed["id"] = json!("invalid");
        let mut restricted = saved.clone();
        restricted["token"] = json!("unexpected");
        for (persist, draft) in [(true, saved), (false, malformed), (false, restricted)] {
            let mut data = json!({"persistDrafts":persist,"workspaceDrafts":[]});
            let mut session = json!({"drafts":[],"savedWorkspace":draft});
            assert_eq!(
                include_drafts(&mut data, &mut session).unwrap_err(),
                INVALID
            );
        }
    }

    #[test]
    fn simultaneous_resets_of_same_revision_create_exactly_one_backup() {
        let root = Fixture::new();
        let (library, online) = root.databases();
        let zen = zentao::Connection::default();
        let request = input(ResetKind::Factory);
        let mut original: Value = serde_json::from_str(&request.before).unwrap();
        original["history"] = json!([{"id":"h","name":"旧记录","text":"原文","time":1}]);
        library.write(0, &original.to_string()).unwrap();
        let action = || {
            let mut item = input(ResetKind::Factory);
            item.revision = 1;
            item.before = original.to_string();
            item.apply(&library, &online, &zen)
        };
        let results = std::thread::scope(|scope| {
            let other = scope.spawn(action);
            [action(), other.join().unwrap()]
        });
        let success = results.iter().find_map(|r| r.as_ref().ok()).unwrap();
        assert_eq!(success.revision, 2);
        assert_eq!(
            results.iter().find_map(|r| r.as_ref().err()).unwrap(),
            CONFLICT
        );
        assert_eq!(fs::read_dir(root.0.join("backups")).unwrap().count(), 1);
        let path = Path::new(&success.backup_path).join("library.db");
        let backup = Library::open(path).unwrap().read().unwrap();
        let restored: Value = serde_json::from_str(&backup.content.unwrap()).unwrap();
        assert_eq!(restored["history"], original["history"]);
    }

    #[test]
    fn settings_cannot_replace_content_and_corrupt_online_data_blocks_factory_reset() {
        let root = Fixture::new();
        let (library, online) = root.databases();
        let zen = zentao::Connection::default();
        let mut wrong = input(ResetKind::Settings);
        let mut content: Value = serde_json::from_str(&wrong.content).unwrap();
        content["prompts"] = json!([]);
        wrong.content = content.to_string();
        assert!(wrong
            .apply(&library, &online, &zen)
            .is_err_and(|e| e.contains("重置范围")));
        online
            .with_library_reset(ResetKind::Builtins, |_, _| Ok(()))
            .unwrap();
        let db = Connection::open(root.0.join("online-prompts.db")).unwrap();
        db.execute("UPDATE settings SET content='invalid'", [])
            .unwrap();
        assert!(input(ResetKind::Factory)
            .apply(&library, &online, &zen)
            .is_err_and(|e| e.contains("损坏")));
        assert_eq!(library.read().unwrap().revision, 0);
        assert!(!root.0.join("backups").exists());
    }

    #[test]
    fn late_online_write_failure_rolls_back_both_databases_and_keeps_previous_backup() {
        let root = Fixture::new();
        let (library, online) = root.databases();
        let before = read_online(&root.0);
        let backups = root.0.join("backups");
        fs::create_dir(&backups).unwrap();
        fs::write(backups.join("old"), b"preserved").unwrap();
        let db = Connection::open(root.0.join("online-prompts.db")).unwrap();
        db.execute_batch("CREATE TRIGGER reject_delete BEFORE DELETE ON catalogs BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        let result =
            input(ResetKind::Factory).apply(&library, &online, &zentao::Connection::default());
        assert_eq!(result.unwrap_err(), ONLINE);
        assert_eq!(library.read().unwrap().revision, 0);
        assert_eq!(read_online(&root.0), before);
        assert_eq!(fs::read(backups.join("old")).unwrap(), b"preserved");
    }
}
