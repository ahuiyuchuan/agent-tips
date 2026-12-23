//! 双库快照的打包、内容校验与只读预检。活动库的锁与事务由调用方管理。
//! @author ahui
use super::{
    check_path, directory, file_error, hex, identify, now, pin_folder, reset, Inspection, Manifest,
    BACKUP, INVALID, MANIFEST, PARTS,
};
use crate::services::{
    online::{Online, Settings},
    packages,
};
use ring::digest::{Context, SHA256};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

/// 长度前缀划定每个文件的边界。逐块读取大库，防止为了校验同时把两个数据库载入内存。
fn digest(files: &[PathBuf]) -> Result<String, String> {
    let mut hash = Context::new(&SHA256);
    let mut buffer = [0; 65536];
    for path in files {
        check_path(path, false)?;
        let mut file = File::open(path).map_err(file_error)?;
        hash.update(&file.metadata().map_err(file_error)?.len().to_le_bytes());
        loop {
            let n = file.read(&mut buffer).map_err(file_error)?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
        }
    }
    Ok(hex(hash.finish().as_ref()))
}

pub(super) fn small_file(path: &Path) -> Result<Vec<u8>, String> {
    check_path(path, false)?;
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(4097).read_to_end(&mut bytes))
        .map_err(|_| INVALID)?;
    if bytes.len() > 4096 {
        return Err(INVALID.into());
    }
    Ok(bytes)
}

pub(super) fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut out = File::create_new(path).map_err(file_error)?;
    out.write_all(bytes)
        .and_then(|_| out.sync_all())
        .map_err(file_error)?;
    drop(out);
    if fs::read(path).map_err(file_error)? != bytes {
        return Err(INVALID.into());
    }
    Ok(())
}

/// 所有来源都经同一快照流程。发布目录不存在之前不出现在列表中，中断遗留的临时目录不会被识别。
pub(in crate::database) fn publish(
    local: &Path,
    remote: &Path,
    before: &Value,
    session: &Value,
    kind: &str,
    fingerprint: Option<String>,
) -> Result<String, String> {
    let root = directory(local.parent().ok_or(BACKUP)?).map_err(|_| BACKUP)?;
    let _pin = pin_folder(&root)?;
    let id = format!("{kind}-{}-{}", now()?, Uuid::new_v4());
    let temp = root.join(format!(".{id}.tmp"));
    let dir = root.join(&id);
    fs::create_dir(&temp).map_err(file_error)?;
    let files = PARTS.map(|p| temp.join(p));
    let result = (|| {
        let _temp = pin_folder(&temp)?;
        write_backup(local, remote, &files, before, session)?;
        let manifest = Manifest {
            version: 1,
            id,
            digest: digest(&files)?,
            fingerprint,
        };
        write_new(
            &temp.join(MANIFEST),
            &serde_json::to_vec(&manifest).map_err(|_| BACKUP)?,
        )?;
        drop(_temp);
        fs::rename(&temp, &dir).map_err(|err| file_error(err).to_string())
    })();
    if result.is_err() && check_path(&temp, true).is_ok() {
        for file in files.into_iter().chain([temp.join(MANIFEST)]) {
            let _ = fs::remove_file(file);
        }
        let _ = fs::remove_dir(temp);
    }
    result.map(|()| dir.to_string_lossy().into_owned())
}

/// SQLite 在 VACUUM 目标被占用、磁盘已满或目录不可写时给出不同错误码。
/// 只用可判定的错误指导重试，完整性检查失败始终要求先检查原件。
fn snapshot_error(error: rusqlite::Error) -> String {
    use rusqlite::ErrorCode::*;
    match error.sqlite_error_code() {
        Some(SystemIoFailure) => BACKUP.into(),
        _ => crate::database::storage_error(error),
    }
}

