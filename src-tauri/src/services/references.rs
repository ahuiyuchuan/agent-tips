//! 本地引用只保存路径。批量检查只读取文件属性，不读取内容，禁止自动访问 UNC 或网络驱动器。
//! 由用户点击后才能打开位置或受支持的文件。所有系统调用在阻塞线程上进行。
//! @author ahui
use serde::Serialize;
use std::path::Path;

#[derive(Clone, Copy, Debug, serde::Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MaterialKind {
    File,
    Folder,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSelection {
    pub path: String,
    pub kind: MaterialKind,
}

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
        core::{implement, ComObject, Interface, Ref, HSTRING},
        Win32::{
            Foundation::{ERROR_CANCELLED, E_FAIL, HWND, S_OK},
            Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT},
            System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
            UI::Shell::{
                FileOpenDialog, IFileDialog, IFileDialogControlEvents,
                IFileDialogControlEvents_Impl, IFileDialogCustomize, IFileDialogEvents,
                IFileDialogEvents_Impl, IFileOpenDialog, IShellItem, SHOpenFolderAndSelectItems,
                SHParseDisplayName, FDEOR_DEFAULT, FDESVR_DEFAULT, FDE_OVERWRITE_RESPONSE,
                FDE_SHAREVIOLATION_RESPONSE, FOS_ALLOWMULTISELECT, FOS_DONTADDTORECENT,
                FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NODEREFERENCELINKS, FOS_PICKFOLDERS,
                SIGDN_FILESYSPATH,
            },
        },
    };

    const FOLDER_BUTTON_ID: u32 = 1;

    /// 原生对话框按钮返回当前浏览目录，使文件和文件夹可在同一窗口中完成选择。
    #[implement(IFileDialogEvents, IFileDialogControlEvents)]
    struct FolderSelectionEvents {
        dialog: IFileOpenDialog,
        selected_folder: std::sync::Arc<std::sync::Mutex<Option<String>>>,
    }

    impl IFileDialogEvents_Impl for FolderSelectionEvents_Impl {
        fn OnFileOk(&self, _dialog: Ref<IFileDialog>) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnFolderChanging(
            &self,
            _dialog: Ref<IFileDialog>,
            _folder: Ref<IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnFolderChange(&self, _dialog: Ref<IFileDialog>) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnSelectionChange(&self, _dialog: Ref<IFileDialog>) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnShareViolation(
            &self,
            _dialog: Ref<IFileDialog>,
            _item: Ref<IShellItem>,
        ) -> windows::core::Result<FDE_SHAREVIOLATION_RESPONSE> {
            Ok(FDESVR_DEFAULT)
        }

        fn OnTypeChange(&self, _dialog: Ref<IFileDialog>) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnOverwrite(
            &self,
            _dialog: Ref<IFileDialog>,
            _item: Ref<IShellItem>,
        ) -> windows::core::Result<FDE_OVERWRITE_RESPONSE> {
            Ok(FDEOR_DEFAULT)
        }
    }

    impl IFileDialogControlEvents_Impl for FolderSelectionEvents_Impl {
        fn OnItemSelected(
            &self,
            _controls: Ref<IFileDialogCustomize>,
            _control_id: u32,
            _item_id: u32,
        ) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnButtonClicked(
            &self,
            _controls: Ref<IFileDialogCustomize>,
            control_id: u32,
        ) -> windows::core::Result<()> {
            if control_id != FOLDER_BUTTON_ID {
                return Ok(());
            }

            let folder = unsafe { self.dialog.GetFolder()? };
            let path = unsafe { shell_path(&folder)? };
            let mut selected = self
                .selected_folder
                .lock()
                .map_err(|_| windows::core::Error::new(E_FAIL, "文件夹选择状态不可用"))?;
            *selected = Some(path);
            drop(selected);
            unsafe { self.dialog.Close(S_OK)? };
            Ok(())
        }

        fn OnCheckButtonToggled(
            &self,
            _controls: Ref<IFileDialogCustomize>,
            _control_id: u32,
            _checked: windows::core::BOOL,
        ) -> windows::core::Result<()> {
            Ok(())
        }

        fn OnControlActivating(
            &self,
            _controls: Ref<IFileDialogCustomize>,
            _control_id: u32,
        ) -> windows::core::Result<()> {
            Ok(())
        }
    }

    /// 将 Shell 项转换为完整路径并立即释放系统分配的 UTF-16 字符串。
    unsafe fn shell_path(item: &IShellItem) -> windows::core::Result<String> {
        let display_name = item.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = display_name.to_string();
        CoTaskMemFree(Some(display_name.0.cast()));
        path.map_err(Into::into)
    }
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

    /// 资料字段使用一个文件窗口，并通过窗口内的按钮直接返回当前文件夹。
    pub(crate) fn choose_materials(
        owner: isize,
        multiple: bool,
        kind: Option<MaterialKind>,
    ) -> Result<Vec<MaterialSelection>, String> {
        let _apartment = Apartment::start()?;
        let select = || unsafe {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            let mut options = dialog.GetOptions()?
                | FOS_FORCEFILESYSTEM
                | FOS_FILEMUSTEXIST
                | FOS_DONTADDTORECENT
                | FOS_NODEREFERENCELINKS;
            // 专用字段直接打开相应选择器，正文和通用资料允许在同一窗口选择当前目录。
            if kind == Some(MaterialKind::Folder) {
                options |= FOS_PICKFOLDERS;
            } else if multiple {
                options |= FOS_ALLOWMULTISELECT;
            }
            dialog.SetOptions(options)?;
            if kind.is_none() {
                let customize: IFileDialogCustomize = dialog.cast()?;
                customize.AddPushButton(FOLDER_BUTTON_ID, &HSTRING::from("选择当前文件夹"))?;
            }

            let selected_folder = std::sync::Arc::new(std::sync::Mutex::new(None));
            let events = ComObject::new(FolderSelectionEvents {
                dialog: dialog.clone(),
                selected_folder: selected_folder.clone(),
            });
            let event_sink: IFileDialogEvents = events.to_interface();
            let cookie = dialog.Advise(&event_sink)?;
            let shown = dialog.Show(Some(HWND(owner as *mut _)));
            let _ = dialog.Unadvise(cookie);

            let selected = selected_folder
                .lock()
                .map_err(|_| windows::core::Error::new(E_FAIL, "文件夹选择状态不可用"))?
                .take();
            if let Some(path) = selected {
                return Ok(vec![MaterialSelection {
                    path,
                    kind: MaterialKind::Folder,
                }]);
            }

            shown?;
            let items = dialog.GetResults()?;
            let mut paths = Vec::new();
            for index in 0..items.GetCount()? {
                let item = items.GetItemAt(index)?;
                paths.push(MaterialSelection {
                    path: shell_path(&item)?,
                    kind: kind.unwrap_or(MaterialKind::File),
                });
            }
            Ok::<_, windows::core::Error>(paths)
        };

        match select() {
            Ok(paths) => Ok(paths),
            Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => Ok(Vec::new()),
            Err(_) => Err("无法读取选择的资料，请确认路径及访问权限".into()),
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
/// 统一资料入口在同一个 Windows 窗口中选择文件或当前文件夹。
#[tauri::command]
pub async fn choose_materials(
    window: tauri::WebviewWindow,
    multiple: Option<bool>,
    kind: Option<MaterialKind>,
) -> Result<Vec<MaterialSelection>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|_| "当前窗口不可用")?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || {
            native::choose_materials(owner, multiple.unwrap_or(false), kind)
        })
        .await
        .map_err(|_| "资料选择失败")?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, multiple, kind);
        Err("此平台暂不支持系统资料选择".into())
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
