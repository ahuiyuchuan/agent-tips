//! Windows 后台搜索手势。只在用户开启全局唤起后运行，前台由页面处理。
//! 只判断 Ctrl 是否持续按住、左右 Shift 的按放和中断，不保存其他按键，不生成字符，不拦截系统输入。
//! @author ahui

/// 一次只允许一个检测线程。初始关闭，禁用、窗口销毁和状态释放时均回收原生资源。
#[derive(Default)]
pub struct DoubleShift {
    #[cfg(windows)]
    worker: std::sync::Mutex<Option<native::Worker>>,
}

impl DoubleShift {
    /// 主窗口实际退出时兜底清理，避免依赖可能已经销毁的前端去发送最后一条命令。
    pub fn stop(&self) {
        #[cfg(windows)]
        self.worker.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

/// 同步应用用户的全局唤起开关。重复调用不创建第二个监听器，安装失败由页面提示并保留应用内搜索。
#[tauri::command]
pub fn set_double_shift(
    state: tauri::State<'_, DoubleShift>,
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    if !enabled {
        state.stop();
        return Ok(());
    }
    #[cfg(windows)]
    {
        let mut worker = state.worker.lock().unwrap_or_else(|e| e.into_inner());
        if worker.as_ref().is_none_or(|w| !w.running()) {
            *worker = Some(native::Worker::start(app)?);
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("当前平台仅支持应用内双击 Shift".into())
    }
}

/// 沿用前台的时间窗口，后台额外要求按住 Ctrl。时间为 Windows 消息的毫秒计数，允许计数器在两次按键之间回绕。
#[cfg(any(windows, test))]
mod gesture {
    const MAX_HOLD: u32 = 250;
    const MAX_INTERVAL: u32 = 400;
    const COOLDOWN: u32 = 500;
    pub type Target = (isize, u32);

    #[derive(Clone, Copy, Default)]
    pub struct Gesture {
        target: Option<Target>,
        pressed: Option<(bool, u32)>,
        released: Option<u32>,
        cooling: Option<u32>,
    }

    impl Gesture {
        /// 松开或重新按下 Ctrl、其他键、注入、跨窗口和长按都打断当前序列，不能借此提前结束连击冷却。
        pub fn cancel(&mut self) {
            self.target = None;
            self.pressed = None;
            self.released = None;
        }

        /// 只有第二次独立释放才返回 true。单次按下与释放必须同侧，连续两次可以换侧。
        pub fn shift(
            &mut self,
            target: Target,
            right: bool,
            up: bool,
            now: u32,
            ctrl: bool,
        ) -> bool {
            if !ctrl {
                self.cancel();
                return false;
            }
            if self
                .cooling
                .is_some_and(|last| now.wrapping_sub(last) < COOLDOWN)
            {
                self.cooling = Some(now);
                return false;
            }
            self.cooling = None;
            if self.target != Some(target) {
                self.cancel();
                self.target = Some(target);
            }
            if !up {
                if self.pressed.is_some() {
                    self.cancel();
                } else {
                    self.pressed = Some((right, now));
                }
                return false;
            }
            if !self
                .pressed
                .take()
                .is_some_and(|(side, start)| side == right && now.wrapping_sub(start) <= MAX_HOLD)
            {
                self.cancel();
                return false;
            }
            if self
                .released
                .is_some_and(|last| now.wrapping_sub(last) <= MAX_INTERVAL)
            {
                self.cancel();
                self.cooling = Some(now);
                return true;
            }
            self.released = Some(now);
            false
        }
    }
}

#[cfg(windows)]
mod native {
    use super::super::search_focus::external_foreground;
    use super::gesture::{Gesture, Target};
    use std::{
        cell::Cell,
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc,
        },
        thread::{self, JoinHandle},
    };
    use tauri::{AppHandle, Emitter};
    use windows::Win32::{
        Foundation::{HINSTANCE, LPARAM, LRESULT, WPARAM},
        System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, VIRTUAL_KEY, VK_CONTROL, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RSHIFT,
                VK_RWIN, VK_SHIFT,
            },
            WindowsAndMessaging::{
                CallNextHookEx, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
                UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_ALTDOWN, LLKHF_INJECTED,
                LLKHF_LOWER_IL_INJECTED, LLKHF_UP, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_NULL,
                WM_QUIT,
            },
        },
    };

    // 系统只在安装线程回调。线程消息仅唤醒循环，不能通过外部投递消息指定窗口或伪造手势。
    thread_local! {
        static TAPS: Cell<Gesture> = Cell::default();
        static PENDING: Cell<Option<Target>> = const { Cell::new(None) };
    }