/// 调用方已取得两库的 IMMEDIATE 事务，快照连接只读活动库，私有缓存保持原加密策略。
fn write_backup(
    local: &Path,
    remote: &Path,
    files: &[PathBuf; 3],
    before: &Value,
    session: &Value,
) -> Result<(), String> {
    let [library, online, prefs] = files;
    let source = reset::pair(local, remote)?;
    source
        .execute("VACUUM main INTO ?1", [library.to_str().ok_or(BACKUP)?])
        .map_err(snapshot_error)?;
    source
        .execute("VACUUM online INTO ?1", [online.to_str().ok_or(BACKUP)?])
        .map_err(snapshot_error)?;
    let db = reset::pair(library, online)?;
    // VACUUM 生成的副本仍可能有被本次草稿隐私处理替换的内容，覆盖时同时擦除释放的页。
    db.execute_batch("PRAGMA main.secure_delete=ON")
        .map_err(snapshot_error)?;
    let content = serde_json::to_string(before).map_err(|_| INVALID)?;
    if db
        .execute("UPDATE library SET content=?1 WHERE id=1", [&content])
        .map_err(snapshot_error)?
        != 1
    {
        return Err(INVALID.into());
    }
    let main: String = db
        .query_row("PRAGMA main.quick_check", [], |row| row.get(0))
        .map_err(snapshot_error)?;
    let online_status: String = db
        .query_row("PRAGMA online.quick_check", [], |row| row.get(0))
        .map_err(snapshot_error)?;
    if main != "ok" || online_status != "ok" {
        return Err(INVALID.into());
    }
    let saved: String = db
        .query_row("SELECT content FROM library WHERE id=1", [], |row| {
            row.get(0)
        })
        .map_err(snapshot_error)?;
    if saved != content {
        return Err(INVALID.into());
    }
    drop(db);
    let bytes = serde_json::to_vec(session).map_err(|_| BACKUP)?;
    write_new(prefs, &bytes)?;
    for path in [online, library] {
        File::options()
            .write(true)
            .open(path)
            .and_then(|file| file.sync_all())
            .map_err(file_error)?;
    }
    Ok(())
}

/// 旧版只在重置前创建三文件副本；它没有校验清单，因此必须重新执行只读数据库和会话结构验证。
/// 新创建的各类副本还必须匹配清单中的 ID 和三文件联合摘要，避免误混同名库文件。
pub(super) fn verify_files(dir: &Path, id: &str, kind: &str) -> Result<Manifest, String> {
    let files = PARTS.map(|s| dir.join(s));
    let sha = digest(&files)?;
    let manifest = dir.join(MANIFEST);
    if kind == "reset" && !manifest.try_exists().map_err(|_| INVALID)? {
        let session: Value = serde_json::from_reader(File::open(&files[2]).map_err(|_| INVALID)?)
            .map_err(|_| INVALID)?;
        if !session["drafts"].is_array()
            || !session["persistDrafts"].is_boolean()
            || reset::contains_credential(&session)
        {
            return Err(INVALID.into());
        }
        return Ok(Manifest {
            version: 0,
            id: id.to_owned(),
            digest: sha,
            fingerprint: None,
        });
    }
    let saved = read_manifest(dir, id, kind)?;
    if saved.digest != sha {
        return Err(INVALID.into());
    }
    Ok(saved)
}

/// 列表只核对小型清单的归属和格式。完整摘要必须在操作所选副本时重新计算。
pub(super) fn read_manifest(dir: &Path, id: &str, kind: &str) -> Result<Manifest, String> {
    let saved: Manifest =
        serde_json::from_slice(&small_file(&dir.join(MANIFEST))?).map_err(|_| INVALID)?;
    if saved.version != 1
        || saved.id != id
        || saved.digest.len() != 64
        || !saved.digest.bytes().all(|b| b.is_ascii_hexdigit())
        || (kind == "auto"
            && !saved
                .fingerprint
                .as_ref()
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())))
    {
        return Err(INVALID.into());
    }
    Ok(saved)
}

