//! 启动前检查系统 WebView2 Runtime，并在无法创建界面时显示原生错误信息。
//! 静态 Loader 只负责定位 Runtime，不会携带或安装浏览器运行时。作者 ahui。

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
