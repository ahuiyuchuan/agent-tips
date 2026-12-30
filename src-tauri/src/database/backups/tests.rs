//! 本机备份回归。所有数据库、会话和用户路径均位于本次独占的临时目录；测试不打开系统凭据。
//! @author ahui
use super::*;
use serde_json::json;

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("agent-tips-备份 测试-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn db(&self) -> (Library, Online, PathBuf) {
        let local = Library::open(self.0.join("library.db")).unwrap();
        local.write(0, &data().to_string()).unwrap();
        let online = Online::new(self.0.join("online-prompts.db"));
        (local, online, directory(&self.0).unwrap())
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
        assert!(self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("agent-tips-备份 测试-"));
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn data() -> Value {
    json!({"version":1,"catalogVersion":2,"theme":"dark","remember":true,
        "integration":{"enabled":true,"remember":true,"server":"","cache":true,"rules":[]},
        "prompts":[{"name":"资料","id":"a","body":"示例正文","star":false,"category":"复核"}],
        "combos":[],"history":[],"workspaceDrafts":[],"shortcutIds":["a"],"previousPrompts":[]})
}

fn request(revision: u32) -> reset::Request {
    reset::Request {
        revision,
        before: data().to_string(),
        content: String::new(),
        kind: ResetKind::Factory,
        session: json!({"drafts":[]}),
    }
}

fn policy() -> Policy {
    Policy {
        enabled_at: now().unwrap() - 86400000,
        hours: 24,
        keep: 10,
        limit_mb: None,
    }
}

/// 调整隔离快照的生成时间，并同步它自己的清单。避免测试依赖睡眠或改变系统时钟。
fn move_date(root: &Path, id: &str, time: u64) -> String {
    let new_id = format!("auto-{time}-{}", Uuid::new_v4());
    let source = root.join(id);
    let path = source.join(MANIFEST);
    let mut manifest: Manifest = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    manifest.id = new_id.clone();
    fs::write(path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    fs::rename(source, root.join(&new_id)).unwrap();
    new_id
}

#[test]
fn immediate_publication_name_protection_and_deletion() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let make = || {
        create(&db, &online, &root, 1, None, None)
            .unwrap()
            .id
            .unwrap()
    };
    let first = make();
    let second = make();
    let rows = list(&root).unwrap();
    assert!(rows
        .iter()
        .all(|r| r.valid && r.protected && r.kind == "manual" && r.bytes > 0));
    assert_eq!(rows.len(), 2);
    for bad in [
        " ",
        "NUL",
        "../x",
        "C:test",
        "test.",
        "aux.txt",
        "LPT1",
        "COm².log",
        "foo\\bar",
        "x\ny",
    ] {
        assert!(rename(&root, &first, bad).is_err());
    }
    rename(&root, &first, "保留 A").unwrap();
    assert!(rename(&root, &second, "保留 a").is_err());
    assert!(remove(&root, &first, true).is_err());
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let occupied = File::options()
            .read(true)
            .share_mode(1)
            .open(root.join(&first).join(MANIFEST))
            .unwrap();
        assert!(remove(&root, &first, false).is_err());
        drop(occupied);
        assert!(inspect(&root, &first).is_ok());
    }
    remove(&root, &first, false).unwrap();
    assert_eq!(list(&root).unwrap().len(), 1);
    assert!(remove(&root, &first, false).is_err());
    assert!(root.join(second).is_dir());
}

#[test]
fn old_safety_files_reset_and_independent_json_are_not_interchangeable() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let mut req = request(1);
    req.kind = ResetKind::Builtins;
    req.content = req.before.clone();
    let receipt = req
        .apply(&db, &online, &zentao::Connection::default())
        .unwrap();
    let path = Path::new(&receipt.backup_path);
    let id = path.file_name().unwrap().to_str().unwrap();
    assert!(!inspect(&root, id).unwrap().0.legacy);
    fs::remove_file(path.join(MANIFEST)).unwrap();
    assert!(inspect(&root, id).unwrap().0.legacy);
    let file = "安全备份-1790000000000000000.agenttips-backup.json";
    let raw=json!({"format":"AgentTips","type":"backup","version":1,"created":"2026-01-01T00:00:00Z","prompts":[],"combos":[]}).to_string();
    fs::write(root.join(file), &raw).unwrap();
    fs::write(root.join("个人.agenttips-backup.json"), &raw).unwrap();
    let entries = list(&root).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|e| e.protected && e.valid));
    assert!(inspect(&root, file).unwrap().1.is_none());
    assert!(remove(&root, "个人.agenttips-backup.json", false).is_err());
    assert!(remove(&root, file, true).is_err());
    rename(&root, file, "旧副本").unwrap();
    remove(&root, file, false).unwrap();
    assert!(path.exists());
}

