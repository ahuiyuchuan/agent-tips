//! SQLite 只保存一份完整的本地提示词库快照。模板、组合引用和历史同步提交，
//! 避免删除片段时因应用中断留下悬空引用。正文只作为数据绑定，禁止写入日志。
//! @author ahui
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};
use tauri::State;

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

#[cfg(test)]
mod tests {
    use super::*;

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
