//! 全局搜索仅记住唤起时的前台窗口，前端无法指定要激活的外部窗口。
//! 成功复制后最多尝试一次。用户已切到其他应用、窗口已换进程或系统拒绝时不强抢焦点。
//! @author ahui
use std::sync::Mutex;
use tauri::State;

/// 代次和窗口句柄只存在进程内，不采集标题、输入内容或剪贴板数据。
#[derive(Default)]
pub struct SearchFocus(Mutex<(u32, Option<Target>)>);

/// 只有这一轮从托盘唤起的搜索有资格在成功复制后重新隐藏。
#[derive(Debug, PartialEq)]
struct Target {
    raw: isize,
    pid: u32,
    from_tray: bool,
}

impl SearchFocus {
    /// 一次唤起只允许消费一次归还目标。迟到的复制结果不能清除新一轮的窗口记录。
    fn take_target(&self, generation: u32) -> Option<Target> {
        let mut slot = self.0.lock().ok()?;
        if slot.0 != generation {
            return None;
        }
        slot.1.take()
    }

    /// 主动打开应用后，即使先前的复制稍后才成功，也不应把窗口重新藏回托盘。
    pub fn cancel(&self) {
        if let Ok(mut guard) = self.0.lock() {
            guard.1 = None;
        }
    }
}

#[cfg(windows)]
fn owner(handle: windows::Win32::Foundation::HWND) -> u32 {
    let mut pid = 0;
    // SAFETY: 系统校验句柄，输出指针只在本次同步调用中有效。窗口失效时 pid 保持为 0。
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(handle, Some(&mut pid));
    }
    pid
}

/// 手势识别和显示窗口前的最终确认共用这一判断。应用在前台时只允许页面处理快捷键。
/// 窗口切换过程中可能暂时没有前台窗口，此时既不唤起页面，也不返回无效的恢复目标。
#[cfg(windows)]
pub(super) fn external_foreground() -> Option<(isize, u32)> {
    // SAFETY: 只借用现有顶层窗口句柄，不解引用、不关闭外部对象。
    let hwnd = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    let pid = owner(hwnd);
    (pid != 0 && pid != std::process::id()).then_some((hwnd.0 as isize, pid))
}

/// 必须在显示工作台之前调用。应用自身已在前台时不产生可恢复的代次。
#[tauri::command]
pub fn capture_search_focus(
    state: State<'_, SearchFocus>,
    window: tauri::WebviewWindow,
) -> Option<u32> {
    #[cfg(windows)]
    let from_tray = window.is_visible().ok() == Some(false);
    #[cfg(not(windows))]
    let _ = window;
    let mut guard = state.0.lock().ok()?;
    guard.0 = guard.0.wrapping_add(1);
    guard.1 = None;
    #[cfg(windows)]
    {
        guard.1 = external_foreground().map(|(raw, pid)| Target {
            raw,
            pid,
            from_tray,
        });
        if guard.1.is_some() {
            return Some(guard.0);
        }
    }
    None
}

/// 旧回调不消费较新的记录。false 只表示未恢复，不影响已完成的复制或历史提交。
#[tauri::command]
pub fn restore_search_focus(
    state: State<'_, SearchFocus>,
    generation: u32,
    window: tauri::WebviewWindow,
) -> bool {
    let target = state.take_target(generation);
    #[cfg(windows)]
    if let Some(Target {
        raw,
        pid,
        from_tray,
    }) = target
    {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{GetForegroundWindow, IsWindowVisible, SetForegroundWindow},
        };
        let hwnd = HWND(raw as *mut _);
        // SAFETY: 仅请求系统恢复已核实的原窗口，不模拟按键、不绕过系统前台锁。
        unsafe {
            if owner(GetForegroundWindow()) != std::process::id()
                || owner(hwnd) != pid
                || !IsWindowVisible(hwnd).as_bool()
            {
                return false;
            }
            if !SetForegroundWindow(hwnd).as_bool() {
                return false;
            }
        }
        if from_tray {
            // 系统若拒绝托盘图标操作，保留可见的工作台，不能把进程变成不可访问的后台任务。
            if let Err(message) = crate::desktop::try_hide(&window) {
                use tauri::Emitter;
                let _ = window.emit("agent-tips:window-warning", message);
            }
        }
        return true;
    }
    #[cfg(not(windows))]
    let _ = (target, window);
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 使用模拟的代次和句柄，避免单元测试改变正在使用的桌面焦点。
    #[test]
    fn only_latest_search_consumes_its_target_once() {
        let target = || Target {
            raw: 10,
            pid: 20,
            from_tray: true,
        };
        let focus = SearchFocus(Mutex::new((2, Some(target()))));
        assert_eq!(focus.take_target(1), None);
        assert_eq!(focus.take_target(2), Some(target()));
        assert_eq!(focus.take_target(2), None);
        let focus = SearchFocus(Mutex::new((3, Some(target()))));
        focus.cancel();
        assert_eq!(focus.take_target(3), None);
    }
}
