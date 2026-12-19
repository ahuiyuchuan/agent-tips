//! Windows 只写 Unicode 文本。成功后系统持有内存，失败由调用方决定是否使用浏览器写入。
//! @author ahui

/// 仅在主窗口线程调用，避免在 OpenClipboard 与 CloseClipboard 之间切换线程。
/// 先准备完整内容再尝试获取剪贴板，不在系统占用时清空原有数据。
#[cfg(windows)]
pub fn write(window: &tauri::WebviewWindow, text: &str) -> Result<bool, String> {
    use windows::Win32::{
        Foundation::{GlobalFree, HANDLE},
        System::{
            DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
            Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        },
    };
    const UNICODE_TEXT: u32 = 13; // Windows CF_UNICODETEXT，不注册或枚举任何其他格式。
    if text.contains('\0') {
        return Err("文本包含无效的结束字符".into());
    }
    let owner = window.hwnd().map_err(|_| "窗口尚未就绪")?;
    let words = zeroize::Zeroizing::new(text.encode_utf16().chain(Some(0)).collect::<Vec<_>>());
    // SAFETY: 分配字节数与 UTF-16 缓冲区（含终止符）一致，锁内不移动内存。
    // 只有 SetClipboardData 成功才转移所有权，否则始终由本函数释放。
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of_val(words.as_slice()))
            .map_err(|_| "无法准备剪贴板")?;
        let ptr = GlobalLock(memory).cast::<u16>();
        if ptr.is_null() {
            let _ = GlobalFree(Some(memory));
            return Err("无法准备剪贴板".into());
        }
        std::ptr::copy_nonoverlapping(words.as_ptr(), ptr, words.len());
        let _ = GlobalUnlock(memory);
        if OpenClipboard(Some(owner)).is_ok() {
            let written = EmptyClipboard()
                .and_then(|()| SetClipboardData(UNICODE_TEXT, Some(HANDLE(memory.0))));
            let _ = CloseClipboard();
            if written.is_ok() {
                return Ok(true);
            }
        }
        let _ = GlobalFree(Some(memory));
    }
    Err("系统剪贴板暂不可用".into())
}