#[test]
fn restore_rechecks_digest_revision_and_rolls_back_both_stores() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let file = dir.0.join("online-prompts.db");
    online
        .with_library_reset(ResetKind::Builtins, |_, _| Ok(()))
        .unwrap();
    drop(online);
    let conn = Connection::open(&file).unwrap();
    let source = Uuid::new_v4().to_string();
    let url = "http://localhost:8000/catalog.json";
    let original = json!({"current":source,"enabled":true,"autoRefresh":true,"sources":[
        {"id":source,"name":"内网","auth":"none","url":url,"httpConfirmedUrl":url}
    ]});
    conn.execute("INSERT INTO settings VALUES (1,?1)", [original.to_string()])
        .unwrap();
    let online = Online::new(file.clone());
    let id = create(&db, &online, &root, 1, None, None)
        .unwrap()
        .id
        .unwrap();
    let digest = inspect(&root, &id).unwrap().0.digest;
    let mut current = data();
    current["theme"] = json!("light");
    db.write(1, &current.to_string()).unwrap();
    conn.execute("INSERT INTO catalogs VALUES('current','current',x'42')", [])
        .unwrap();
    conn.execute_batch(
        "CREATE TRIGGER block BEFORE DELETE ON catalogs BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    let restore_from = |digest: &str, rev| {
        restore(
            &db,
            &online,
            &zentao::Connection::default(),
            &root,
            &id,
            digest,
            request(rev),
        )
    };
    assert!(restore_from("stale", 2).is_err());
    assert!(restore_from(&digest, 1).is_err());
    assert!(restore_from(&digest, 2).is_err());
    assert_eq!(db.read().unwrap().revision, 2);
    let settings = || {
        serde_json::from_str::<Value>(
            &conn
                .query_row("SELECT content FROM settings", [], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
        )
        .unwrap()
    };
    assert_eq!(settings(), original);
    conn.execute_batch("DROP TRIGGER block").unwrap();
    let result = restore_from(&digest, 2).unwrap();
    assert_eq!(result.revision, 3);
    let prior = Path::new(&result.backup_path)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap();
    assert_eq!(identify(prior).unwrap().0, "restore");
    let expected: Value = serde_json::from_str(&inspect(&root, prior).unwrap().0.content).unwrap();
    assert_eq!(expected["theme"], "light");
    let after: Value = serde_json::from_str(&db.read().unwrap().content.unwrap()).unwrap();
    assert_eq!(after["theme"], "dark");
    assert_eq!(after["integration"]["remember"], false);
    assert_eq!(settings()["enabled"], false);
    assert!(settings()["sources"][1].get("httpConfirmedUrl").is_none());
    assert_eq!(
        conn.query_row("SELECT count(*) FROM catalogs", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
    assert!(db.write(2, &current.to_string()).is_err());
    assert!(online
        .with_library_reset(ResetKind::Builtins, |_, _| Ok(()))
        .is_ok());
}

#[test]
fn periodic_uses_both_databases_but_ignores_cache_and_transient_drafts() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let mut hidden = data();
    hidden["persistDrafts"] = json!(false);
    hidden["savedWorkspace"] = json!({"name":"unpersisted-fixture"});
    hidden["workspaceDrafts"] = json!([{"name":"unpersisted-fixture"}]);
    db.write(1, &hidden.to_string()).unwrap();
    let mut cfg = policy();
    cfg.enabled_at = now().unwrap();
    assert!(create(&db, &online, &root, 2, None, Some(cfg))
        .unwrap()
        .id
        .is_none());
    cfg = policy();
    let id = create(&db, &online, &root, 2, None, Some(cfg))
        .unwrap()
        .id
        .unwrap();
    assert!(!inspect(&root, &id)
        .unwrap()
        .0
        .content
        .contains("unpersisted-fixture"));
    assert!(!fs::read(root.join(&id).join("library.db"))
        .unwrap()
        .windows(19)
        .any(|v| v == b"unpersisted-fixture"));
    assert!(create(&db, &online, &root, 2, None, Some(cfg))
        .unwrap()
        .id
        .is_none());
    move_date(&root, &id, now().unwrap() - 2 * 86400000);
    let path = dir.0.join("online-prompts.db");
    let conn = Connection::open(&path).unwrap();
    conn.execute("INSERT INTO catalogs VALUES('a','a',x'42')", [])
        .unwrap();
    assert!(create(&db, &online, &root, 2, None, Some(cfg))
        .unwrap()
        .id
        .is_none());
    drop(online);
    let settings = json!({"current":"official","enabled":false,"autoRefresh":false,"sources":[]});
    conn.execute("INSERT INTO settings VALUES(1,?1)", [settings.to_string()])
        .unwrap();
    let online = Online::new(path);
    let next = create(&db, &online, &root, 2, None, Some(cfg))
        .unwrap()
        .id
        .unwrap();
    move_date(&root, &next, now().unwrap() + 86400000);
    assert!(create(&db, &online, &root, 2, None, Some(cfg))
        .unwrap()
        .id
        .is_some());
}

#[test]
fn unusable_periodic_backup_cannot_suppress_replacement_or_lose_unknown_files() {
    // 三个备份成员及原清单均未改变。名称文件损坏或混入其他资料后，列表和调度器应一致判定。
    for bad_name in [false, true] {
        let dir = Temp::new();
        let (db, online, root) = dir.db();
        let cfg = policy();
        let generate = || {
            create(&db, &online, &root, 1, None, Some(cfg))
                .unwrap()
                .id
                .unwrap()
        };
        let old = move_date(&root, &generate(), now().unwrap() - 2 * 86400000);
        let unknown = if bad_name {
            name_file(&root, &old)
        } else {
            root.join(&old).join("notes.txt")
        };
        fs::write(&unknown, b"preserve").unwrap();
        let entries = list(&root).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].valid && entries[0].protected);
        let new_id = generate();
        assert!(inspect(&root, &new_id).is_ok());
        // 即使容量不足，也只能保留新副本并提示，不能清理异常目录或额外文件。
        let tiny = Policy {
            limit_mb: Some(0),
            ..cfg
        };
        assert!(prune(&root, &new_id, tiny, now().unwrap())
            .unwrap()
            .is_some());
        assert_eq!(fs::read(&unknown).unwrap(), b"preserve");
        assert!(root.join(old).join(MANIFEST).is_file());
        assert!(root.join(new_id).is_dir());
    }
}

