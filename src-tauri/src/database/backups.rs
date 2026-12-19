//! 本机备份仅识别应用自己的稳定文件名。目录内先构建双库和会话，再把校验清单与它们一起原子发布。
//! 用户导出的个人 JSON 不参与清理。锁顺序为文件、库、在线会话、禅道，只覆盖本地读写。
//! @author ahui
mod archive;
use super::{reset, Library, ResetKind};
use crate::services::{online::Online, references, zentao};
pub(super) use archive::publish;
use archive::{check_members, inspect, read_safety, small_file, verify_files, write_new};
use ring::digest::SHA256;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

pub(super) const BACKUP: &str = "无法创建或校验本机备份，请检查磁盘空间和本地目录权限";
const FILE_BUSY: &str = "备份文件正在被占用，请关闭占用文件的程序后重试";
const DISK_FULL: &str = "磁盘空间不足，请先释放空间";
const DENIED: &str = "无法写入备份目录，请检查目录权限";

/// 仅把确实可恢复的占用、临时 I/O 失败交给调度器退避。原生系统错误可能带有路径，不跨 IPC。
#[derive(Serialize, Debug)]
pub(crate) struct CreateFailure {
    message: String,
    retryable: bool,
}
impl From<String> for CreateFailure {
    fn from(message: String) -> Self {
        let retryable = matches!(message.as_str(), FILE_BUSY | super::BUSY | BACKUP);
        Self { message, retryable }
    }
}

/// Windows 共享冲突也可能映射成 PermissionDenied，要先查看原生码。
fn file_error(err: std::io::Error) -> &'static str {
    use std::io::ErrorKind;
    #[cfg(windows)]
    match err.raw_os_error() {
        Some(32 | 33) => return FILE_BUSY,
        Some(39 | 112) => return DISK_FULL,
        _ => {}
    }
    match err.kind() {
        ErrorKind::PermissionDenied => DENIED,
        ErrorKind::StorageFull => DISK_FULL,
        ErrorKind::WouldBlock | ErrorKind::Interrupted | ErrorKind::TimedOut => FILE_BUSY,
        _ => BACKUP,
    }
}

const INVALID: &str = "备份已变化、损坏或版本不兼容，请刷新列表并检查原文件";
const PATH: &str = "存储位置已失效、无权限或不是安全的本机目录";
const LABEL: &str = "名称须为 1 至 80 个字符，不能包含非法字符、末尾句点或 Windows 保留名称";
const DELETE: &str = "删除备份失败，请关闭占用文件的程序并刷新列表";
const PARTS: [&str; 3] = ["library.db", "online-prompts.db", "session.json"];
const MANIFEST: &str = "snapshot.json";
static FILES: Mutex<()> = Mutex::new(());

/// 所有备份和安全副本先取得同一把文件锁。不得在锁内等待系统对话框或用户确认。
pub(crate) fn lock_files() -> Result<MutexGuard<'static, ()>, String> {
    FILES
        .lock()
        .map_err(|_| "备份状态异常，请重启后再试".into())
}

#[derive(Serialize)]
pub(crate) struct Locations {
    data: String,
    backups: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    id: String,
    name: String,
    kind: &'static str,
    created_at: u64,
    bytes: u64,
    /// 对列表仅表示目录与元数据可供进一步核对，不是内容完整性结论。
    valid: bool,
    protected: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    id: String,
    digest: String,
    fingerprint: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inspection {
    /// 仅返回实际会恢复的自动刷新偏好，个人副本不涉及在线库。来源及认证材料不进入摘要。
    auto_refresh: Option<bool>,
    legacy: bool,
    content: String,
    digest: String,
}

#[derive(Serialize, Debug)]
pub(crate) struct Created {
    id: Option<String>,
    warning: Option<String>,
}

/// 只在启用期间传入，时间戳均为 Unix 毫秒。enabled_at 区分首次启用和普通策略调整。
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Policy {
    enabled_at: u64,
    hours: u32,
    keep: usize,
    limit_mb: Option<u64>,
}

fn now() -> Result<u64, String> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "请检查系统时间")?
        .as_millis() as u64)
}

