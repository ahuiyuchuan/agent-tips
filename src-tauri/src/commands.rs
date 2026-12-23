//! 只向本机主窗口提供固定用途的 IPC 命令，禁止前端发起任意带认证头的请求。
//! @author ahui
use crate::services::{
    shell, updates,
    zentao::{self, Connection, Login, Page, RememberedCredentials, Session},
};
use tauri::State;

/// 只对本机主窗口提供纯文本写入。返回 true 才可记为复制成功，不记录失败正文。
#[tauri::command]
pub fn write_clipboard_text(window: tauri::WebviewWindow, text: String) -> Result<bool, String> {
    #[cfg(windows)]
    {
        crate::services::clipboard::write(&window, &text)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, text);
        Err("请使用浏览器剪贴板".into())
    }
}

/// 不传认证信息，验证 v1 用户接口是否要求认证。
#[tauri::command]
pub async fn zen_test(server: String) -> Result<(), String> {
    zentao::test(&server).await
}
/// 校验账号并建立隔离会话，只返回账号显示信息与本地代号。
#[tauri::command]
pub async fn zen_login(state: State<'_, Connection>, input: Login) -> Result<Session, String> {
    state.login(input).await
}
/// 退出应用内登录并释放凭据、取消正在进行的读取。
#[tauri::command]
pub fn zen_logout(state: State<'_, Connection>) -> Result<(), String> {
    state.logout()
}
/// 退出当前禅道会话但保留用户已启用的 Windows 凭据记忆。
#[tauri::command]
pub fn zen_sign_out(state: State<'_, Connection>) -> Result<(), String> {
    state.sign_out()
}
/// 仅在记忆开关启用时由设置表单调用，按精确站点和绑定读取 Windows 凭据。
#[tauri::command]
pub fn zen_remembered_credentials(
    state: State<'_, Connection>,
    server: String,
    binding: Option<String>,
) -> Result<Option<RememberedCredentials>, String> {
    state.remembered_credentials(&server, binding.as_deref())
}
/// 关闭禅道凭据记忆但保留当前已认证会话。
#[tauri::command]
pub fn zen_forget_credentials(state: State<'_, Connection>) -> Result<(), String> {
    state.forget_credentials()
}
/// 页码从 1 开始，generation 必须匹配当前会话，避免旧窗口读取新账号数据。
#[tauri::command]
pub async fn zen_list(
    state: State<'_, Connection>,
    generation: u32,
    page: u32,
    pages: Option<u32>,
) -> Result<Page, String> {
    // 旧调用默认只取一页。刷新已加载范围时合并为一次请求。
    state.list(generation, page, pages.unwrap_or(1)).await
}
/// 未发布时返回空，访问错误单独提示，禁止将请求失败解释为已是最新版。
#[tauri::command]
pub async fn check_update() -> Result<Option<updates::Release>, String> {
    updates::check().await
}
/// 只允许访问固定项目页面，或通过当前会话和数字 ID 重新生成的详情 URL。
#[tauri::command]
pub async fn open_link(
    state: State<'_, Connection>,
    target: String,
    tag: Option<String>,
    id: Option<u64>,
    generation: Option<u32>,
) -> Result<(), String> {
    let url = match target.as_str() {
        "release" => updates::release_url(tag.as_deref().unwrap_or_default())?,
        "home" => updates::HOME.to_owned(),
        "issues" => format!("{}/issues", updates::HOME),
        "releases" | "latest" => format!(
            "{}/releases{}",
            updates::HOME,
            if target == "latest" { "/latest" } else { "" }
        ),
        "task" | "bug" => state.detail(
            generation.ok_or("未登录")?,
            &target,
            id.filter(|i| *i > 0).ok_or("编号错误")?,
        )?,
        _ => return Err("不支持的链接".into()),
    };
    shell::open_web(url).await
}