/// 自动副本只有真正写入别名后才退出轮换。关闭两库后重开，清理统计仍以磁盘记录为准。
#[test]
fn renamed_auto_remains_protected_across_reopen_and_second_rename() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let id = create(&db, &online, &root, 1, None, Some(policy()))
        .unwrap()
        .id
        .unwrap();
    let before = list(&root).unwrap();
    assert!(!before[0].protected);
    assert_eq!(usage(&before), (1, before[0].bytes));

    assert!(rename(&root, &id, "COM¹.txt").is_err());
    assert!(!name_file(&root, &id).exists());
    rename(&root, &id, "  发布前  ").unwrap();
    assert_eq!(read_name(&name_file(&root, &id), &id).unwrap(), "发布前");
    assert_eq!(usage(&list(&root).unwrap()), (0, 0));
    rename(&root, &id, "二次核对").unwrap();
    drop((db, online));

    let _db = Library::open(dir.0.join("library.db")).unwrap();
    let _online = Online::new(dir.0.join("online-prompts.db"));
    let reopened = directory(&dir.0).unwrap();
    let entries = list(&reopened).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, id);
    assert_eq!(entries[0].name, "二次核对");
    assert!(entries[0].protected && entries[0].valid);
    assert_eq!(usage(&entries), (0, 0));
    assert!(remove(&reopened, &id, true).is_err());
    assert!(inspect(&reopened, &id).is_ok());
}