    /// 只允许真实的左右 Shift。合成输入和系统 Alt 组合统一视为中断，不保留对应键码。
    fn independent_shift(event: &KBDLLHOOKSTRUCT) -> bool {
        (event.vkCode == u32::from(VK_LSHIFT.0) || event.vkCode == u32::from(VK_RSHIFT.0))
            && (event.flags.0 & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED | LLKHF_ALTDOWN).0 == 0)
    }

    /// 限时回调内只判断手势和唤醒本线程。系统提供的按键指针不会跨回调保存，任何分支都继续传递。
    unsafe extern "system" fn observe(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
        if code == 0 && data.0 != 0 {
            // SAFETY: WH_KEYBOARD_LL 的 HC_ACTION 回调在本次调用期间提供有效且只读的键盘结构。
            let event = unsafe { &*(data.0 as *const KBDLLHOOKSTRUCT) };
            let mut taps = TAPS.get();
            let right = event.vkCode == u32::from(VK_RSHIFT.0);
            let up = event.flags.contains(LLKHF_UP);
            if !independent_shift(event) || conflicting_modifier(up) {
                taps.cancel();
            } else if let Some(target) = external_foreground() {
                if taps.shift(target, right, up, event.time, held(VK_CONTROL)) {
                    PENDING.set(Some(target));
                    // SAFETY: 唤醒已建立消息队列的当前线程，参数不含任何按键或窗口数据。
                    unsafe {
                        let _ =
                            PostThreadMessageW(GetCurrentThreadId(), WM_NULL, WPARAM(0), LPARAM(0));
                    }
                }
            } else {
                taps.cancel();
            }
            TAPS.set(taps);
        }
        // SAFETY: 原样传递系统参数，保留 Shift 的输入法、选择文本、快捷键等原生行为。
        unsafe { CallNextHookEx(None, code, message, data) }
    }

    /// 回调早于系统更新键态，释放 Shift 时本键仍处于按下状态。每次按放都检查 Ctrl，
    /// 同时任意 Ctrl 事件都会取消未完成的序列，防止两次独立的 Ctrl+Shift 被合并。
    fn conflicting_modifier(up: bool) -> bool {
        (!up && held(VK_SHIFT)) || [VK_MENU, VK_LWIN, VK_RWIN].into_iter().any(held)
    }

    fn held(key: VIRTUAL_KEY) -> bool {
        // SAFETY: 只读取指定修饰键的当前状态，不访问按键历史或字符缓冲。
        unsafe { GetAsyncKeyState(i32::from(key.0)) < 0 }
    }

    pub struct Worker {
        id: u32,
        thread: JoinHandle<()>,
        live: Arc<AtomicBool>,
    }

    impl Worker {
        pub fn running(&self) -> bool {
            !self.thread.is_finished()
        }

        /// 独立消息泵避免页面阻塞影响系统按键。成功安装后才回报线程号，安装失败时不残留后台任务。
        pub fn start(app: AppHandle) -> Result<Self, String> {
            let failed = "无法启用桌面全局搜索，请使用应用内搜索";
            let (ready, installed) = mpsc::channel();
            let live = Arc::new(AtomicBool::new(true));
            let active = live.clone();
            let thread = thread::Builder::new()
                .name("search-gesture".into())
                .spawn(move || {
                    let mut msg = MSG::default();
                    // SAFETY: 先初始化当前线程的队列，再安装进程内低级回调。无需在其他进程加载模块。
                    let (id, hook) = unsafe {
                        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
                        let Ok(module) = GetModuleHandleW(None) else {
                            return;
                        };
                        let Ok(hook) = SetWindowsHookExW(
                            WH_KEYBOARD_LL,
                            Some(observe),
                            Some(HINSTANCE(module.0)),
                            0,
                        ) else {
                            return;
                        };
                        (GetCurrentThreadId(), hook)
                    };
                    if ready.send(id).is_ok() {
                        // SAFETY: 当前线程没有窗口。阻塞等待系统消息，不轮询键盘，收到 WM_QUIT 或错误即退出。
                        while active.load(Ordering::Acquire)
                            && unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0
                        {
                            if let Some(target) = PENDING.take() {
                                let app = app.clone();
                                let enabled = active.clone();
                                // 发送前再次核验开关和前台窗口。页面只收到一次无载荷事件，负责判断弹窗和搜索状态。
                                tauri::async_runtime::spawn(async move {
                                    if enabled.load(Ordering::Acquire)
                                        && external_foreground() == Some(target)
                                    {
                                        let _ = app.emit_to("main", "agent-tips:double-shift", ());
                                    }
                                });
                            }
                        }
                    }
                    // SAFETY: 只释放本线程成功安装的句柄，退出后不再使用。
                    unsafe {
                        let _ = UnhookWindowsHookEx(hook);
                    }
                })
                .map_err(|_| failed)?;
            let id = installed.recv().map_err(|_| failed)?;
            Ok(Self { id, thread, live })
        }
    }

    impl Drop for Worker {
        fn drop(&mut self) {
            self.live.store(false, Ordering::Release);
            if self.running() {
                // SAFETY: 线程号只来自安装握手，消息无参数。消息泵已退出时不再阻塞窗口销毁。
                unsafe {
                    let _ = PostThreadMessageW(self.id, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
        }
    }

    /// 只构建测试结构，不安装全局监听或生成实际按键。
    #[test]
    fn ignores_injected_and_alt_modified_keystrokes() {
        let mut event = KBDLLHOOKSTRUCT::default();
        assert!(!independent_shift(&event));
        for key in [VK_LSHIFT, VK_RSHIFT] {
            event.vkCode = u32::from(key.0);
            event.flags = LLKHF_UP;
            assert!(independent_shift(&event));
            for flag in [LLKHF_INJECTED, LLKHF_LOWER_IL_INJECTED, LLKHF_ALTDOWN] {
                event.flags = LLKHF_UP | flag;
                assert!(!independent_shift(&event));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::gesture::{Gesture, Target};

    // 只模拟相对时间和两个虚构窗口，测试不会改变实际桌面的输入或焦点。
    const FIRST: Target = (1, 10);
    const SECOND: Target = (2, 20);

    fn tap(state: &mut Gesture, target: Target, right: bool, at: u32) -> bool {
        assert!(!state.shift(target, right, false, at, true));
        state.shift(target, right, true, at.wrapping_add(50), true)
    }

    #[test]
    fn background_requires_continuous_control() {
        let mut state = Gesture::default();
        for at in [0, 100] {
            assert!(!state.shift(FIRST, false, false, at, false));
            assert!(!state.shift(FIRST, false, true, at + 40, false));
        }
        assert!(!tap(&mut state, FIRST, true, 200));
        // 中途释放 Ctrl，即使在第二次 Shift 释放前重新按住也不能唤起。
        assert!(!state.shift(FIRST, true, false, 300, true));
        assert!(!state.shift(FIRST, true, true, 340, false));
        assert!(!tap(&mut state, FIRST, false, 400));
        state.cancel();
        assert!(!tap(&mut state, FIRST, false, 500));
        assert!(tap(&mut state, FIRST, true, 600));
    }

    #[test]
    fn recognizes_two_complete_taps_and_suppresses_rapid_repeats() {
        for (first, second) in [(false, false), (false, true), (true, true), (true, false)] {
            let mut state = Gesture::default();
            assert!(!tap(&mut state, FIRST, first, 0));
            assert!(tap(&mut state, FIRST, second, 400));
            for t in [500, 600, 900, 1000] {
                assert!(!tap(&mut state, FIRST, first, t));
            }
            assert!(!tap(&mut state, FIRST, first, 1550));
            assert!(tap(&mut state, FIRST, first, 1650));
        }
    }

    #[test]
    fn rejects_long_hold_overlapping_keys_and_incomplete_taps() {
        let mut state = Gesture::default();
        assert!(!state.shift(FIRST, false, false, 0, true));
        assert!(!state.shift(FIRST, false, true, 251, true));
        assert!(!tap(&mut state, FIRST, false, 300));
        assert!(!state.shift(FIRST, false, false, 400, true));
        assert!(!state.shift(FIRST, true, false, 450, true));
        assert!(!state.shift(FIRST, false, true, 460, true));
        assert!(!state.shift(FIRST, true, true, 470, true));
        assert!(!tap(&mut state, FIRST, true, 510));
        assert!(!state.shift(FIRST, false, false, 600, true));
        assert!(!state.shift(FIRST, false, false, 615, true));
        assert!(!state.shift(FIRST, false, true, 630, true));
        assert!(!tap(&mut state, FIRST, false, 680));
    }

    #[test]
    fn interruption_timeout_and_target_change_do_not_trigger_search() {
        let mut state = Gesture::default();
        assert!(!tap(&mut state, FIRST, false, 0));
        state.cancel();
        assert!(!tap(&mut state, FIRST, true, 100));
        assert!(!tap(&mut state, SECOND, true, 200));
        assert!(!tap(&mut state, SECOND, false, 601));
        assert!(!state.shift(SECOND, true, false, 700, true));
        assert!(!state.shift(FIRST, true, true, 750, true));
        assert!(!tap(&mut state, FIRST, true, 800));
    }

    #[test]
    fn message_clock_wrap_does_not_lose_a_short_tap() {
        let mut state = Gesture::default();
        assert!(!tap(&mut state, FIRST, true, u32::MAX - 20));
        assert!(tap(&mut state, FIRST, false, 100));
    }
}
