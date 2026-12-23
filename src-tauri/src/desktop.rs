//! 主窗口、系统托盘和启动首显。只有用户选择普通关闭时才尝试隐藏，退出走原有的编辑保护。
//! @author ahui
use crate::{
    services::{double_shift::DoubleShift, search_focus::SearchFocus},
    window_fit::{self, Memory},
};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow, WindowEvent,
};

const TRAY: &str = "agent-tips-main";
const NO_TRAY: &str = "系统托盘暂不可用，已保留主窗口。请重试或在通用设置中关闭托盘选项。";

/// 设备偏好和单次退出意图不随个人备份迁移。默认开启，空标记仅记录用户明确关闭，没有布尔值的第二份缓存。
pub struct Desktop {
    marker: PathBuf,
    ready: AtomicBool,
    exiting: AtomicBool,
}

impl Desktop {
    fn enabled(&self) -> Result<bool, String> {
        match fs::symlink_metadata(&self.marker) {
            Ok(meta) if meta.is_file() && meta.len() == 0 => Ok(false),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(true),
            _ => Err("无法核实关闭到托盘的偏好，请检查数据目录权限。".into()),
        }
    }
}

/// 单实例再次打开、托盘菜单与键盘搜索共享可见性规则。重新打开应用会取消旧搜索的焦点归还。
fn reveal(window: &WebviewWindow) {
    if let Some(focus) = window.try_state::<SearchFocus>() {
        focus.cancel();
    }
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    window_fit::fit(window);
    let _ = window.show();
    let _ = window.set_focus();
    let _ = window.emit("agent-tips:window-active", true);
}

/// 单实例插件只传参，不把第二个进程的参数当作命令、文件或链接执行。
/// 通过路径判断可能的多版本混用，只显示已知的运行版本，不显示个人目录。
pub fn reopen(app: &AppHandle, args: Vec<String>, _cwd: String) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if !app
        .try_state::<Desktop>()
        .is_some_and(|s| s.ready.load(Ordering::Acquire))
    {
        return;
    }
    reveal(&window);
    if let (Some(other), Ok(running)) = (args.first(), std::env::current_exe()) {
        if !running.to_string_lossy().eq_ignore_ascii_case(other) {
            let _ = window.emit(
                "agent-tips:window-warning",
                format!(
                    "已打开正在运行的 v{}。要使用另一份程序，请先完全退出当前实例。",
                    app.package_info().version
                ),
            );
        }
    }
}

/// 启动时始终还原正常尺寸。前端应用主题及密度后通知首显；异常时只兜底一次，不能重新弹出用户主动隐藏的窗口。
pub fn initialize(app: &AppHandle, dir: &Path) {
    let memory = Memory::load(dir);
    if let Some(window) = app.get_webview_window("main") {
        memory.prepare(&window);
        #[cfg(windows)]
        display_events::install(&window);
    }
    app.manage(memory);
    app.manage(Desktop {
        // 旧版只有启用标记，缺失时无法区分未设置和主动关闭。新旧偏好分开，便于回退。
        marker: dir.join("close-to-tray-disabled"),
        ready: AtomicBool::new(false),
        exiting: AtomicBool::new(false),
    });
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        if let Some(window) = handle.get_webview_window("main") {
            let _ = handle.run_on_main_thread(move || {
                let _ = first_show(&window);
            });
        }
    });
}

fn first_show(window: &WebviewWindow) -> Result<(), String> {
    let desktop = window.state::<Desktop>();
    if desktop.ready.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    let maximized = window.state::<Memory>().maximized();
    if maximized {
        let _ = window.maximize();
    }
    if window.show().is_err() {
        desktop.ready.store(false, Ordering::Release);
        return Err("无法显示主窗口，请重新打开程序。".into());
    }
    let _ = window.set_focus();
    if desktop.enabled()? {
        ensure_tray(window.app_handle())?;
    }
    Ok(())
}

/// WebView2 使用倍率，前端只传百分数。设置失败仍然显示主窗口，防止配置错误造成不可见进程。
#[tauri::command]
pub fn desktop_zoom(window: WebviewWindow, zoom: u16, show: bool) -> Result<(), String> {
    let result = if matches!(zoom, 90 | 100 | 110 | 125) {
        window
            .set_zoom(zoom as f64 / 100.)
            .map_err(|_| "无法应用窗口缩放，请更新 WebView2 后重试。".to_owned())
    } else {
        Err("不支持该缩放比例。".into())
    };
    if show {
        first_show(&window)?;
    }
    result
}