#[test]
fn retention_preserves_renamed_manual_and_newest_even_over_budget() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let manual = create(&db, &online, &root, 1, None, None)
        .unwrap()
        .id
        .unwrap();
    let cfg = Policy {
        keep: 3,
        ..policy()
    };
    for n in 1..=6 {
        let mut item = data();
        item["prompts"][0]["body"] = json!(format!("测试{n}"));
        db.write(n, &item.to_string()).unwrap();
        let id = create(&db, &online, &root, n + 1, None, Some(cfg))
            .unwrap()
            .id
            .unwrap();
        if n < 6 {
            let old = move_date(&root, &id, now().unwrap() - (10 - u64::from(n)) * 86400000);
            if n == 1 {
                rename(&root, &old, "用户保留").unwrap();
            }
        } else {
            let entries = list(&root).unwrap();
            assert_eq!(entries.len(), 5);
            let tiny = Policy {
                limit_mb: Some(0),
                ..cfg
            };
            assert!(prune(&root, &id, tiny, now().unwrap()).unwrap().is_some());
            assert!(root.join(id).is_dir());
        }
    }
    let entries = list(&root).unwrap();
    assert_eq!(entries.len(), 3);
    assert!(entries.iter().any(|e| e.name == "用户保留" && e.protected));
    assert!(root.join(manual).is_dir());
}

#[test]
fn incomplete_mixed_changed_and_foreign_paths_never_restore_or_delete() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let id = create(&db, &online, &root, 1, None, None)
        .unwrap()
        .id
        .unwrap();
    let tmp = root.join(".interrupted.tmp");
    fs::create_dir(&tmp).unwrap();
    let extra = root.join(&id).join("notes.txt");
    fs::write(&extra, b"user").unwrap();
    assert!(remove(&root, &id, false).is_err());
    assert!(extra.exists());
    fs::remove_file(extra).unwrap();
    let backup_path = root.join(&id).join(PARTS[1]);
    fs::write(&backup_path, b"interrupted").unwrap();
    for bad in [
        "../library.db",
        "C:foo",
        "auto-12-../test",
        "root",
        "reset-1-xxxx",
        "auto-100-C:\\invalid",
        ".interrupted.tmp",
        &id,
    ] {
        assert!(inspect(&root, bad).is_err());
        assert!(remove(&root, bad, false).is_err());
    }
    let entries = list(&root).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(!entries[0].valid);
    assert!(tmp.exists());
    assert!(backup_path.exists());
    assert_eq!(db.read().unwrap().revision, 1);
}

#[test]
fn incompatible_or_corrupt_storage_is_left_untouched() {
    let dir = Temp::new();
    let (db, online, _) = dir.db();
    let file = dir.0.join("library.db");
    let remote = dir.0.join("online-prompts.db");
    let conn = Connection::open(&file).unwrap();
    conn.execute_batch("PRAGMA user_version=9").unwrap();
    assert!(db.write(1, &data().to_string()).is_err());
    assert!(Library::open(&file).is_err());
    conn.execute_batch("PRAGMA user_version=0; UPDATE library SET content='{\"version\":2}'")
        .unwrap();
    assert!(Library::open(&file).is_err());
    conn.execute_batch("UPDATE library SET content='bad json'")
        .unwrap();
    assert!(Library::open(&file).is_err());
    conn.execute_batch("DELETE FROM library").unwrap();
    assert!(Library::open(&file).is_err());
    assert_eq!(
        conn.query_row("SELECT count(*) FROM library", [], |r| r.get::<_, usize>(0))
            .unwrap(),
        0
    );
    fs::write(&remote, b"bad").unwrap();
    assert!(online
        .with_library_reset(ResetKind::Builtins, |_, _| Ok(()))
        .is_err());
    assert_eq!(fs::read(remote).unwrap(), b"bad");
}

/// 进程内所有文件操作先取得同一把锁；两个到期任务同时到达也只能发布一份副本。
#[test]
fn parallel_periodic_checks_and_stale_tasks_do_not_duplicate() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let policy = policy();
    let run = || {
        let _files = lock_files().unwrap();
        create(&db, &online, &root, 1, None, Some(policy))
            .unwrap()
            .id
    };
    let created = std::thread::scope(|scope| {
        let first = scope.spawn(run);
        [run(), first.join().unwrap()]
    });
    assert_eq!(created.iter().flatten().count(), 1);
    assert_eq!(list(&root).unwrap().len(), 1);
    db.write(1, &data().to_string()).unwrap();
    assert!(create(&db, &online, &root, 1, None, None).is_err());
    assert_eq!(list(&root).unwrap().len(), 1);
}

