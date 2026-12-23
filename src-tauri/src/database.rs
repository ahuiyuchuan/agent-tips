//! SQLite 只保存一份完整的本地提示词库快照。模板、组合引用和历史同步提交，
//! 避免删除片段时因应用中断留下悬空引用。正文只作为数据绑定，禁止写入日志。
//! @author ahui
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};
use tauri::{Manager, State};
pub(crate) mod backups;
mod reset;

/// 重置意图由用户确认，未识别的值在进入数据库事务前拒绝。
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ResetKind {
    Settings,
    Builtins,
    Factory,
}

/// 连接在应用内共享，互斥范围仅覆盖单次读取或条件写入。
pub struct Library(Mutex<Connection>);

/// 初始版本为 0，空正文表示首次打开，具体业务格式由渲染层按 schema 校验。
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Snapshot {
    revision: u32,
    content: Option<String>,
}

/// 旧版两个 SQLite 文件从未设置 user_version（均为 0）。遇到其他值一律停止，
/// 不能把乐观并发用的 revision 或内置内容 catalogVersion 误当成表结构的版本号。
pub(crate) fn check_schema(db: &Connection) -> Result<(), String> {
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(storage_error)?;
    if version != 0 {
        return Err("数据库结构版本不兼容，请下载兼容的新版本。原文件已保留".into());
    }
    Ok(())
}

/// 创建快照时用于区分可重试的并发占用，其他错误仍显示各自的处理建议。
pub(super) const BUSY: &str = "数据库正在被占用，请关闭其他程序后重试";

/// 只透传 SQLite 的分类，不公开文件路径、原始 SQL 及用户数据。
pub(crate) fn storage_error(err: rusqlite::Error) -> String {
    use rusqlite::ErrorCode::*;
    match err.sqlite_error_code() {
        Some(DatabaseBusy | DatabaseLocked) => BUSY,
        Some(DatabaseCorrupt | NotADatabase) => "数据库文件损坏，请保留原文件并检查可用备份",
        Some(DiskFull) => "磁盘空间不足，请释放空间后重试",
        Some(ReadOnly | CannotOpen | PermissionDenied) => "无法访问数据目录，请检查路径和读写权限",
        _ => "数据库结构异常或读写失败，请先备份数据目录再检查文件",
    }
    .into()
}

/// 库快照格式 1 独立于应用发布版本。缺少 catalogVersion 时按早期内置目录兼容读取。
/// 详细字段和引用仍由 librarySchema 检查，识别到未来版本时不要触碰原文。
fn check_format(value: &serde_json::Value) -> Result<(), String> {
    if value["version"].as_u64().is_some_and(|v| v > 1)
        || value["catalogVersion"].as_u64().is_some_and(|v| v > 3)
    {
        return Err("提示词库数据版本过新，请下载兼容的新版本。原文件已保留".into());
    }
    if value["version"] != 1
        || value
            .get("catalogVersion")
            .is_some_and(|v| v != 1 && v != 2 && v != 3)
    {
        return Err("提示词库内容格式异常，请保留原文件并检查可用备份".into());
    }
    Ok(())
}

impl Library {
    /// 只有全新的库才初始化表和空行。缺表、缺行、损坏或更高版本的旧库不得用默认值修补。
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        let fresh = path == Path::new(":memory:")
            || !path
                .try_exists()
                .map_err(|_| "无法访问数据目录，请检查路径和读写权限")?;
        let conn = Connection::open(path).map_err(storage_error)?;
        check_schema(&conn)?;
        if fresh {
            conn.execute_batch(
                "BEGIN IMMEDIATE;
                 CREATE TABLE library (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    revision INTEGER NOT NULL,
                    content TEXT
                 );
                 INSERT INTO library(id,revision,content) VALUES(1,0,NULL);
                 COMMIT;",
            )
            .map_err(storage_error)?;
        }
        let library = Self(Mutex::new(conn));
        let data = library.read()?;
        match data.content {
            Some(raw) => check_format(
                &serde_json::from_str(&raw)
                    .map_err(|_| "提示词库内容无法解析，请保留原文件并检查备份")?,
            )?,
            None if data.revision != 0 => return Err("提示词库缺少已保存内容，请检查备份".into()),
            None => (),
        }
        Ok(library)
    }

    /// 一次查询同时获取版本和正文，避免使用不同时间点的数据。
    fn read(&self) -> Result<Snapshot, String> {
        let db = self.0.lock().map_err(|_| "本地数据库不可用，请重启应用")?;
        db.query_row(
            "SELECT revision,content FROM library WHERE id=1",
            [],
            |row| {
                Ok(Snapshot {
                    revision: row.get(0)?,
                    content: row.get(1)?,
                })
            },
        )
        .map_err(storage_error)
    }

    /// 仅允许提交基于当前修订、版本兼容的 JSON 对象。单条 UPDATE 自带原子性，
    /// 旧页面迟到的保存请求会被拒绝，调用方须重新加载后再编辑。
    fn write(&self, revision: u32, content: &str) -> Result<u32, String> {
        let next = revision.checked_add(1).ok_or("数据版本超出上限")?;
        let data: serde_json::Value =
            serde_json::from_str(content).map_err(|_| "数据格式错误，未修改提示词库")?;
        check_format(&data)?;
        let db = self.0.lock().map_err(|_| "本地数据库不可用，请重启应用")?;
        check_schema(&db)?;
        let count = db
            .execute(
                "UPDATE library SET revision=?1,content=?2 WHERE id=1 AND revision=?3",
                params![next, content, revision],
            )
            .map_err(|_| "保存失败，请检查磁盘空间和写入权限")?;
        if count != 1 {
            return Err("提示词库已变化，请重新加载后再试".into());
        }
        Ok(next)
    }
}

