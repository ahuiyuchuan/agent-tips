//! SQLite 只保存一份完整的本地提示词库快照。模板、组合引用和历史同步提交，
//! 避免删除片段时因应用中断留下悬空引用。正文只作为数据绑定，禁止写入日志。
//! @author ahui
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};
use tauri::{Manager, State};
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

impl Library {
    /// 创建或打开数据库，路径不可写、架构不兼容时向启动流程返回错误。
    pub fn open(path: impl AsRef<Path>) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS library (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                revision INTEGER NOT NULL,
                content TEXT
             );
             INSERT OR IGNORE INTO library(id,revision,content) VALUES(1,0,NULL);",
        )?;
        Ok(Self(Mutex::new(conn)))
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
        .map_err(|_| "读取提示词库失败，请检查数据库文件".into())
    }

    /// 仅允许提交基于当前版本的非空 JSON 对象。单条 UPDATE 自带原子性，
    /// 旧页面迟到的保存请求会被拒绝，调用方须重新加载后再编辑。
    fn write(&self, revision: u32, content: &str) -> Result<u32, String> {
        let next = revision.checked_add(1).ok_or("数据版本超出上限")?;
        if !matches!(serde_json::from_str(content),Ok(serde_json::Value::Object(ref map)) if !map.is_empty())
        {
            return Err("数据格式错误，未修改提示词库".into());
        }
        let db = self.0.lock().map_err(|_| "本地数据库不可用，请重启应用")?;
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
        let text = r#"{"name":"检查 'SQL'\n后端"}"#;
        assert_eq!(library.write(0, text), Ok(1));
        assert!(library.write(0, r#"{"old":true}"#).is_err());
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
