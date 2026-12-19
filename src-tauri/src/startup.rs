//! 启动前检查系统 WebView2 Runtime，并在无法创建界面时显示原生错误信息。
//! 静态 Loader 只负责定位 Runtime，不会携带或安装浏览器运行时。作者 ahui。
use crate::database::Library;
use std::path::Path;

/// 启动时只重试用户明确要求的本地打开操作。SQLite 失败时不重建、不覆盖，也不加载默认示例。
pub fn open_library(dir: &Path) -> Option<Library> {
    loop {
        let result = std::fs::create_dir_all(dir)
            .map_err(|_| "无法访问数据目录，请检查磁盘空间和当前用户的写入权限。".to_owned())
            .and_then(|_| Library::open(dir.join("library.db")));
        match result {
            Ok(library) => return Some(library),
            Err(message) => {
                #[cfg(windows)]
                if retry(dir, &message) {
                    continue;
                }
                #[cfg(not(windows))]
                eprintln!("{message}");
                return None;
            }
        }
    }
}

/// 业务界面尚不可用时使用系统对话框。只允许打开应用自己的现有目录，再次查库需要重新选择“是”。
#[cfg(windows)]
fn retry(dir: &Path, message: &str) -> bool {
    use windows::{
        core::{w, HSTRING},
        Win32::UI::WindowsAndMessaging::*,
    };
    let prompt = HSTRING::from(format!(
        "暂时无法打开本地数据\n\n{message}\n\n请先保留原文件和备份。是否重试？\n\n\
         是：重新打开数据\n否：打开数据目录，查看备份\n取消：退出 Agent Tips"
    ));
    loop {
        // SAFETY: 使用有效的 UTF-16 常量和局部字符串，调用同步返回；WebView2 已建立主线程 COM 环境。
        match unsafe {
            MessageBoxW(
                None,
                &prompt,
                w!("Agent Tips"),
                MB_YESNOCANCEL | MB_ICONERROR | MB_DEFBUTTON3,
            )
        } {
            IDYES => return true,
            IDNO => {
                if !dir.is_dir()
                    || crate::services::shell::open_association(&HSTRING::from(dir.as_os_str()))
                        .is_err()
                {
                    show_error("无法打开数据目录，请检查该目录是否存在及当前用户的访问权限。");
                }
            }
            _ => return false,
        }
    }
}

/// Runtime 不可用时明确告知用户，不下载组件，也不启动可能白屏的窗口。
#[cfg(windows)]
pub fn runtime_available() -> bool {
    match tauri::webview_version() {
        Ok(version) if !version.trim().is_empty() => true,
        _ => {
            show_error(
                "无法找到可用的 Microsoft Edge WebView2 Runtime。\n\n请从微软官方网站安装或修复 Microsoft Edge WebView2 Runtime 后重试。\n\nAgent Tips 不需要安装开发工具。此提示指浏览器运行时，与 WebView2Loader.dll 不同。",
            );
            false
        }
    }
}

/// 使用 Windows 自带消息框报告启动失败，因而不依赖尚未创建的 WebView。
/// 消息以 UTF-16 传入；缓冲区在同步调用返回前保持有效。
#[cfg(windows)]
pub fn show_error(message: &str) {
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

    let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            w!("Agent Tips"),
            MB_OK | MB_ICONERROR,
        );
    }
}
