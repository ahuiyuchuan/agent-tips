//! Agent Tips 桌面入口。单实例确保再次启动时可直接回到未复制的草稿。
//! @author ahui
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod database;
mod services;
mod startup;
mod window_fit;
use tauri::Manager;

/// 数据目录由应用标识隔离，启动失败时保留原数据库，不用空库覆盖用户内容。
fn main() {
    #[cfg(windows)]
    if !startup::runtime_available() {
        std::process::exit(1);
    }

    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                window_fit::fit(&window, false);
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        // 只在主窗口真正销毁后兜底停止。关闭确认被用户取消时，保留已有设置和快捷键。
        .on_window_event(|window, event| {
            // 只在激活或 DPI 切换时收回不可见区域，不监听每次拖动或普通业务重绘。
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Focused(true)
                        | tauri::WindowEvent::ScaleFactorChanged { .. }
                )
            {
                if let Some(main) = window.app_handle().get_webview_window("main") {
                    window_fit::fit(&main, false);
                }
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(search) = window.try_state::<services::double_shift::DoubleShift>() {
                    search.stop();
                }
            }
        })
        .setup(|app| {
            // WebView2 的导航、打印等默认菜单不适用于桌面工作台。编辑和业务菜单由页面提供，
            // 只在窗口线程访问 COM 接口；前端仍拦截默认菜单以覆盖调试页和不支持该设置的运行环境。
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                window.with_webview(|webview| unsafe {
                    let _ = webview
                        .controller()
                        .CoreWebView2()
                        .and_then(|view| view.Settings())
                        .and_then(|settings| settings.SetAreDefaultContextMenusEnabled(false));
                })?;
            }
            app.manage(services::search_focus::SearchFocus::default());
            app.manage(services::double_shift::DoubleShift::default());
            app.manage(services::zentao::Connection::default());
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            // 在线来源单独延迟打开。即使缓存损坏，工作台的本地数据库仍可独立使用。
            app.manage(services::online::Online::new(dir.join("online-prompts.db")));
            app.manage(database::Library::open(dir.join("library.db"))?);
            if let Some(window) = app.get_webview_window("main") {
                window_fit::fit(&window, true);
                window.show()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            database::load_library,
            database::save_library,
            database::reset_library,
            services::online::online_settings,
            services::online::online_configure,
            services::online::online_save_source,
            services::online::online_delete_source,
            services::online::online_test_source,
            services::online::online_cancel_test,
            services::online::online_open,
            services::online::online_cache,
            services::online::online_refresh,
            services::online::online_accept,
            commands::zen_test,
            commands::zen_login,
            commands::zen_logout,
            commands::zen_list,
            commands::open_link,
            services::help::open_help,
            services::references::check_references,
            services::references::choose_references,
            services::references::open_reference,
            services::packages::read_package,
            services::packages::save_package,
            services::packages::safety_backup,
            services::search_focus::capture_search_focus,
            services::search_focus::restore_search_focus,
            services::double_shift::set_double_shift,
            commands::check_update
        ])
        .run(tauri::generate_context!());

    // Release 没有控制台，不能只 panic 而让用户看不到错误原因。
    // 数据库打开失败沿用原错误，不删除、重建或迁移用户原有数据。
    if let Err(error) = result {
        #[cfg(windows)]
        startup::show_error(&format!(
            "无法启动 Agent Tips。请检查用户数据目录访问权限及 Microsoft Edge WebView2 Runtime。\n\n错误信息：{error}"
        ));
        #[cfg(not(windows))]
        eprintln!("无法启动 Agent Tips：{error}");
        std::process::exit(1);
    }
}