/// 读取当前用户本机的完整提示词库，失败时不返回默认值。
#[tauri::command]
pub fn load_library(library: State<'_, Library>) -> Result<Snapshot, String> {
    library.read()
}

/// revision 为读取时的版本，content 为完整 JSON 文本。成功返回新版本，失败保留原数据。
#[tauri::command]
pub fn save_library(
    library: State<'_, Library>,
    revision: u32,
    content: String,
) -> Result<u32, String> {
    library.write(revision, &content)
}

/// revision 为读库版本，before 为前端规范化后的原库，content 为已校验的重置结果。
/// session 仅含当前工作台草稿和非敏感界面偏好。备份、双库提交和会话撤销均在阻塞线程协调，
/// 成功返回新版本与本机备份目录，失败保留原状态，避免阻塞窗口事件循环。
#[tauri::command]
pub(crate) async fn reset_library(
    app: tauri::AppHandle,
    revision: u32,
    content: String,
    before: String,
    kind: ResetKind,
    session: serde_json::Value,
) -> Result<reset::Receipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use crate::services::{online::Online, zentao};
        let _files = backups::lock_files()?;
        reset::Request {
            revision,
            content,
            before,
            kind,
            session,
        }
        .apply(
            &app.state::<Library>(),
            &app.state::<Online>(),
            &app.state::<zentao::Connection>(),
        )
    })
    .await
    .map_err(|_| "无法执行重置，请重新打开应用检查数据")?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 用旧版单行表和脱敏出厂快照模拟升级，确认启动建表不会覆盖旧内容或把版本号归零。
    #[test]
    fn existing_library_survives_upgrade_and_reopen() {
        let path = std::env::temp_dir().join(format!("agent-tips-{}.db", uuid::Uuid::new_v4()));
        let legacy = include_str!("../../tests/fixtures/library-v010.json");
        {
            let db = Connection::open(&path).unwrap();
            db.execute_batch(
                "CREATE TABLE library (id INTEGER PRIMARY KEY CHECK(id=1),
                 revision INTEGER NOT NULL, content TEXT);",
            )
            .unwrap();
            db.execute("INSERT INTO library VALUES (1,7,?1)", [legacy])
                .unwrap();
        }
        {
            let library = Library::open(&path).unwrap();
            let snapshot = library.read().unwrap();
            assert_eq!(snapshot.revision, 7);
            assert_eq!(snapshot.content.as_deref(), Some(legacy));
            assert_eq!(library.write(7, legacy), Ok(8));
        }
        let reopened = Library::open(&path).unwrap().read().unwrap();
        assert_eq!(reopened.revision, 8);
        assert_eq!(reopened.content.as_deref(), Some(legacy));
        std::fs::remove_file(path).unwrap();
    }

    /// 验证中文、多行和 SQL 特殊字符能往返，旧版本无法覆盖最新数据。
    #[test]
    fn rejects_stale_or_invalid_snapshots() {
        let library = Library::open(":memory:").unwrap();
        assert_eq!(
            library.read().unwrap(),
            Snapshot {
                revision: 0,
                content: None
            }
        );
        let text = r#"{"version":1,"name":"检查 'SQL'\n后端"}"#;
        assert_eq!(library.write(0, text), Ok(1));
        assert!(library.write(0, r#"{"version":1,"old":true}"#).is_err());
        assert!(library.write(1, "not json").is_err());
        assert_eq!(
            library.read().unwrap(),
            Snapshot {
                revision: 1,
                content: Some(text.into())
            }
        );
    }
}
