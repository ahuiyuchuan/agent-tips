//! Agent Tips 桌面入口。单实例确保再次启动时可直接回到未复制的草稿。
//! @author ahui
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod database;
mod services;
mod startup;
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
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        // 全局快捷键按用户设置显式启用；未授权的注册和注销命令不会暴露给前端。
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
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
            app.manage(services::zentao::Connection::default());
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(database::Library::open(dir.join("library.db"))?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            database::load_library,
            database::save_library,
            commands::zen_test,
            commands::zen_login,
            commands::zen_logout,
            commands::zen_list,
            commands::open_link,
            services::references::check_references,
            services::references::choose_references,
            services::references::open_reference,
            services::packages::read_package,
            services::packages::save_package,
            services::packages::safety_backup,
            services::search_focus::capture_search_focus,
            services::search_focus::restore_search_focus,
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
