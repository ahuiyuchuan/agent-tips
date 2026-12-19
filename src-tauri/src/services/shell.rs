//! 系统关联调用。网页只能来自后端已核对的 HTTP(S) 目标，文件须先通过本地路径和文件类型检查。
//! @author ahui
#[cfg(windows)]
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

/// 每个阻塞工作线程独立初始化和释放 COM，接口指针不会跨线程或跨 await 传递。
#[cfg(windows)]
pub(super) struct Apartment;
#[cfg(windows)]
impl Apartment {
    pub(super) fn start() -> Result<Self, String> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
            .ok()
            .map_err(|_| "无法初始化 Windows 系统服务")?;
        Ok(Self)
    }
}
#[cfg(windows)]
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

/// 仅限已建立 COM 作用域的后端调用方。交给系统解析协议或文档关联，不拼接命令行，也不把网址交给文件管理器。
#[cfg(windows)]
pub(super) fn open_association(target: &windows::core::HSTRING) -> Result<(), String> {
    use windows::Win32::UI::{
        Shell::{ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW},
        WindowsAndMessaging::SW_SHOWNORMAL,
    };
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: windows::core::w!("open"),
        lpFile: windows::core::PCWSTR(target.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // 目标字符串在整个调用期间有效。失败由界面统一提示，系统的安全校验仍然有效。
    unsafe { ShellExecuteExW(&mut info) }.map_err(|_| "无法打开，请检查系统默认应用".into())
}

/// 拒绝文件路径、非网页协议和自带认证信息的 URL。保留完整查询参数，尤其是禅道详情的多个 & 分隔参数。
fn web_url(input: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(input).map_err(|_| "无效的网页链接")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("仅支持 HTTP(S) 网页链接".into());
    }
    Ok(url)
}

/// 打开固定项目页、已确认的来源页面或当前登录站点的工单详情页。返回成功表示系统已接收请求，不代表网页已加载。
pub async fn open_web(input: String) -> Result<(), String> {
    let url = web_url(&input)?;
    // 系统关联解析可能阻塞。各入口先校验业务权限，再统一在工作线程内启动浏览器。
    tauri::async_runtime::spawn_blocking(move || launch_browser(url))
        .await
        .map_err(|_| "无法打开默认浏览器")?
}

fn launch_browser(url: url::Url) -> Result<(), String> {
    #[cfg(windows)]
    {
        let _apartment = Apartment::start()?;
        open_association(&windows::core::HSTRING::from(url.as_str()))
    }
    #[cfg(not(windows))]
    {
        let program = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(program)
            .arg(url.as_str())
            .spawn()
            .map(|_| ())
            .map_err(|_| "无法打开浏览器，请检查默认浏览器设置".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_targets_are_web_only() {
        let url = "https://example.invalid:8443/work/index.php?m=task&f=view&taskID=1";
        assert_eq!(web_url(url).unwrap().as_str(), url);
        for bad in [
            "file:///C:/demo.txt",
            "C:/docs/a.png",
            "https://user@example.invalid",
            "custom:run",
        ] {
            assert!(web_url(bad).is_err());
        }
    }
}