/// 用测试库的最大页数模拟空间耗尽，保持原文件和用户系统容量不变。
#[test]
fn disk_full_and_invalid_schema_preserve_the_original_revision() {
    let dir = Temp::new();
    let (db, _, _) = dir.db();
    let original = db.read().unwrap();
    db.0.lock()
        .unwrap()
        .execute_batch("PRAGMA max_page_count=2")
        .unwrap();
    let mut large = data();
    large["prompts"][0]["body"] = Value::String("x".repeat(65536));
    assert!(db.write(1, &large.to_string()).is_err());
    assert_eq!(db.read().unwrap(), original);
    assert!(db.write(1, r#"{"version":2}"#).is_err());
    assert!(db.write(1, r#"{"version":1,"catalogVersion":9}"#).is_err());
    assert_eq!(db.read().unwrap(), original);
}

/// 早期缺少可选字段的合法库仍由前端补全，归档和预检不能为了补默认值改写活动库。
#[test]
fn legacy_without_optional_fields_remains_recoverable() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let mut old = data();
    let fields = old.as_object_mut().unwrap();
    for field in [
        "shortcutIds",
        "workspaceDrafts",
        "integration",
        "catalogVersion",
    ] {
        fields.remove(field);
    }
    db.write(1, &old.to_string()).unwrap();
    let id = create(&db, &online, &root, 2, None, None)
        .unwrap()
        .id
        .unwrap();
    let preview = inspect(&root, &id).unwrap().0;
    assert_eq!(db.read().unwrap().content, Some(old.to_string()));
    let staged: Value = serde_json::from_str(&preview.content).unwrap();
    assert!(staged.get("integration").is_none());
    assert_eq!(staged["prompts"], old["prompts"]);
}

/// 兼容旧库启动时才过滤的追问引用；原件不变，损坏的组合和非字符串仍会被拒绝。
#[test]
fn historical_shortcuts_are_filtered_only_for_previews_and_restore() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let mut old = data();
    old["shortcutIds"] = json!(["deleted", "a", "a"]);
    let raw = old.to_string();
    assert!(reset::snapshot(&raw).is_err());
    db.write(1, &raw).unwrap();
    let id = create(&db, &online, &root, 2, None, None)
        .unwrap()
        .id
        .unwrap();
    let preview = inspect(&root, &id).unwrap().0;
    let staged: Value = serde_json::from_str(&preview.content).unwrap();
    assert_eq!(staged["shortcutIds"], json!(["a"]));
    assert_eq!(db.read().unwrap().content, Some(raw));
    old["combos"] = json!([{"id":"original","ids":["deleted"]}]);
    assert!(reset::archived_snapshot(&old.to_string()).is_err());
    old["combos"] = json!([]);
    old["shortcutIds"] = json!([1]);
    assert!(reset::archived_snapshot(&old.to_string()).is_err());
}

/// 目录结构相同、长度不变的损坏只在按需校验时可见。列表不能为删除或恢复提供授权。
#[test]
fn listing_does_not_certify_same_size_content_or_cache_stale_names() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let id = create(&db, &online, &root, 1, None, None)
        .unwrap()
        .id
        .unwrap();
    let before = inspect(&root, &id).unwrap().0;
    assert_eq!(before.auto_refresh, Some(true));
    rename(&root, &id, "交付前").unwrap();
    assert_eq!(list(&root).unwrap()[0].name, "交付前");
    let file = root.join(&id).join(PARTS[2]);
    fs::write(&file, b"[]").unwrap();
    assert!(list(&root).unwrap()[0].valid);
    assert!(inspect(&root, &id).is_err());
    assert!(rename(&root, &id, "改名").is_err());
    assert!(remove(&root, &id, false).is_err());
    assert!(file.exists());
    fs::remove_file(&file).unwrap();
    assert!(!list(&root).unwrap()[0].valid);
}

#[test]
fn classify_backup_failures_without_exposing_paths() {
    use std::io::{Error, ErrorKind};
    for (kind, retryable) in [
        (ErrorKind::WouldBlock, true),
        (ErrorKind::StorageFull, false),
        (ErrorKind::PermissionDenied, false),
    ] {
        let message = file_error(Error::new(kind, "private/file"));
        assert!(!message.contains("private"));
        assert_eq!(CreateFailure::from(message.to_owned()).retryable, retryable);
    }
    for message in [INVALID, PATH, DISK_FULL, DENIED] {
        assert!(!CreateFailure::from(message.to_string()).retryable);
    }
    assert!(CreateFailure::from(crate::database::BUSY.to_string()).retryable);
    #[cfg(windows)]
    assert_eq!(file_error(Error::from_raw_os_error(32)), FILE_BUSY);
}

/// 通过第二个 SQLite 连接持有写锁。失败不能留下半份副本，释放占用后可重试。
#[test]
fn busy_database_allows_retry_and_preserves_original_revision() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let blocker = Connection::open(dir.0.join("library.db")).unwrap();
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    let failure = create(&db, &online, &root, 1, None, Some(policy()))
        .err()
        .unwrap();
    assert_eq!(failure, crate::database::BUSY);
    assert!(CreateFailure::from(failure).retryable);
    blocker.execute_batch("ROLLBACK").unwrap();
    assert!(list(&root).unwrap().is_empty());
    assert!(create(&db, &online, &root, 1, None, Some(policy()))
        .unwrap()
        .id
        .is_some());
    assert_eq!(db.read().unwrap().revision, 1);
}

