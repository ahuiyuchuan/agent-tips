//! 分享包和个人备份只使用本地 UTF-8 文件。保存路径由系统选择器产生，
//! 安全备份锁定在应用数据目录。文件读写和回读检查均在阻塞线程执行。
//! @author ahui
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
const LIMIT: usize = 8 * 1024 * 1024;
const INVALID: &str = "请选择有效的 .agenttips.json 或 .agenttips-backup.json 本地文件";
const WRITE: &str = "写入或校验失败，请检查文件占用、权限和磁盘空间";
fn suffix(path: &Path) -> Option<&'static str> {
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    if name.ends_with(".agenttips-backup.json") {
        Some("backup")
    } else if name.ends_with(".agenttips.json") {
        Some("share")
    } else {
        None
    }
}
/// 同一文件句柄限量读取，避免检查元数据后文件增长导致无界分配。拒绝非本地目录及重解析点。
pub(crate) fn read(path: &Path) -> Result<String, String> {
    let kind = suffix(path).ok_or(INVALID)?;
    #[cfg(windows)]
    if super::references::native::status(path.to_str().ok_or(INVALID)?)
        != super::references::Status::File
    {
        return Err("文件不存在、无权读取或路径不受支持，请选择本地文件".into());
    }
    let mut options = File::options();
    options.read(true);
    // 读取期间不与写入或替换共享该文件。再核对句柄长度和时间，拒绝读到一半的快照。
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let file = options
        .open(path)
        .map_err(|_| "文件被占用或无权读取，请关闭其他编辑器后重试")?;
    let meta = file.metadata().map_err(|_| INVALID)?;
    check_size(meta.len(), kind)?;
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(meta.len() as usize + 1)
        .map_err(|_| RESOURCE)?;
    (&file)
        .take(meta.len() + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取文件失败")?;
    let after = file.metadata().map_err(|_| INVALID)?;
    if bytes.len() as u64 != meta.len()
        || meta.len() != after.len()
        || meta.modified().ok() != after.modified().ok()
    {
        return Err("读取时文件已变化，请重新选择".into());
    }
    let mut body = String::from_utf8(bytes).map_err(|_| "请使用 UTF-8 编码的文件")?;
    if body.starts_with('\u{feff}') {
        body.drain(..3);
    }
    validate(&body, kind)?;
    Ok(body)
}
const RESOURCE: &str =
    "备份超过当前可用内存或桌面传输容量，请关闭其他程序或换用内存更充足的设备后重试";
/// 分享维持固定上限。备份按剩余物理内存预留解码、IPC 转义、双份业务快照和校验空间。
/// 另为 WebView 字符串约 512 Mi 个代码单元的上限预留一倍 JSON 转义余量。
fn check_size(bytes: u64, kind: &str) -> Result<(), String> {
    if kind == "share" {
        return if bytes > LIMIT as u64 {
            Err("分享文件超过 8 MiB，请分批导出".into())
        } else {
            Ok(())
        };
    }
    let available = {
        #[cfg(windows)]
        {
            use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
            let mut state = MEMORYSTATUSEX {
                dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
                ..Default::default()
            };
            // SAFETY: 本地结构已初始化并声明实际长度，调用期间由当前线程独占。
            unsafe { GlobalMemoryStatusEx(&mut state) }.map_err(|_| RESOURCE)?;
            state.ullAvailPhys
        }
        #[cfg(not(windows))]
        {
            2_u64 << 30
        }
    };
    if bytes > (available / 16).min(255 << 20) {
        return Err(RESOURCE.into());
    }
    Ok(())
}
/// 只反序列化信封，避免为每段正文额外构建 JSON 树。限制嵌套层级，字段与引用由同版前端验证。
fn validate(body: &str, kind: &str) -> Result<(), String> {
    check_size(body.len() as u64, kind)?;
    #[derive(serde::Deserialize)]
    struct Envelope {
        format: String,
        #[serde(rename = "type")]
        kind: String,
    }
    let mut quoted = false;
    let mut escaped = false;
    let mut depth = 0u32;
    for b in body.bytes() {
        if escaped {
            escaped = false;
            continue;
        }
        match b {
            b'\\' if quoted => escaped = true,
            b'"' => quoted = !quoted,
            b'[' | b'{' if !quoted => {
                depth += 1;
                if depth > 32 {
                    return Err(INVALID.into());
                }
            }
            b']' | b'}' if !quoted => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    let value: Envelope =
        serde_json::from_str(body).map_err(|_| "JSON 格式损坏，请重新获取完整文件")?;
    if value.format != "AgentTips" || value.kind != kind {
        return Err("文件类型与扩展名不符，请区分分享和个人备份".into());
    }
    Ok(())
}
fn stamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}
/// 在同一目录原子发布临时文件。Windows 的 rename 不会替换已存在文件，保存对话框明确确认覆盖后改用 MoveFileExW。
fn publish(temp: &Path, path: &Path, replace: bool) -> std::io::Result<()> {
    #[cfg(windows)]
    if replace {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let source = temp
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>();
        let target = path
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>();
        // 两条路径始终来自同一目录中的临时文件及用户系统保存对话框。
        unsafe {
            MoveFileExW(
                windows::core::PCWSTR(source.as_ptr()),
                windows::core::PCWSTR(target.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(|_| std::io::Error::other("atomic replace failed"))?;
        return Ok(());
    }
    if replace {
        fs::rename(temp, path)
    } else {
        // 同目录硬链接在目标已存在时失败，确保安全副本只增不改。
        fs::hard_link(temp, path)
    }
}
/// 在目标目录独占创建临时文件，刷盘并逐字节回读后才发布。自动备份永不覆盖旧文件。
fn write_checked(path: &Path, body: &str, replace: bool) -> Result<(), String> {
    let dir = path.parent().ok_or(INVALID)?;
    validate(body, suffix(path).ok_or(INVALID)?)?;
    #[cfg(windows)]
    {
        use super::references::{native::status, Status};
        if status(dir.to_str().ok_or(INVALID)?) != Status::Folder
            || !matches!(
                status(path.to_str().ok_or(INVALID)?),
                Status::Missing | Status::File
            )
        {
            return Err("请选择可写的本地目录".into());
        }
    }
    let temp = dir.join(format!(
        ".agent-tips-{}-{}.tmp",
        std::process::id(),
        stamp()
    ));
    let mut out = File::create_new(&temp).map_err(|_| WRITE)?;
    let publish = || -> std::io::Result<()> {
        out.write_all(body.as_bytes())?;
        out.sync_all()?;
        drop(out);
        // 分块逐字节回读，文件被截断、增长或任一块不同都不能发布。
        let mut verify = File::open(&temp)?;
        let mut buffer = [0; 65536];
        for chunk in body.as_bytes().chunks(buffer.len()) {
            verify.read_exact(&mut buffer[..chunk.len()])?;
            if &buffer[..chunk.len()] != chunk {
                return Err(std::io::Error::other("verification failed"));
            }
        }
        if verify.read(&mut buffer)? != 0 {
            return Err(std::io::Error::other("verification failed"));
        }
        drop(verify);
        publish(&temp, path, replace)
    };
    let result = publish();
    if !replace || result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(|_| WRITE.into())
}
fn backup(dir: &Path, body: &str) -> Result<String, String> {
    fs::create_dir_all(dir).map_err(|_| WRITE)?;
    let path = dir.join(format!("安全备份-{}.agenttips-backup.json", stamp()));
    write_checked(&path, body, false)?;
    if read(&path)? != body {
        return Err(WRITE.into());
    }
    Ok(path.to_string_lossy().into_owned())
}
/// 只返回刚刚由用户确认的本地保存路径。Windows 负责同名覆盖提示，取消返回 None。
#[cfg(windows)]
fn save_dialog(owner: isize, name: &str) -> Result<Option<String>, String> {
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::{ERROR_CANCELLED, HWND},
            System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
            UI::Shell::{
                FileSaveDialog, IFileSaveDialog, FOS_DONTADDTORECENT, FOS_FORCEFILESYSTEM,
                FOS_NODEREFERENCELINKS, FOS_OVERWRITEPROMPT, SIGDN_FILESYSPATH,
            },
        },
    };
    let _apartment = super::shell::Apartment::start()?;
    let choose = || unsafe {
        let dialog: IFileSaveDialog =
            CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()?
                | FOS_FORCEFILESYSTEM
                | FOS_OVERWRITEPROMPT
                | FOS_DONTADDTORECENT
                | FOS_NODEREFERENCELINKS,
        )?;
        dialog.SetFileName(&HSTRING::from(name))?;
        dialog.SetDefaultExtension(windows::core::w!("json"))?;
        dialog.Show(Some(HWND(owner as *mut _)))?;
        let raw = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = raw.to_string();
        CoTaskMemFree(Some(raw.0.cast()));
        Ok::<_, windows::core::Error>(path?)
    };
    match choose() {
        Ok(path) => Ok(Some(path)),
        Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
        Err(_) => Err("无法打开另存为窗口".into()),
    }
}
/// 路径来自单个拖入文件或本次选择的复核。未提供时打开选择器，取消返回空。
/// 返回正文与所选文件路径，路径仅供确认个人恢复时按相同限制重新读取，不写进备份或日志。
#[tauri::command]
pub async fn read_package(
    window: tauri::WebviewWindow,
    path: Option<String>,
) -> Result<Option<(String, String)>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|_| "当前窗口不可用")?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            let input = match path {
                Some(p) => Some(p),
                None => super::references::native::choose(owner, false, true)?.pop(),
            };
            input
                .map(|v| read(Path::new(&v)).map(|body| (body, v)))
                .transpose()
        })
        .await
        .map_err(|_| "文件读取失败")?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, path);
        Err("此平台暂不支持系统文件选择".into())
    }
}
/// 文件名只接受建议名，禁止前端指定写入目录或直接覆盖任意文件。
#[tauri::command]
pub async fn save_package(
    window: tauri::WebviewWindow,
    name: String,
    body: String,
) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|_| "当前窗口不可用")?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            if name.len() > 480 || name.contains(['/', '\\', ':', '\0']) {
                return Err(INVALID.into());
            }
            let kind = suffix(Path::new(&name)).ok_or(INVALID)?;
            validate(&body, kind)?;
            let Some(file) = save_dialog(owner, &name)? else {
                return Ok(false);
            };
            let path = Path::new(&file);
            if suffix(path) != Some(kind) {
                return Err("请保留文件名末尾的完整 Agent Tips 扩展名".into());
            }
            // 系统对话框等待用户时不占锁，仅序列化最终发布与本机备份操作。
            let _files = crate::database::backups::lock_files()?;
            write_checked(path, &body, true)?;
            Ok(true)
        })
        .await
        .map_err(|_| WRITE)?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, name, body);
        Err("此平台暂不支持系统文件保存".into())
    }
}
/// 恢复前先创建并校验可单独导入的安全备份，前端仅在此命令成功后提交 SQLite 快照。
#[tauri::command]
pub async fn safety_backup(app: tauri::AppHandle, body: String) -> Result<String, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| WRITE)?
        .join("backups");
    tauri::async_runtime::spawn_blocking(move || {
        let _files = crate::database::backups::lock_files()?;
        backup(&dir, &body)
    })
    .await
    .map_err(|_| WRITE)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_personal_files_preserve_bytes_and_reject_wrong_kind() {
        let dir = std::env::temp_dir().join(format!("agent-large-{}", stamp()));
        let body=serde_json::json!({"format":"AgentTips","type":"backup","version":1,"prompts":[{"body":"正文\n".repeat(3_000_000)}]}).to_string();
        let path = backup(&dir, &body).unwrap();
        assert_eq!(read(Path::new(&path)).unwrap(), body);
        assert!(write_checked(Path::new(&path), &body[..body.len() - 1], true).is_err());
        assert_eq!(read(Path::new(&path)).unwrap(), body);
        assert!(validate(&body.replace("backup", "share"), "share").is_err());
        assert!(check_size(u64::MAX, "backup").is_err());
        assert!(validate(&"[".repeat(500), "backup").is_err());
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn package_round_trip_and_failed_writes() {
        let dir = std::env::temp_dir().join(format!("agent-tips-{}", stamp()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("中文 💡.agenttips.json");
        let body = r#"{"format":"AgentTips","type":"share","version":1,"title":"保留\n\\中文"}"#;
        write_checked(&path, body, false).unwrap();
        assert_eq!(read(&path).unwrap(), body);
        assert!(write_checked(&path, "{", true).is_err());
        assert!(write_checked(&path, body, false).is_err());
        assert_eq!(read(&path).unwrap(), body);
        let replacement = body.replace("中文", "内容");
        write_checked(&path, &replacement, true).unwrap();
        assert_eq!(read(&path).unwrap(), replacement);
        assert!(backup(&dir, body).is_err());
        let safe = backup(&dir, &body.replace("share", "backup")).unwrap();
        assert!(read(Path::new(&safe)).unwrap().contains("backup"));
        assert!(backup(&path, &body.replace("share", "backup")).is_err());
        fs::write(&path, [0xff, 0xff]).unwrap();
        assert!(read(&path).is_err());
        fs::write(&path, vec![0; LIMIT + 1]).unwrap();
        assert!(read(&path).is_err());
        fs::remove_file(path).unwrap();
        fs::remove_file(safe).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