/// Windows 的图标创建可能先成功，稍后由 Explorer 注册。用 NIM_MODIFY 的实际结果判断能否隐藏。
/// 菜单事件仅在应用级注册一次，反复开关托盘不会积累退出和搜索回调。
fn ensure_tray(app: &AppHandle) -> Result<(), String> {
    let tray = if let Some(existing) = app.tray_by_id(TRAY) {
        existing
    } else {
        let make = || -> tauri::Result<_> {
            let open = MenuItem::with_id(app, "main-open", "打开 Agent Tips", true, None::<&str>)?;
            let search = MenuItem::with_id(app, "main-search", "全局搜索", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let exit = MenuItem::with_id(app, "main-exit", "退出 Agent Tips", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &search, &separator, &exit])?;
            let mut builder = TrayIconBuilder::with_id(TRAY)
                .tooltip("Agent Tips")
                .menu(&menu)
                .show_menu_on_left_click(false);
            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone());
            }
            builder
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            reveal(&window);
                        }
                    }
                })
                .build(app)
        };
        make().map_err(|_| NO_TRAY)?
    };
    tray.set_tooltip(Some("Agent Tips"))
        .map_err(|_| NO_TRAY.into())
}

/// 菜单退出仍发出普通窗口关闭请求。一次性标志仅让本次请求跳过隐藏，编辑器与工作台保护继续生效。
pub fn menu(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    match event.id().as_ref() {
        "main-open" => reveal(&window),
        "main-search" => {
            reveal(&window);
            let _ = window.emit("agent-tips:tray-search", ());
        }
        "main-exit" => {
            if desktop.exiting.swap(true, Ordering::AcqRel) {
                return;
            }
            // 先由工作台判断是否需要用户处理，允许直接退出时避免隐藏窗口闪现。
            if window.close().is_err() {
                desktop.exiting.store(false, Ordering::Release);
                desktop_reveal_close(window.clone());
                let _ = window.emit("agent-tips:window-warning", "无法退出，请重试。");
            }
        }
        _ => {}
    }
}

/// 只有用户主动关闭才写标记。创建图标失败或偏好写入失败时保持原有状态。
#[tauri::command]
pub fn tray_preference(
    window: WebviewWindow,
    enabled: Option<bool>,
    factory: Option<bool>,
) -> Result<bool, String> {
    let state = window.state::<Desktop>();
    let before = state.enabled()?;
    let Some(enabled) = enabled else {
        return Ok(before);
    };
    let app = window.app_handle();
    if enabled {
        if let Err(e) = ensure_tray(app) {
            if !before {
                app.remove_tray_by_id(TRAY);
            }
            return Err(e);
        }
        if !before && fs::remove_file(&state.marker).is_err() {
            app.remove_tray_by_id(TRAY);
            return Err("无法保存托盘设置，请检查数据目录权限。".into());
        }
    } else {
        if !window.is_visible().unwrap_or(false) {
            reveal(&window);
            if !window.is_visible().unwrap_or(false) {
                return Err("请先打开主窗口后再关闭托盘。".into());
            }
        }
        if before {
            fs::File::create_new(&state.marker)
                .map_err(|_| "无法关闭托盘设置，请检查数据目录权限。")?;
        }
        app.remove_tray_by_id(TRAY);
    }
    // 恢复窗口几何与托盘开关相互独立，出厂恢复启用托盘后也要清理位置。
    if factory == Some(true) {
        window.state::<Memory>().clear()?;
    }
    state.enabled()
}

/// 搜索复制成功时和用户主动关闭时均先确认托盘实际可用。隐藏后不销毁任何业务页面。
pub fn try_hide(window: &WebviewWindow) -> Result<bool, String> {
    match window.state::<Desktop>().enabled() {
        Ok(true) => {}
        Ok(false) => return Ok(false),
        Err(message) => {
            // 偏好损坏不能造成无法关闭的窗口。按退出流程继续检查所有未保存内容。
            let _ = window.emit("agent-tips:window-warning", message);
            return Ok(false);
        }
    }
    ensure_tray(window.app_handle())?;
    let memory = window.state::<Memory>();
    memory.remember(window);
    memory.flush(window.app_handle());
    window.state::<SearchFocus>().cancel();
    window.hide().map_err(|_| "无法隐藏窗口，请重试。")?;
    let _ = window.emit("agent-tips:window-active", false);
    Ok(true)
}