/// 只读打开快照，不创建丢失的文件，不加载备份里的表定义到活动数据库。
fn read_db(path: &Path) -> Result<Connection, String> {
    check_path(path, false)?;
    let db =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| INVALID)?;
    db.execute_batch("PRAGMA trusted_schema=OFF;")
        .map_err(|_| INVALID)?;
    crate::database::check_schema(&db)?;
    let valid: String = db
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(|_| INVALID)?;
    if valid != "ok" {
        return Err(INVALID.into());
    }
    Ok(db)
}

/// 识别历史安全副本时同时核实文件名、AgentTips 信封和版本，不能让同名资料成为删除目标。
pub(super) fn read_safety(path: &Path) -> Result<String, String> {
    let body = packages::read(path)?;
    let data: Value = serde_json::from_str(&body).map_err(|_| INVALID)?;
    if data["version"] != 1
        || !data["created"].is_string()
        || !data["prompts"].is_array()
        || !data["combos"].is_array()
    {
        return Err(INVALID.into());
    }
    Ok(body)
}

/// 从备份取得已校验数据。两次读取之间用户可能换了文件，提交时必须与界面预检的摘要完全相同。
pub(super) fn inspect(root: &Path, id: &str) -> Result<(Inspection, Option<Settings>), String> {
    let (kind, _) = identify(id).ok_or(INVALID)?;
    let path = root.join(id);
    if kind == "safety" {
        let content = read_safety(&path)?;
        let digest = hex(ring::digest::digest(&SHA256, content.as_bytes()).as_ref());
        return Ok((
            Inspection {
                content,
                digest,
                auto_refresh: None,
                legacy: false,
            },
            None,
        ));
    }
    let _dir = pin_folder(&path)?;
    // 快照应是完整独立文件。拒绝外部编辑器产生的日志，避免读到未写入校验清单的 WAL 内容。
    check_members(&path)?;
    let manifest = verify_files(&path, id, kind)?;
    let local = read_db(&path.join(PARTS[0]))?;
    let raw: String = local
        .query_row("SELECT content FROM library WHERE id=1", [], |r| r.get(0))
        .map_err(|_| INVALID)?;
    let mut data = reset::archived_snapshot(&raw)?;
    // 不因旧快照自动登录禅道。规则、站点地址和本地内容均保留，系统凭据不读取、不删除。
    if let Some(integration) = data.get_mut("integration") {
        integration["remember"] = Value::Bool(false);
        if let Some(fields) = integration.as_object_mut() {
            fields.remove("binding");
        }
    }
    let settings = Online::inspect_backup(&read_db(&path.join(PARTS[1]))?)?;
    let content = serde_json::to_string(&data).map_err(|_| INVALID)?;
    if digest(&PARTS.map(|s| path.join(s)))? != manifest.digest {
        return Err(INVALID.into());
    }
    Ok((
        Inspection {
            content,
            digest: manifest.digest,
            auto_refresh: Some(settings.auto_refresh),
            legacy: manifest.version == 0,
        },
        Some(settings),
    ))
}

/// 整个目录只允许已知的三个数据文件和可选校验清单。拒绝子目录、额外文件与重解析点。
pub(super) fn check_members(dir: &Path) -> Result<u64, String> {
    let mut total = 0u64;
    let mut required = 0;
    for f in fs::read_dir(dir).map_err(|_| INVALID)? {
        let entry = f.map_err(|_| INVALID)?;
        let name = entry.file_name();
        let name = name.to_str().ok_or(INVALID)?;
        if name != MANIFEST && !PARTS.contains(&name) {
            return Err(INVALID.into());
        }
        check_path(&entry.path(), false)?;
        let len = entry.metadata().map_err(|_| INVALID)?.len();
        // 只在元数据足以确定缺失或截断时标记异常，等长内容的真伪由完整校验决定。
        if name != MANIFEST {
            required += 1;
            if len < if name == PARTS[2] { 2 } else { 512 } {
                return Err(INVALID.into());
            }
        }
        total = total.checked_add(len).ok_or(INVALID)?;
    }
    if required != PARTS.len() {
        return Err(INVALID.into());
    }
    Ok(total)
}
