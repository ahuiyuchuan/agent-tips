//! Agent Tips 桌面入口。单实例确保再次启动时可直接回到未复制的草稿。
//! @author ahui
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auto_launch;
mod commands;
mod database;
mod desktop;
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
        .plugin(tauri_plugin_single_instance::init(desktop::reopen))
        .on_window_event(desktop::window_event)
        .on_menu_event(desktop::menu)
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
            let Some(library) = startup::open_library(&dir) else {
                // 用户在启动错误界面主动退出，此时未建立工作台和用户编辑会话。
                app.handle().exit(1);
                return Ok(());
            };
            // 在线来源单独延迟打开。即使缓存损坏，工作台的本地数据库仍可独立使用。
            app.manage(services::online::Online::new(dir.join("online-prompts.db")));
            app.manage(library);
            desktop::initialize(app.handle(), &dir);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop::desktop_zoom,
            desktop::desktop_close,
            desktop::desktop_reveal_close,
            desktop::tray_preference,
            auto_launch::auto_launch,
            commands::write_clipboard_text,
            database::backups::backup_locations,
            database::backups::backup_open,
            database::backups::backup_list,
            database::backups::backup_check_cleanup,
            database::backups::backup_rename,
            database::backups::backup_delete,
            database::backups::backup_inspect,
            database::backups::backup_restore,
            database::backups::backup_create,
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
            commands::zen_sign_out,
            commands::zen_remembered_credentials,
            commands::zen_forget_credentials,
            commands::zen_list,
            commands::open_link,
            services::help::open_help,
            services::references::check_references,
            services::references::choose_materials,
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
    // 操作系统错误可能包含个人路径，不将原始堆栈和路径转发到界面。
    if result.is_err() {
        #[cfg(windows)]
        startup::show_error(
            "无法启动 Agent Tips。请检查用户数据目录访问权限及 Microsoft Edge WebView2 Runtime。",
        );
        #[cfg(not(windows))]
        eprintln!("无法启动 Agent Tips，请检查用户数据目录访问权限。");
        std::process::exit(1);
    }
}
