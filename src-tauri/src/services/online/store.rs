//! 与 library.db 隔离的在线库配置与可重建缓存。按来源一次读取，不遍历其他来源。
//! @author ahui
use super::{
    credentials::{commit_change, Secret},
    Cache, Settings, Source,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use zeroize::Zeroizing;

const DB_ERROR: &str = "无法读写在线提示词库，请检查磁盘空间和数据目录权限";
const INVALID: &str = "在线来源配置已损坏，请检查本机 online-prompts.db，本地提示词库未受影响";

/// 使用独立文件使旧版本不用识别新表。连接由 Online 的配置互斥量保护，不跨网络请求持有事务。
pub(super) struct Store {
    db: Connection,
    pub settings: Settings,
}

impl Store {
    /// 首次使用才建表。配置损坏时返回错误，禁止把用户选择重新初始化为官方源后发起请求。
    pub fn open(path: &Path) -> Result<Self, String> {
        let fresh = path == Path::new(":memory:") || !path.try_exists().map_err(|_| DB_ERROR)?;
        let db = Connection::open(path).map_err(crate::database::storage_error)?;
        crate::database::check_schema(&db)?;
        // 在线库与本地库独立，旧文件缺表时不能把来源偏好重新初始化为默认联网状态。
        if !fresh {
            db.execute_batch(
                "PRAGMA secure_delete=ON; SELECT id,url,content FROM catalogs LIMIT 0;",
            )
            .map_err(|_| INVALID)?;
        } else {
            db.execute_batch(
                "PRAGMA secure_delete = ON; BEGIN IMMEDIATE;
             CREATE TABLE IF NOT EXISTS settings(
                 id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS catalogs(
                 id TEXT PRIMARY KEY, url TEXT NOT NULL, content BLOB NOT NULL
             ); COMMIT;",
            )
            .map_err(|_| DB_ERROR)?;
        }
        let settings = Self::read_settings(&db)?;
        Ok(Self { db, settings })
    }

    /// 重置前重新核实磁盘上的配置。外部替换、损坏或不兼容的配置不能用旧会话覆盖。
    pub(super) fn verify_settings(&self) -> Result<(), String> {
        let disk = Self::read_settings(&self.db)?;
        if disk.enabled != self.settings.enabled
            || disk.auto_refresh != self.settings.auto_refresh
            || disk.current != self.settings.current
            || disk.sources != self.settings.sources
        {
            return Err("在线来源已变化，请重新打开应用后再试".into());
        }
        Ok(())
    }

    pub(super) fn read_settings(db: &Connection) -> Result<Settings, String> {
        let raw: Option<String> = db
            .query_row("SELECT content FROM settings WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| DB_ERROR)?;
        let settings = match raw {
            Some(raw) => {
                let mut data: Settings = serde_json::from_str(&raw).map_err(|_| INVALID)?;
                // 官方地址由构建固定。切换预览或正式构建时不得拿旧地址的 ETag 访问新地址。
                data.sources.retain(|s| !s.official());
                for source in &mut data.sources {
                    source.discard_invalid_confirmation();
                }
                data.sources.insert(0, Source::builtin());
                data.validate(None).map_err(|_| INVALID)?;
                data
            }
            None => Settings::default(),
        };
        Ok(settings)
    }

    /// 替换配置、移除旧身份和保存本次已确认的目录使用同一事务。普通改名不清缓存。
    /// tested 只能来自当前编辑会话在后端留存的响应，私有目录已经用即将提交的凭据加密。
    pub fn replace(
        &mut self,
        next: Settings,
        remove: Option<&Source>,
        replacement: Option<(&Source, &Secret)>,
        tested: Option<&[u8]>,
    ) -> Result<(), String> {
        crate::database::check_schema(&self.db)?;
        next.validate(Some(&self.settings))?;
        let json = serde_json::to_string(&next).map_err(|_| INVALID)?;
        let tx = self.db.transaction().map_err(|_| DB_ERROR)?;
        tx.execute(
            "INSERT OR REPLACE INTO settings(id,content) VALUES(1,?1)",
            [json],
        )
        .map_err(|_| DB_ERROR)?;
        if let Some(source) = remove {
            tx.execute("DELETE FROM catalogs WHERE id=?1", [&source.id])
                .map_err(|_| DB_ERROR)?;
        }
        if let Some(bytes) = tested {
            let source = next.active(&next.current)?;
            tx.execute(
                "INSERT OR REPLACE INTO catalogs(id,url,content) VALUES(?1,?2,?3)",
                params![source.id, source.url, bytes],
            )
            .map_err(|_| DB_ERROR)?;
        }
        commit_change(remove, replacement, || {
            tx.commit().map_err(|_| DB_ERROR.into())
        })?;
        self.settings = next;
        Ok(())
    }

    /// 获取原始 JSON 和 ETag，毫秒时间戳仅用于刷新调度。损坏或换密钥的缓存作为未命中处理。
    pub fn cached(
        &self,
        source: &Source,
        secret: Option<&Secret>,
    ) -> Result<Option<Cache>, String> {
        let raw = self
            .db
            .query_row(
                "SELECT content FROM catalogs WHERE id=?1 AND url=?2",
                params![source.id, source.url],
                |row| row.get::<_, Vec<u8>>(0),
            )
            .optional()
            .map_err(|_| DB_ERROR)?;
        let Some(data) = raw else { return Ok(None) };
        let mut bytes = Zeroizing::new(data);
        if source.private() {
            let key = secret.ok_or(super::credentials::MISSING)?;
            if key.open(&source.id, &mut bytes).is_err() {
                return Ok(None);
            }
        }
        Ok(serde_json::from_slice(&bytes).ok())
    }

    /// 校验完成后单条 SQL 原子替换；加密或磁盘写入失败时保留旧版本。
    pub fn save_cache(&self, source: &Source, bytes: &[u8]) -> Result<(), String> {
        crate::database::check_schema(&self.db)?;
        self.db
            .execute(
                "INSERT OR REPLACE INTO catalogs(id,url,content) VALUES(?1,?2,?3)",
                params![source.id, source.url, bytes],
            )
            .map_err(|_| DB_ERROR)?;
        Ok(())
    }

    /// 私有目录拒绝访问时移除该条缓存，其余来源及用户已添加的独立副本不受影响。
    pub fn forget_cache(&self, id: &str) -> Result<(), String> {
        crate::database::check_schema(&self.db)?;
        self.db
            .execute("DELETE FROM catalogs WHERE id=?1", [id])
            .map_err(|_| DB_ERROR)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 预览版可能手动添加了正式地址。升级不得因此锁住来源库或拿预览缓存访问正式站点。
    #[test]
    fn official_endpoint_change_keeps_custom_sources_but_not_preview_cache() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let official = Source::builtin();
        let mut preview = official.clone();
        preview.url = "https://preview.example/prompts/catalog.json".into();
        let id = uuid::Uuid::new_v4().to_string();
        let prior = json!({
            "enabled": false, "autoRefresh": false, "current": id,
            "sources": [preview, {
                "id": id, "name": "个人收藏", "url": official.url, "auth": "none"
            }]
        });
        store
            .db
            .execute("INSERT INTO settings VALUES(1,?1)", [prior.to_string()])
            .unwrap();
        let bytes = serde_json::to_vec(&Cache {
            catalog: json!({"revision": "old"}),
            checked_at: 1,
            etag: Some("old".into()),
        })
        .unwrap();
        store.save_cache(&preview, &bytes).unwrap();
        assert!(store.cached(&preview, None).unwrap().is_some());
        store.settings = Store::read_settings(&store.db).unwrap();
        assert!(store.settings.sources[0] == official);
        assert!(store.cached(&official, None).unwrap().is_none());
        assert!(!store.settings.enabled && !store.settings.auto_refresh);
        assert_eq!(store.settings.current, id);
        let mut edit = store.settings.find(&id).unwrap().clone();
        edit.name = "保留旧来源".into();
        let (next, _) = store.settings.prepare(edit.clone()).unwrap();
        assert_eq!(next.current, id);
        edit.id.clear();
        edit.name = "重复新增".into();
        assert!(next.prepare(edit).is_err());
    }

    /// 历史库可能含新版不允许请求的旧地址。应能保留、修正或移除，不能跳转受限网页或绕过新建校验。
    #[test]
    fn legacy_https_can_be_repaired_without_authorizing_unsafe_addresses() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let legacy = json!({
            "id": uuid::Uuid::new_v4().to_string(), "name": "原目录",
            "url": "https://team.example/docs%/catalog.json", "auth": "none"
        });
        let links = json!({
            "id": uuid::Uuid::new_v4().to_string(), "name": "原网页",
            "url": "https://team.example/catalog.json", "auth": "none",
            "home": "https://team.example/glpat-docs/",
            "feedback": "https://team.example/issues?ref=main&"
        });
        let data = json!({
            "enabled": true, "autoRefresh": true, "current": legacy["id"],
            "sources": [legacy, links]
        });
        store
            .db
            .execute("INSERT INTO settings VALUES(1,?1)", [data.to_string()])
            .unwrap();
        store.settings = Store::read_settings(&store.db).unwrap();
        store.verify_settings().unwrap();
        let old = store.settings.sources[1].clone();
        let pages = store.settings.sources[2].clone();
        assert!(old.confirmed_address().is_err());
        assert!(pages.confirmed_address().is_ok());
        assert!(pages.target("home", None, None).is_err());
        assert!(pages.target("feedback", None, None).is_err());
        assert!(store.settings.prepare(old.clone()).is_err());
        assert!(store.settings.prepare(pages.clone()).is_err());
        let mut changed = store.settings.clone();
        changed.sources[2].name = "只改名称".into();
        assert!(store.replace(changed, None, None, None).is_err());
        let new_source = serde_json::from_value(json!({
            "name": "新来源", "url": "https://team.example/new.json", "auth": "none"
        }))
        .unwrap();
        let (added, _) = store.settings.prepare(new_source).unwrap();
        store.replace(added, None, None, None).unwrap();
        store.verify_settings().unwrap();
        assert!(store.settings.find(&old.id).unwrap() == &old);
        assert!(store.settings.find(&pages.id).unwrap() == &pages);
        let mut repaired = old.clone();
        repaired.url = "https://team.example/docs%25/catalog.json".into();
        let (corrected, _) = store.settings.prepare(repaired).unwrap();
        assert_ne!(corrected.current, old.id);
        store.replace(corrected, Some(&old), None, None).unwrap();
        store.verify_settings().unwrap();
        let removed = store.settings.without(&pages.id).unwrap();
        store.replace(removed, Some(&pages), None, None).unwrap();
        store.verify_settings().unwrap();
    }

    #[test]
    fn legacy_reader_still_rejects_forbidden_credentials_and_schemes() {
        for address in [
            "https://user@host.example/file",
            "https://host.example/file?token=redacted",
            "https://host.example/file#internal",
            "file:///catalog.json",
            "http://203.0.113.56/file",
        ] {
            let mut data = Settings::default();
            let source = serde_json::from_value(json!({
                "id": uuid::Uuid::new_v4().to_string(), "name":"违规地址",
                "url":address, "auth":"none"
            }))
            .unwrap();
            data.sources.push(source);
            assert!(data.validate(None).is_err());
        }
    }

    /// 旧版 HTTPS 不带确认字段，不应因打开设置就发生迁移。
    /// 损坏的 HTTP 确认信息只要求用户重新确认，不能触发请求或使整份配置无法编辑。
    #[test]
    fn old_settings_and_damaged_http_confirmations_remain_editable_offline() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let https = json!({
            "id": uuid::Uuid::new_v4().to_string(), "name": "已有来源",
            "url": "https://host.example/catalog.json", "auth": "none"
        });
        let http = json!({
            "id": uuid::Uuid::new_v4().to_string(), "name": "内网团队",
            "url": "http://team.invalid:8821/catalog.json", "auth": "none",
            "httpConfirmedUrl": true
        });
        let data =
            json!({"enabled":true,"autoRefresh":true,"current":http["id"],"sources":[https,http]});
        store
            .db
            .execute("INSERT INTO settings VALUES(1,?1)", [data.to_string()])
            .unwrap();
        let settings = Store::read_settings(&store.db).unwrap();
        assert!(settings
            .active(&settings.current)
            .unwrap()
            .confirmed_address()
            .is_err());
        let serialized = serde_json::to_value(&settings).unwrap();
        assert!(serialized["sources"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s.get("httpConfirmedUrl").is_none()));
        assert!(settings.sources[1].confirmed_address().is_ok());
    }

    /// 在删除旧缓存之后、写入已验收响应时模拟磁盘错误，验证整个配置事务回滚。
    #[test]
    fn failed_tested_cache_write_keeps_previous_settings_and_catalog() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let original = serde_json::from_value(
            json!({"name":"原团队","url":"https://team.example/a","auth":"none"}),
        )
        .unwrap();
        let (initial, _) = store.settings.prepare(original).unwrap();
        let old = initial.find(&initial.current).unwrap().clone();
        let bytes = serde_json::to_vec(&Cache {
            catalog: json!({"revision":"before"}),
            checked_at: 1,
            etag: None,
        })
        .unwrap();
        store.replace(initial, None, None, Some(&bytes)).unwrap();
        let mut edit = old.clone();
        edit.url = "https://team.example/b".into();
        let (next, _) = store.settings.prepare(edit).unwrap();
        store
            .db
            .execute_batch(
                "CREATE TRIGGER reject_cache BEFORE INSERT ON catalogs
             BEGIN SELECT RAISE(ABORT,'fixture'); END;",
            )
            .unwrap();
        assert!(store.replace(next, Some(&old), None, Some(&bytes)).is_err());
        store.verify_settings().unwrap();
        assert_eq!(store.settings.current, old.id);
        assert_eq!(
            store.cached(&old, None).unwrap().unwrap().catalog["revision"],
            "before"
        );
    }
}