#[cfg(windows)]
#[test]
fn windows_locked_member_cannot_be_certified_or_deleted() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let id = create(&db, &online, &root, 1, None, None)
        .unwrap()
        .id
        .unwrap();
    let file = root.join(&id).join(PARTS[0]);
    let hold = File::options()
        .read(true)
        .share_mode(0)
        .open(&file)
        .unwrap();
    let error = inspect(&root, &id).err().unwrap();
    assert_eq!(error, FILE_BUSY);
    assert!(remove(&root, &id, false).is_err());
    drop(hold);
    assert!(inspect(&root, &id).is_ok());
}

/// 同一隔离库连续产生有变化的恢复点，时间分离到不同周期，不修改 Windows 时钟。
fn period(db: &Library, online: &Online, root: &Path, n: u32, cfg: Policy) -> Created {
    let mut value = data();
    value["prompts"][0]["body"] = json!(format!("本机样例 {n}"));
    db.write(n, &value.to_string()).unwrap();
    let mut result = create(db, online, root, n + 1, None, Some(cfg)).unwrap();
    let id = result.id.take().unwrap();
    result.id = Some(move_date(
        root,
        &id,
        now().unwrap() - (100 - u64::from(n)) * 86400000,
    ));
    result
}

#[cfg(windows)]
#[test]
fn rolling_skips_readable_locked_oldest_and_bounds_multiple_cycles() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let cfg = Policy {
        keep: 3,
        ..policy()
    };
    let first = period(&db, &online, &root, 1, cfg).id.unwrap();
    let hold = File::options()
        .read(true)
        .share_mode(3)
        .open(root.join(&first).join(PARTS[0]))
        .unwrap();
    assert!(inspect(&root, &first).is_ok());
    let second = period(&db, &online, &root, 2, cfg).id.unwrap();
    let third = period(&db, &online, &root, 3, cfg).id.unwrap();
    let fourth = period(&db, &online, &root, 4, cfg);
    assert!(fourth.warning.unwrap().contains("已创建"));
    assert!(!root.join(&second).exists());
    assert!(root.join(&third).exists());
    for n in 5..=10 {
        let latest = period(&db, &online, &root, n, cfg);
        assert!(latest.warning.is_some());
        assert_eq!(list(&root).unwrap().len(), 3);
        assert!(inspect(&root, &latest.id.unwrap()).is_ok());
    }
    assert!(create(&db, &online, &root, 11, None, Some(cfg))
        .unwrap()
        .id
        .is_none());
    assert!(create(&db, &online, &root, 11, None, None)
        .unwrap()
        .id
        .is_some());
    assert!(cleanup_status(&root, Some(cfg), now().unwrap())
        .unwrap()
        .is_some());
    drop(hold);
    assert!(cleanup_status(&root, Some(cfg), now().unwrap())
        .unwrap()
        .is_none());
    assert!(root.join(&first).is_dir());
    assert!(period(&db, &online, &root, 11, cfg).warning.is_none());
    assert!(!root.join(first).exists());
    assert_eq!(list(&root).unwrap().len(), 4);
}