/// 同步核实路径中的每一级。Windows 还须拒绝联接点、云占位符和网络盘。
fn check_path(path: &Path, dir: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use references::Status;
        let status = references::native::status(path.to_str().ok_or(PATH)?);
        if (dir && status == Status::Folder)
            || (!dir && matches!(status, Status::File | Status::LocationOnly))
        {
            return Ok(());
        }
    }
    #[cfg(not(windows))]
    {
        if path.ancestors().all(|p| !p.is_symlink())
            && (dir && path.is_dir() || !dir && path.is_file())
        {
            return Ok(());
        }
    }
    Err(PATH.into())
}

/// 在检查与操作之间持有不共享删除的目录句柄，防止 Windows 上通过改名或替换父目录更改目标。
fn pin_folder(path: &Path) -> Result<File, String> {
    check_path(path, true)?;
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        };
        options
            .share_mode(3)
            .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0);
    }
    let handle = options.open(path).map_err(file_error)?;
    check_path(path, true)?;
    Ok(handle)
}

fn directory(data: &Path) -> Result<PathBuf, String> {
    check_path(data, true)?;
    let root = data.join("backups");
    if !root.try_exists().map_err(|_| PATH)? {
        fs::create_dir(&root).map_err(file_error)?;
    }
    check_path(&root, true)?;
    Ok(root)
}

/// 文件名是唯一允许来自前端的标识。严格按创建规则反解并重建，拒绝路径、设备名和任意导出文件。
fn identify(id: &str) -> Option<(&'static str, u64)> {
    if let Some(raw) = id
        .strip_prefix("安全备份-")
        .and_then(|x| x.strip_suffix(".agenttips-backup.json"))
    {
        let stamp = raw.parse::<u64>().ok()?;
        return (stamp.to_string() == raw && stamp >= 1_000_000_000_000_000_000)
            .then_some(("safety", stamp / 1_000_000));
    }
    let mut parts = id.splitn(3, '-');
    let kind = match parts.next()? {
        "reset" => "reset",
        "manual" => "manual",
        "auto" => "auto",
        "restore" => "restore",
        _ => return None,
    };
    let stamp = parts.next()?.parse::<u64>().ok()?;
    let uuid = Uuid::parse_str(parts.next()?).ok()?;
    (stamp > 0 && stamp <= 8_640_000_000_000_000 && format!("{kind}-{stamp}-{uuid}") == id)
        .then_some((kind, stamp))
}

