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
fn read(path: &Path) -> Result<String, String> {
    let kind = suffix(path).ok_or(INVALID)?;
    #[cfg(windows)]
    if super::references::native::status(path.to_str().ok_or(INVALID)?)
        != super::references::Status::File
    {
        return Err("文件不存在、无权读取或路径不受支持，请选择本地文件".into());
    }
    let file = File::open(path).map_err(|_| "无法读取，请确认文件存在且有访问权限")?;
    let mut bytes = Vec::new();
    file.take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取文件失败")?;
    if bytes.len() > LIMIT {
        return Err("文件超过 8 MiB，请分批导出".into());
    }
    let body = String::from_utf8(bytes).map_err(|_| "请使用 UTF-8 编码的文件")?;
    let body = body.strip_prefix('\u{feff}').unwrap_or(&body);
    validate(body, kind)?;
    Ok(body.into())
}
/// 后端仅检查封装、上限和扩展名。模板与引用一致性由导入预览和提交前的同一个校验器处理。
fn validate(body: &str, kind: &str) -> Result<(), String> {
    if body.len() > LIMIT {
        return Err("文件超过 8 MiB，请分批导出".into());
    }
    let value: serde_json::Value =
        serde_json::from_str(body).map_err(|_| "JSON 格式损坏，请重新获取完整文件")?;
    if value["format"] != "AgentTips" || value["type"] != kind {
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
        if fs::read(&temp)? != body.as_bytes() {
            return Err(std::io::Error::other("verification failed"));
        }
        publish(&temp, path, replace)
    };
    let result = publish();
    if !replace || result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(|_| WRITE.into())
}
fn backup(dir: &Path, body: &str) -> Result<String, String> {
    validate(body, "backup")?;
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
/// 路径仅来自拖入的单个分享包；未提供时打开系统选择器，取消不修改导入区。
#[tauri::command]
pub async fn read_package(
    window: tauri::WebviewWindow,
    path: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|_| "当前窗口不可用")?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            let input = match path {
                Some(p) => Some(p),
                None => super::references::native::choose(owner, false, true)?.pop(),
            };
            input.map(|v| read(Path::new(&v))).transpose()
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
    tauri::async_runtime::spawn_blocking(move || backup(&dir, &body))
        .await
        .map_err(|_| WRITE)?
}
#[cfg(test)]
mod tests {
    use super::*;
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
