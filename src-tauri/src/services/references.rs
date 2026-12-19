//! 本地引用只保存路径。批量检查只读取文件属性，不读取内容，禁止自动访问 UNC 或网络驱动器。
//! 由用户点击后才能打开位置或受支持的文件。所有系统调用在阻塞线程上进行。
//! @author ahui
use serde::Serialize;
use std::path::Path;

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    File,
    Folder,
    LocationOnly,
    Missing,
    Denied,
    Unsupported,
}

/// 允许直接打开常见图片、说明文档及纯文本。其他类型仍可在资源管理器定位。
fn viewable(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "bmp"
            | "gif"
            | "webp"
            | "avif"
            | "tif"
            | "tiff"
            | "ico"
            | "md"
            | "markdown"
            | "txt"
            | "log"
            | "json"
            | "csv"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "odt"
            | "ods"
            | "rtf"
    )
}

#[cfg(windows)]
pub(crate) mod native {
    use super::*;
    use crate::services::shell::{open_association, Apartment};
    use std::os::windows::fs::MetadataExt;
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::{ERROR_CANCELLED, HWND},
            Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT},
            System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
            UI::Shell::{
                FileOpenDialog, IFileOpenDialog, SHOpenFolderAndSelectItems, SHParseDisplayName,
                FOS_ALLOWMULTISELECT, FOS_DONTADDTORECENT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM,
                FOS_NODEREFERENCELINKS, SIGDN_FILESYSPATH,
            },
        },
    };
    /// 仅允许本地盘符形式的绝对路径，防止把文本中的网络路径、设备名、数据流当成文件处理。
    pub(crate) fn status(input: &str) -> Status {
        let bytes = input.as_bytes();
        if bytes.len() < 3
            || !bytes[0].is_ascii_alphabetic()
            || bytes[1] != b':'
            || !matches!(bytes[2], b'/' | b'\\')
            || input[2..].contains([':', '\0', '*', '?', '"', '<', '>', '|'])
        {
            return Status::Unsupported;
        }
        let root = HSTRING::from(format!("{}:\\", bytes[0] as char));
        // GetDriveTypeW 的 2、3、5、6 分别表示可移动、本地、光盘及内存盘。只查询磁盘类型，不加载远程资源。
        if !matches!(unsafe { GetDriveTypeW(&root) }, 2 | 3 | 5 | 6) {
            return Status::Unsupported;
        }
        let path = Path::new(input);
        let mut current = std::path::PathBuf::new();
        for part in path.components() {
            current.push(part);
            match part {
                std::path::Component::Normal(name) => {
                    let text = name.to_string_lossy();
                    if text.ends_with(['.', ' ']) {
                        return Status::Unsupported;
                    }
                    match current.symlink_metadata() {
                        Ok(meta)
                            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 =>
                        {
                            return Status::Unsupported
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                            return Status::Missing
                        }
                        Err(_) => return Status::Denied,
                        _ => (),
                    }
                }
                std::path::Component::ParentDir => return Status::Unsupported,
                _ => (),
            }
        }
        match path.metadata() {
            Ok(meta) if meta.is_dir() => Status::Folder,
            Ok(meta) if meta.is_file() && viewable(path) => Status::File,
            Ok(_) => Status::LocationOnly,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Status::Missing,
            Err(_) => Status::Denied,
        }
    }
    /// 文件对话框绑定到当前 Tauri 窗口。取消视为正常返回，不会擦除编辑区原有文字。
    pub(crate) fn choose(
        owner: isize,
        multiple: bool,
        packages: bool,
    ) -> Result<Vec<String>, String> {
        let _apartment = Apartment::start()?;
        // 所有接口对象由 windows crate 管理，系统分配的路径字符串转换后立即释放。
        let select = || unsafe {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            let mut options = dialog.GetOptions()?
                | FOS_FORCEFILESYSTEM
                | FOS_FILEMUSTEXIST
                | FOS_DONTADDTORECENT
                | FOS_NODEREFERENCELINKS;
            if multiple {
                options |= FOS_ALLOWMULTISELECT
            }
            if packages {
                dialog.SetFileTypes(&[windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC {
                    pszName: windows::core::w!("Agent Tips JSON"),
                    pszSpec: windows::core::w!("*.agenttips.json;*.agenttips-backup.json"),
                }])?;
            }
            dialog.SetOptions(options)?;
            dialog.Show(Some(HWND(owner as *mut _)))?;
            let items = dialog.GetResults()?;
            let mut paths = Vec::new();
            for i in 0..items.GetCount()? {
                let name = items.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let text = name.to_string();
                CoTaskMemFree(Some(name.0.cast()));
                paths.push(text?);
            }
            Ok::<_, windows::core::Error>(paths)
        };
        match select() {
            Ok(paths) => Ok(paths),
            Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(Vec::new()),
            Err(_) => Err("无法读取选择的文件，请确认路径及访问权限".into()),
        }
    }
    /// 仅按文档关联打开，无命令行拼接。默认通过文件 ID 定位，保留含空格、中文、逗号的完整路径。
    pub(super) fn open(input: &str, direct: bool) -> Result<(), String> {
        let _apartment = Apartment::start()?;
        let state = status(input);
        match state {
            Status::Missing => return Err("文件已移动、改名或删除，请重新关联".into()),
            Status::Denied | Status::Unsupported => {
                return Err("此路径不支持访问，请检查权限或使用本地文件".into())
            }
            Status::LocationOnly if direct => return Err("该文件仅支持打开所在文件夹".into()),
            _ => (),
        }
        let path = HSTRING::from(input.replace('/', "\\"));
        // 路径和动作均已校验，系统只收到单独的文件参数；PIDL 在定位完成后由调用方释放。
        unsafe {
            if direct || state == Status::Folder {
                open_association(&path)?;
            } else {
                let mut pidl = std::ptr::null_mut();
                SHParseDisplayName(&path, None, &mut pidl, 0, None)
                    .map_err(|_| "无法定位文件，请重新检查路径")?;
                let result = SHOpenFolderAndSelectItems(pidl, None, 0);
                CoTaskMemFree(Some(pidl.cast()));
                result.map_err(|_| "无法打开所在文件夹")?;
            }
        }
        Ok(())
    }
}
/// 单次调用处理当前正文内去重的路径，按输入顺序返回状态，限制异常超长请求。
#[tauri::command]
pub async fn check_references(paths: Vec<String>) -> Result<Vec<Status>, String> {
    if paths.len() > 256 {
        return Err("一次最多检查 256 个不同的本地引用".into());
    }
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        paths.iter().map(|p| native::status(p)).collect()
    })
    .await
    .map_err(|_| "无法检查引用".into());
    #[cfg(not(windows))]
    Ok(vec![Status::Unsupported; paths.len()])
}
/// 选择新引用时支持多选，重新关联只允许指定一个替代文件。
#[tauri::command]
pub async fn choose_references(
    window: tauri::WebviewWindow,
    multiple: bool,
) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|_| "当前窗口不可用")?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || native::choose(owner, multiple, false))
            .await
            .map_err(|_| "文件选择失败")?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, multiple);
        Err("此平台暂不支持系统文件选择".into())
    }
}
/// 打开前再次检查，避免仅凭旧状态访问失效路径。
#[tauri::command]
pub async fn open_reference(path: String, direct: bool) -> Result<(), String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || native::open(&path, direct))
        .await
        .map_err(|_| "打开引用失败")?;
    #[cfg(not(windows))]
    {
        let _ = (path, direct);
        Err("此平台暂不支持打开本地引用".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_types() {
        assert!(viewable(Path::new("示例.PNG")));
        assert!(!viewable(Path::new("示例.png.exe")));
        assert!(!viewable(Path::new("示例.lnk")));
    }
    #[cfg(windows)]
    #[test]
    fn moved_files_are_rechecked() {
        let path =
            std::env::temp_dir().join(format!("agent-tips-{}-引用 测试.md", std::process::id()));
        let name = path.to_str().unwrap();
        let file = std::fs::File::create_new(&path).unwrap();
        drop(file);
        assert_eq!(native::status(name), Status::File);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(native::status(name), Status::Missing);
        assert_eq!(
            native::status(r"\\example.invalid\sample"),
            Status::Unsupported
        );
        assert_eq!(
            native::status("https://example.invalid"),
            Status::Unsupported
        )
    }
}