fn label(name: &str) -> Result<&str, String> {
    let name = name.trim();
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let numbered = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    if name.is_empty()
        || name.encode_utf16().count() > 80
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
        || matches!(
            stem.as_str(),
            "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || numbered.is_some_and(|s| s.chars().count() == 1 && "0123456789¹²³".contains(s))
    {
        Err(LABEL.into())
    } else {
        Ok(name)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|v| format!("{v:02x}")).collect()
}

/// 仅管理对应业务标识的名称记录，避免把用户放入同名路径的资料当作可覆盖的昵称。
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DisplayName {
    id: String,
    name: String,
}

fn read_name(path: &Path, id: &str) -> Result<String, String> {
    let record: DisplayName = serde_json::from_slice(&small_file(path)?).map_err(|_| INVALID)?;
    if record.id != id {
        return Err(INVALID.into());
    }
    Ok(label(&record.name)?.to_owned())
}

/// 显示名独立于目录名，不移动 SQLite 文件，不影响旧版备份定位。
fn name_file(root: &Path, id: &str) -> PathBuf {
    root.join(format!(".{id}.name"))
}

/// 列表按次核对文件结构，不读历史数据库和会话正文，不能用它判断内容通过校验。
fn list(root: &Path) -> Result<Vec<Entry>, String> {
    entries(root, false, false)
}

/// 列表只查元数据，到期去重和清理必须完整校验。异常条目仍展示并受保护，不向调度器
/// 返回指纹，防止唯一副本夹有未知文件或名称损坏时，因业务数据没变而一直跳过备份。
fn checked_entry(
    root: &Path,
    id: String,
    kind: &'static str,
    created_at: u64,
    verify: bool,
) -> (Entry, Option<String>) {
    let path = root.join(&id);
    let alias = name_file(root, &id);
    let renamed = alias.try_exists().unwrap_or(true);
    let mut name = id.clone();
    let mut bytes = 0;
    let result = (|| -> Result<Option<String>, String> {
        if renamed {
            name = read_name(&alias, &id)?;
            bytes += alias.metadata().map_err(|_| INVALID)?.len();
        }
        if kind == "safety" {
            check_path(&path, false)?;
            bytes += path.metadata().map_err(|_| INVALID)?.len();
            if verify {
                read_safety(&path)?;
            }
            return Ok(None);
        }
        let _folder = pin_folder(&path)?;
        bytes += check_members(&path)?;
        if verify {
            return Ok(verify_files(&path, &id, kind)?.fingerprint);
        }
        if kind != "reset" || path.join(MANIFEST).try_exists().map_err(|_| INVALID)? {
            archive::read_manifest(&path, &id, kind)?;
        }
        Ok(None)
    })();
    let valid = result.is_ok();
    (
        Entry {
            id,
            name,
            kind,
            created_at,
            bytes,
            valid,
            protected: kind != "auto" || renamed || !valid,
        },
        result.ok().flatten(),
    )
}

/// 自动清理无需解析用户个人备份和重置资料，只核对本应用产生的自动快照。
fn entries(root: &Path, auto_only: bool, verify: bool) -> Result<Vec<Entry>, String> {
    let _pin = pin_folder(root)?;
    let mut entries = Vec::new();
    for item in fs::read_dir(root).map_err(|_| PATH)? {
        let id = item
            .map_err(|_| PATH)?
            .file_name()
            .to_string_lossy()
            .into_owned();
        let Some((kind, created_at)) = identify(&id) else {
            continue;
        };
        if auto_only && kind != "auto" {
            continue;
        }
        entries.push(checked_entry(root, id, kind, created_at, verify).0);
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e.created_at));
    Ok(entries)
}

fn rename(root: &Path, id: &str, name: &str) -> Result<(), String> {
    let name = label(name)?;
    let _pin = pin_folder(root)?;
    let entries = list(root)?;
    if !entries.iter().any(|e| e.id == id && e.valid) {
        return Err(INVALID.into());
    }
    if entries
        .iter()
        .any(|e| e.id != id && e.name.to_lowercase() == name.to_lowercase())
    {
        return Err("已有同名备份，请使用其他名称".into());
    }
    // 修改名称只深入核实用户选中的这一份，避免重复读取其他副本。
    inspect(root, id)?;
    let alias = name_file(root, id);
    let temp = root.join(format!(".{}.tmp", Uuid::new_v4()));
    let record = DisplayName {
        id: id.to_owned(),
        name: name.to_owned(),
    };
    let result = write_new(&temp, &serde_json::to_vec(&record).map_err(|_| LABEL)?)
        .and_then(|()| fs::rename(&temp, alias).map_err(|_| "无法保存名称，请检查目录权限".into()));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

/// Windows 下先取得所有成员的删除权限，禁止路径替换和并发写入。若任一文件
/// 被占用或只读，在没有删除其他成员之前返回。
#[cfg(windows)]
fn deletion_handles(files: &[PathBuf]) -> Result<Vec<File>, String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{
        DELETE as DELETE_ACCESS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    };

    let mut held = Vec::new();
    for path in files {
        let handle = File::options()
            .access_mode(DELETE_ACCESS.0 | FILE_READ_ATTRIBUTES.0)
            .share_mode(1)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
            .map_err(|_| DELETE)?;
        check_path(path, false)?;
        if handle
            .metadata()
            .map_err(|_| DELETE)?
            .permissions()
            .readonly()
        {
            return Err(DELETE.into());
        }
        held.push(handle);
    }
    Ok(held)
}