#[cfg(windows)]
#[test]
fn all_read_only_and_mixed_failures_count_real_bytes_without_unbounded_growth() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let cfg = Policy {
        keep: 3,
        ..policy()
    };
    let mut locked = Vec::new();
    for n in 1..=4 {
        let latest = period(&db, &online, &root, n, cfg);
        assert_eq!(latest.warning.is_some(), n == 4);
        let path = root.join(latest.id.unwrap()).join(PARTS[2]);
        let original = path.metadata().unwrap().permissions();
        let mut read_only = original.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&path, read_only).unwrap();
        locked.push((path, original));
    }
    let before = usage(&list(&root).unwrap());
    assert_eq!(before.0, 4);
    let mut changed = data();
    changed["theme"] = json!("light");
    db.write(5, &changed.to_string()).unwrap();
    let blocked = create(&db, &online, &root, 6, None, Some(cfg));
    // 先恢复测试属性，即使后续断言失败也能安全回收临时目录。
    for (path, original) in &locked[2..] {
        fs::set_permissions(path, original.clone()).unwrap();
    }
    let after = usage(&list(&root).unwrap());
    let next = create(&db, &online, &root, 6, None, Some(cfg)).unwrap();
    for (path, original) in &locked[..2] {
        fs::set_permissions(path, original.clone()).unwrap();
    }
    assert!(blocked.unwrap_err().contains("超限"));
    assert_eq!(before, after);
    assert!(next.warning.is_some());
    assert!(locked[..2].iter().all(|(p, _)| p.exists()));
    assert!(locked[2..].iter().all(|(p, _)| !p.exists()));
    let latest = next.id.unwrap();
    let expected = locked[..2]
        .iter()
        .map(|(p, _)| check_members(p.parent().unwrap()).unwrap())
        .sum::<u64>()
        + check_members(&root.join(&latest)).unwrap();
    assert_eq!(usage(&list(&root).unwrap()), (3, expected));
    assert!(inspect(&root, &latest).is_ok());
}

#[test]
fn limits_and_rollback_protect_new_future_and_unknown_members() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let ids = (1..=6)
        .map(|n| period(&db, &online, &root, n, policy()).id.unwrap())
        .collect::<Vec<_>>();
    let at = now().unwrap();
    let future = move_date(&root, &ids[0], at + 86400000);
    fs::remove_file(root.join(&ids[1]).join(PARTS[2])).unwrap();
    fs::write(root.join(&ids[2]).join(PARTS[2]), b"[]").unwrap();
    let cfg = Policy {
        keep: 3,
        limit_mb: Some(0),
        ..policy()
    };
    assert!(prune(&root, &ids[5], cfg, at).unwrap().is_some());
    assert!(!root.join(&ids[3]).exists() && !root.join(&ids[4]).exists());
    for id in [&future, &ids[1], &ids[2], &ids[5]] {
        assert!(root.join(id).is_dir());
    }
    assert!(cleanup_status(&root, Some(cfg), at).unwrap().is_some());
    assert!(inspect(&root, &ids[5]).is_ok());
    assert_eq!(list(&root).unwrap().len(), 4);
}

#[test]
fn damaged_new_snapshot_never_authorizes_cleanup() {
    let dir = Temp::new();
    let (db, online, root) = dir.db();
    let latest = (1..=4)
        .map(|n| period(&db, &online, &root, n, policy()).id.unwrap())
        .collect::<Vec<_>>();
    fs::write(root.join(&latest[3]).join(PARTS[2]), b"[]").unwrap();
    assert!(prune(
        &root,
        &latest[3],
        Policy {
            keep: 3,
            ..policy()
        },
        now().unwrap()
    )
    .is_err());
    assert_eq!(list(&root).unwrap().len(), 4);
}