/// Windows 修改任务栏工作区或拔出副屏时，窗口可能没有失焦，也可能没有改变 DPI。
/// 只订阅当前主窗口的系统通知，不轮询显示器。注册失败仍保留首显、激活和 DPI 事件的兜底适配。
#[cfg(windows)]
mod display_events {
    use super::*;
    use std::cell::RefCell;
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                SPI_SETWORKAREA, WM_DISPLAYCHANGE, WM_NCDESTROY, WM_QUERYENDSESSION,
                WM_SETTINGCHANGE,
            },
        },
    };

    thread_local! {
        // 回调与安装都运行在创建窗口的线程。没有跨线程的裸指针，窗口销毁时释放应用引用。
        static OWNER:RefCell<Option<AppHandle>>=const {RefCell::new(None)};
    }

    pub(super) fn install(window: &WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        // SAFETY: 仅为自己的主窗口安装，函数指针在整个进程有效，未传递用户数据指针。
        if unsafe { SetWindowSubclass(hwnd, Some(message), 1, 0) }.as_bool() {
            OWNER.with(|owner| owner.replace(Some(window.app_handle().clone())));
        }
    }

    unsafe extern "system" fn message(
        hwnd: HWND,
        msg: u32,
        w: WPARAM,
        l: LPARAM,
        id: usize,
        _: usize,
    ) -> LRESULT {
        if msg == WM_NCDESTROY {
            // SAFETY: 与安装时的窗口、函数和标识完全相同；不接管其他子类处理器。
            unsafe {
                let _ = RemoveWindowSubclass(hwnd, Some(message), id);
            }
            let _ = OWNER.try_with(RefCell::take);
        } else if msg == WM_DISPLAYCHANGE
            || (msg == WM_SETTINGCHANGE && w.0 == SPI_SETWORKAREA.0 as usize)
            || msg == WM_QUERYENDSESSION
        {
            if let Ok(Some(app)) = OWNER.try_with(|owner| owner.borrow().clone()) {
                if msg == WM_QUERYENDSESSION {
                    // 不拦截注销或关机。仅同步保存已知有效矩形，不在系统回调里等待网络、弹窗或前端。
                    if let Some(memory) = app.try_state::<Memory>() {
                        memory.flush(&app);
                    }
                } else {
                    // 等待当前同步广播返回后再进入窗口事件循环，避免嵌套修改正在切换的几何状态。
                    tauri::async_runtime::spawn(async move {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = app.run_on_main_thread(move || {
                                if window.is_visible().unwrap_or(false) {
                                    window_fit::fit(&window);
                                }
                            });
                        }
                    });
                }
            }
        }
        // SAFETY: 无条件原样转发，不改变系统默认的显示、注销和销毁流程。
        unsafe { DefSubclassProc(hwnd, msg, w, l) }
    }
}

/// 退出受阻时显示原窗口及其最上层确认框。可见窗口也可能被遮挡，系统拒绝前置时请求任务栏提醒。
#[tauri::command]
pub fn desktop_reveal_close(window: WebviewWindow) {
    reveal(&window);
    if !window.is_focused().unwrap_or(false) {
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
}

/// 返回 true 时前端必须阻止销毁。托盘异常也不能静默销毁编辑内容。
#[tauri::command]
pub fn desktop_close(window: WebviewWindow) -> Result<bool, String> {
    if window
        .state::<Desktop>()
        .exiting
        .swap(false, Ordering::AcqRel)
    {
        return Ok(false);
    }
    try_hide(&window)
}

/// 只监听主窗口，首次设置尺寸和销毁阶段的临时值不落盘。
pub fn window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let Some(memory) = window.try_state::<Memory>() else {
        return;
    };
    if matches!(event, WindowEvent::Destroyed) {
        memory.flush(window.app_handle());
        if let Some(search) = window.try_state::<DoubleShift>() {
            search.stop();
        }
        window.app_handle().remove_tray_by_id(TRAY);
        return;
    }
    if !window
        .try_state::<Desktop>()
        .is_some_and(|s| s.ready.load(Ordering::Acquire))
    {
        return;
    }
    let Some(main) = window.app_handle().get_webview_window("main") else {
        return;
    };
    match event {
        WindowEvent::CloseRequested { .. } => {
            memory.remember(&main);
            memory.flush(window.app_handle());
        }
        WindowEvent::Focused(true) | WindowEvent::ScaleFactorChanged { .. } => {
            window_fit::fit(&main);
            memory.remember(&main);
            if main.is_visible().unwrap_or(false) {
                let _ = main.emit("agent-tips:window-active", true);
            }
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            memory.remember(&main);
            if matches!(event, WindowEvent::Resized(_)) && main.is_minimized().unwrap_or(false) {
                let _ = main.emit("agent-tips:window-active", false);
            }
        }
        _ => {}
    }
}

/// 只用独立临时标记验证初始、显式关闭、重新开启以及格式异常。
#[test]
fn tray_default_and_explicit_opt_out() {
    let state = Desktop {
        marker: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
        ready: AtomicBool::new(false),
        exiting: AtomicBool::new(false),
    };
    assert!(state.enabled().unwrap());
    fs::File::create_new(&state.marker).unwrap();
    assert!(!state.enabled().unwrap());
    fs::write(&state.marker, b"invalid").unwrap();
    assert!(state.enabled().is_err());
    fs::remove_file(&state.marker).unwrap();
    assert!(state.enabled().unwrap());
}