/// 只有实际删除才设置删除标记。重新检查只申请并立即释放同样的句柄，不改变文件属性。
#[cfg(windows)]
fn remove_members(files: &[PathBuf]) -> Result<(), String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
        },
    };
    let held = deletion_handles(files)?;
    let mark = |file: &File, delete: bool| {
        let info = FILE_DISPOSITION_INFO { DeleteFile: delete };
        // 句柄由 held 保持到本批次结束，输入结构和长度来自同一 SDK 类型。
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        }
    };
    for (index, file) in held.iter().enumerate() {
        if mark(file, true).is_err() {
            for previous in &held[..index] {
                let _ = mark(previous, false);
            }
            return Err(DELETE.into());
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn remove_members(files: &[PathBuf]) -> Result<(), String> {
    for path in files {
        check_path(path, false)?;
        fs::remove_file(path).map_err(|_| DELETE)?;
    }
    Ok(())
}

/// 身份与内容都必须仍然有效。只移除已知普通文件，不递归删除，不跟随用户放入的链接和其他资料。
fn remove(root: &Path, id: &str, automatic: bool) -> Result<(), String> {
    let _pin = pin_folder(root)?;
    let (kind, _) = identify(id).ok_or(INVALID)?;
    let path = root.join(id);
    let alias = name_file(root, id);
    let renamed = alias.try_exists().map_err(|_| DELETE)?;
    if renamed {
        read_name(&alias, id)?;
    }
    if automatic && (kind != "auto" || renamed) {
        return Err(INVALID.into());
    }
    let dir = (kind != "safety").then(|| pin_folder(&path)).transpose()?;
    inspect(root, id)?;
    let mut files = if kind == "safety" {
        vec![path.clone()]
    } else {
        check_members(&path)?;
        let mut files = PARTS.map(|name| path.join(name)).to_vec();
        if path.join(MANIFEST).try_exists().map_err(|_| DELETE)? {
            files.push(path.join(MANIFEST))
        }
        files
    };
    if renamed {
        files.push(alias)
    }
    remove_members(&files)?;
    drop(dir);
    if kind != "safety" {
        fs::remove_dir(path).map_err(|_| DELETE)?
    }
    Ok(())
}

/// 仅用于判断受阻的自动副本能否再次参与轮换。探测不授予删除权限，真正清理仍调用 remove
/// 重新核对内容、名称和目录。非 Windows 环境只检查只读属性，以实际删除结果为准。
fn available(root: &Path, entry: &Entry) -> bool {
    let dir = root.join(&entry.id);
    let Ok(_pin) = pin_folder(&dir) else {
        return false;
    };
    let files = PARTS
        .iter()
        .chain([&MANIFEST])
        .map(|name| dir.join(name))
        .collect::<Vec<_>>();
    #[cfg(windows)]
    {
        deletion_handles(&files).is_ok()
    }
    #[cfg(not(windows))]
    {
        files
            .iter()
            .all(|p| p.metadata().is_ok_and(|m| !m.permissions().readonly()))
    }
}

/// 容量仅针对可轮换的自动备份。无法取得归属或完整性证据的目录单独报告，不推断其大小。
fn usage(items: &[Entry]) -> (usize, u64) {
    items
        .iter()
        .filter(|e| !e.protected)
        .fold((0, 0), |(count, bytes), e| {
            (count + 1, bytes.saturating_add(e.bytes))
        })
}

impl Policy {
    /// 任一限制超出即需要清理，不允许未提供容量限制时用零代替。
    fn exceeded(self, (count, bytes): (usize, u64)) -> bool {
        count > self.keep
            || self
                .limit_mb
                .is_some_and(|mb| bytes > mb.saturating_mul(1024 * 1024))
    }
}

const BLOCKED: &str =
    "部分自动备份无法清理。请关闭占用程序，检查只读属性、目录权限和文件完整性，再重新检查。";
const EXCESS: &str =
    "自动备份仍超出保留限制。最新副本始终保留，请核对容量和系统时间，可调整限制或手动处理旧副本。";

/// 重新检查只读，不因修改设置或启动就批量删除。即使其他副本已腾出空间，
/// 原先只读、占用或损坏的副本仍需核实。这里不接收来自前端的文件名或路径。
fn cleanup_status(root: &Path, policy: Option<Policy>, at: u64) -> Result<Option<String>, String> {
    let items = entries(root, true, false)?;
    for item in &items {
        if !item.valid
            || (!item.protected && (!available(root, item) || inspect(root, &item.id).is_err()))
        {
            return Ok(Some(BLOCKED.into()));
        }
    }
    if items.iter().any(|e| !e.protected && e.created_at > at) {
        return Ok(Some(
            "已保留时间异常的自动备份。请核对系统时间及备份日期，再重新检查。".into(),
        ));
    }
    Ok(policy
        .filter(|p| p.exceeded(usage(&items)))
        .map(|_| EXCESS.into()))
}

/// 仅在新双库副本完整校验后从旧到新扫描一次。保留本次恢复点和时间回拨时
/// 无法确认先后的副本；删除失败继续占用数量和容量，也不能被后续成功掩盖。
fn prune(root: &Path, id: &str, policy: Policy, at: u64) -> Result<Option<String>, String> {
    inspect(root, id)?;
    let items = entries(root, true, true)?;
    let newest = items
        .iter()
        .find(|e| e.valid && e.id == id)
        .ok_or(INVALID)?
        .created_at;
    let mut failed = items.iter().any(|e| !e.valid);
    let mut remaining = usage(&items);
    for entry in items.iter().rev() {
        if !policy.exceeded(remaining) {
            break;
        }
        if entry.protected || entry.id == id || entry.created_at >= newest || entry.created_at > at
        {
            continue;
        }
        if remove(root, &entry.id, true).is_err() {
            failed = true;
            continue;
        }
        remaining.0 -= 1;
        remaining.1 = remaining.1.saturating_sub(entry.bytes);
    }
    let reason = if failed {
        BLOCKED
    } else if policy.exceeded(remaining) {
        EXCESS
    } else if items.iter().any(|e| !e.protected && e.created_at > at) {
        "已保留时间异常的自动备份。请核对系统时间。"
    } else {
        return Ok(None);
    };
    Ok(Some(format!("新自动备份已创建。{reason}")))
}

/// 关注提示词、历史、项目规则、持久草稿和在线来源配置。不把缓存正文、检查时间或
/// 草稿自动保存时间当作一次业务变化。用户自定义变量即便也叫 updatedAt 也不会被剔除。
fn fingerprint(data: &Value, tx: &Connection) -> Result<String, String> {
    let mut data = data.clone();
    if let Some(drafts) = data["workspaceDrafts"].as_array_mut() {
        for draft in drafts {
            if let Some(fields) = draft.as_object_mut() {
                fields.remove("updatedAt");
            }
        }
    }
    if let Some(work) = data
        .get_mut("savedWorkspace")
        .and_then(Value::as_object_mut)
    {
        work.remove("updatedAt");
    }
    let online: Option<String> = tx
        .query_row("SELECT content FROM online.settings WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()
        .map_err(super::storage_error)?;
    let bytes = serde_json::to_vec(&(data, online)).map_err(|_| INVALID)?;
    Ok(hex(ring::digest::digest(&SHA256, &bytes).as_ref()))
}

/// 正常轮询只读取文件名，只有超期才校验最近一次可用副本，不因将来的错误时间记录永久停摆。
fn due(root: &Path, policy: Policy, at: u64) -> Result<(bool, Option<String>), String> {
    if !matches!(policy.hours, 6 | 12 | 24 | 48 | 168)
        || !matches!(policy.keep, 3 | 5 | 10 | 15 | 20 | 30 | 50)
        || !matches!(
            policy.limit_mb,
            None | Some(1024 | 2048 | 5120 | 10240 | 20480)
        )
        || policy.enabled_at == 0
    {
        return Err("自动备份设置无效，请重新选择周期和保留限制".into());
    }
    let interval = u64::from(policy.hours) * 3600000;
    if at.saturating_sub(policy.enabled_at) < interval {
        return Ok((false, None));
    }
    let mut candidates = Vec::new();
    for item in fs::read_dir(root).map_err(|_| PATH)? {
        let id = item
            .map_err(|_| PATH)?
            .file_name()
            .to_string_lossy()
            .into_owned();
        if let Some(("auto", stamp)) = identify(&id) {
            if stamp <= at {
                candidates.push((stamp, id))
            }
        }
    }
    candidates.sort_unstable_by(|a, b| b.cmp(a));
    for (stamp, id) in candidates {
        if at - stamp < interval {
            return Ok((false, None));
        }
        if let (_, Some(fingerprint)) = checked_entry(root, id, "auto", stamp, true) {
            return Ok((true, Some(fingerprint)));
        }
    }
    Ok((true, None))
}

/// 手动操作总是创建新副本。定期任务只对已持久化的当前修订拍快照，禁用草稿保存时
/// 即使旧数据库残存活动草稿也再次剔除。只有完整发布后才能运行清理，失败只报告实际结果。
fn create(
    library: &Library,
    online: &Online,
    root: &Path,
    revision: u32,
    before: Option<String>,
    policy: Option<Policy>,
) -> Result<Created, String> {
    let _dir = pin_folder(root)?;
    let at = now()?;
    let skipped = Created {
        id: None,
        warning: None,
    };
    let last = if let Some(policy) = policy {
        let (needed, last) = due(root, policy, at)?;
        if !needed {
            return Ok(skipped);
        }
        last
    } else {
        None
    };
    let before = before.as_deref().map(reset::snapshot).transpose()?;
    let guard = library.0.lock().map_err(|_| BACKUP)?;
    let local = Path::new(guard.path().ok_or(BACKUP)?);
    let output = online.with_library_reset(ResetKind::Builtins, |remote, _| {
        let mut db = reset::prepare_pair(local, remote)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(super::storage_error)?;
        let mut data = reset::original_data(&tx, revision, before)?;
        if data["persistDrafts"] == false {
            data["workspaceDrafts"] = Value::Array(Vec::new());
            data.as_object_mut()
                .ok_or(INVALID)?
                .remove("savedWorkspace");
        }
        let fingerprint = policy.map(|_| fingerprint(&data, &tx)).transpose()?;
        if fingerprint.is_some() && fingerprint == last {
            return Ok(None);
        }
        if let Some(policy) = policy {
            // 已经超限且所有可轮换副本都无法移除时，避免每个周期继续累积。
            // 此处仅检查元数据和可用性，绝不在新副本发布前删除；不阻止用户手动备份。
            let items = entries(root, true, false)?;
            if policy.exceeded(usage(&items))
                && !items.iter().any(|e| {
                    !e.protected
                        && e.created_at < at
                        && available(root, e)
                        && inspect(root, &e.id).is_ok()
                })
            {
                return Err(
                    "自动备份超限且没有可轮换的副本。请检查文件占用、权限和系统时间。".to_string(),
                );
            }
        }
        let kind = if policy.is_some() { "auto" } else { "manual" };
        publish(
            local,
            remote,
            &data,
            &Value::Object(Default::default()),
            kind,
            fingerprint,
        )
        .map(Some)
    })?;
    drop(guard);
    let Some(path) = output else {
        return Ok(skipped);
    };
    let id = Path::new(&path)
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or(BACKUP)?
        .to_owned();
    let mut warning = None;
    if let Some(policy) = policy {
        warning = now()
            .and_then(|time| prune(root, &id, policy, time))
            .unwrap_or_else(|_| Some("新备份已生成，但未完成旧副本清理。请在列表中检查。".into()));
    }
    Ok(Created {
        id: Some(id),
        warning,
    })
}

/// 只使用后端重新读取的原始快照，拒绝预检后被替换的文件。先锁库再复核当前修订，
/// 保护副本创建、双库写入及禅道会话撤销全部复用重置事务。
fn restore(
    library: &Library,
    online: &Online,
    zen: &zentao::Connection,
    root: &Path,
    id: &str,
    digest: &str,
    mut request: reset::Request,
) -> Result<reset::Receipt, String> {
    let _pin = pin_folder(root)?;
    let (source, settings) = inspect(root, id)?;
    if source.digest != digest {
        return Err(INVALID.into());
    }
    let settings = settings.ok_or("此文件需要按个人备份恢复")?;
    request.content = source.content;
    let before = reset::snapshot(&request.before)?;
    let guard = library.0.lock().map_err(|_| BACKUP)?;
    let local = Path::new(guard.path().ok_or(BACKUP)?);
    online.with_backup_restore(settings, |remote, settings| {
        request.replace(local, remote, Some(settings), before, zen, true)
    })
}

/// 统一将本机文件操作切到阻塞线程。调用方仅传业务标识，实际根路径由 Tauri 决定。
async fn run<T: Send + 'static>(
    app: AppHandle,
    action: impl FnOnce(&AppHandle, &Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _files = lock_files()?;
        let data = app.path().app_local_data_dir().map_err(|_| PATH)?;
        let _pin = pin_folder(&data)?;
        action(&app, &directory(&data)?)
    })
    .await
    .map_err(|_| BACKUP)?
}

/// 获取当前用户的应用数据与本机副本路径，不创建库或触发恢复。
#[tauri::command]
pub(crate) async fn backup_locations(app: AppHandle) -> Result<Locations, String> {
    let data = app.path().app_local_data_dir().map_err(|_| PATH)?;
    check_path(&data, true)?;
    Ok(Locations {
        data: data.to_string_lossy().into_owned(),
        backups: data.join("backups").to_string_lossy().into_owned(),
    })
}

/// 打开受控目录或定位副本。直接复用系统文件定位逻辑，永远不执行备份内的任何文件。
#[tauri::command]
pub(crate) async fn backup_open(
    app: AppHandle,
    target: String,
    id: Option<String>,
) -> Result<(), String> {
    let path = if target == "data" {
        app.path().app_local_data_dir().map_err(|_| PATH)?
    } else {
        run(app, move |_, root| match (target.as_str(), id) {
            ("backups", None) => Ok(root.to_owned()),
            ("entry", Some(id)) if identify(&id).is_some() => Ok(root.join(id)),
            _ => Err(PATH.into()),
        })
        .await?
    };
    references::open_reference(path.to_str().ok_or(PATH)?.to_owned(), false).await
}

/// 只返回列表展示信息，不在查询缓存中保留业务正文。
#[tauri::command]
pub(crate) async fn backup_list(app: AppHandle) -> Result<Vec<Entry>, String> {
    run(app, |_, root| list(root)).await
}

/// 检查既有清理异常。与其他文件操作互斥，只返回固定建议，不提交任何删除。
#[tauri::command]
pub(crate) async fn backup_check_cleanup(
    app: AppHandle,
    policy: Option<Policy>,
) -> Result<Option<String>, String> {
    run(app, move |_, root| cleanup_status(root, policy, now()?)).await
}

/// 修改展示名，已命名的自动副本不再参与自动清理。
#[tauri::command]
pub(crate) async fn backup_rename(app: AppHandle, id: String, name: String) -> Result<(), String> {
    run(app, move |_, root| rename(root, &id, &name)).await
}

/// 仅在用户确认后执行；无法确认归属的旧文件留给用户自行核对。
#[tauri::command]
pub(crate) async fn backup_delete(app: AppHandle, id: String) -> Result<(), String> {
    run(app, move |_, root| remove(root, &id, false)).await
}

/// 恢复预检。前端还须按共用业务格式验证，确认后原样返回摘要。
#[tauri::command]
pub(crate) async fn backup_inspect(app: AppHandle, id: String) -> Result<Inspection, String> {
    run(app, move |_, root| inspect(root, &id).map(|(data, _)| data)).await
}

/// 未传策略时立即创建；自动模式可能因未到期或无有效变化而返回空 ID。
#[tauri::command]
pub(crate) async fn backup_create(
    app: AppHandle,
    revision: u32,
    before: Option<String>,
    policy: Option<Policy>,
) -> Result<Created, CreateFailure> {
    run(app, move |app, root| {
        create(
            &app.state::<Library>(),
            &app.state::<Online>(),
            root,
            revision,
            before,
            policy,
        )
    })
    .await
    .map_err(CreateFailure::from)
}

/// 恢复时使用当前工作台会话生成独立的安全副本。成功返回新修订和安全副本位置。
#[tauri::command]
pub(crate) async fn backup_restore(
    app: AppHandle,
    id: String,
    digest: String,
    revision: u32,
    before: String,
    session: Value,
) -> Result<reset::Receipt, String> {
    run(app, move |app, root| {
        restore(
            &app.state::<Library>(),
            &app.state::<Online>(),
            &app.state::<zentao::Connection>(),
            root,
            &id,
            &digest,
            reset::Request {
                revision,
                before,
                session,
                kind: ResetKind::Factory,
                content: String::new(),
            },
        )
    })
    .await
}

#[cfg(test)]
mod tests;
