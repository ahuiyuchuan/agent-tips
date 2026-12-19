//! 当前用户的开机启动。只认本应用标识和写入时的完整命令格式，不修改 Windows 的禁用记录。
//! 便携版可能被移动，读取时比较登记和当前进程路径，修复必须由用户主动选择。
//! @author ahui
use serde::Serialize;
use tauri::AppHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Registration {
    Off,
    Enabled,
    Moved,
    Disabled,
    Blocked,
}

/// 末尾标识区分本应用的登记与用户自行设置的同名命令。没有隐藏或最小化参数。
#[cfg(any(windows, test))]
fn command(exe: &str) -> String {
    format!("\"{exe}\" --agent-tips-launch")
}

#[cfg(any(windows, test))]
fn classify(entry: Option<&str>, expected: &str, allowed: bool) -> Result<Registration, String> {
    let Some(entry) = entry else {
        return Ok(if allowed {
            Registration::Off
        } else {
            Registration::Blocked
        });
    };
    let ours = entry
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix("\" --agent-tips-launch"))
        .is_some_and(|path| !path.contains('"') && path.to_ascii_lowercase().ends_with(".exe"));
    if !ours {
        return Err("检测到无法识别的同名启动项，未修改。请在 Windows 中核对。".into());
    }
    Ok(if !allowed {
        Registration::Disabled
    } else if expected.eq_ignore_ascii_case(entry) {
        Registration::Enabled
    } else {
        Registration::Moved
    })
}

#[cfg(windows)]
mod native {
    use super::*;
    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::{Foundation::ERROR_FILE_NOT_FOUND, System::Registry::*},
    };

    const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    const APPROVED: PCWSTR =
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run");
    const READ_FAILED: &str = "无法读取 Windows 启动项，请检查当前用户的权限。";

    /// 只查一个当前用户值，禁止枚举其他开机项。超过上限、格式异常、无权限都拒绝修改。
    fn read(
        key: PCWSTR,
        name: &HSTRING,
        kind: REG_ROUTINE_FLAGS,
    ) -> Result<Option<Vec<u16>>, String> {
        let mut buf = vec![0_u16; 4096];
        let mut len = (buf.len() * 2) as u32;
        // SAFETY: 同步调用，缓冲区按字节传入容量，返回后只访问系统声明的范围。
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                name,
                kind,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut len),
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        status.ok().map_err(|_| READ_FAILED)?;
        if len == 0 || !len.is_multiple_of(2) {
            return Err(READ_FAILED.into());
        }
        buf.truncate(len as usize / 2);
        Ok(Some(buf))
    }

    pub fn registration(app: &AppHandle, change: Option<bool>) -> Result<Registration, String> {
        let name = HSTRING::from(app.config().identifier.as_str());
        let path = std::env::current_exe().map_err(|_| "无法确定当前程序的位置")?;
        let expected = command(path.to_str().ok_or("当前路径不能登记为启动项")?);
        apply(RUN, APPROVED, &name, &expected, change)
    }

    /// 实际命令只能使用上方固定的当前用户键和进程路径。测试传入独立的非启动键以核对读写协议。
    fn apply(
        run: PCWSTR,
        approved: PCWSTR,
        name: &HSTRING,
        expected: &str,
        change: Option<bool>,
    ) -> Result<Registration, String> {
        let query = || {
            let entry = read(run, name, RRF_RT_REG_SZ)?
                .map(|mut words| {
                    if words.pop() != Some(0) || words.contains(&0) {
                        return Err(READ_FAILED);
                    }
                    String::from_utf16(&words).map_err(|_| READ_FAILED)
                })
                .transpose()?;
            // 任务管理器的用户禁用记录独立于 Run。只识别已知启用标志，未知值也不擅自改回。
            let allowed = read(approved, name, RRF_RT_REG_BINARY)?
                .is_none_or(|words| matches!(words.first(), Some(2 | 6)));
            classify(entry.as_deref(), expected, allowed)
        };
        let before = query()?;
        let Some(enabled) = change else {
            return Ok(before);
        };
        if enabled && matches!(before, Registration::Disabled | Registration::Blocked) {
            return Err("Windows 已停用此启动项，请在任务管理器的启动应用中核对。".into());
        }
        let status = if enabled {
            if before == Registration::Enabled {
                return Ok(before);
            }
            // Windows Run 支持的命令行最多 260 个字符。不能写入一个会被截断的路径。
            let words: Vec<u16> = expected.encode_utf16().chain([0]).collect();
            if words.len() > 260 {
                return Err("路径过长，请将程序移至较短的路径后再开启。".into());
            }
            // SAFETY: 字符串含 NUL，按 UTF-16 实际字节数传入，写入范围仅本应用标识。
            unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    run,
                    name,
                    REG_SZ.0,
                    Some(words.as_ptr().cast()),
                    (words.len() * 2) as u32,
                )
            }
        } else {
            if matches!(before, Registration::Off | Registration::Blocked) {
                return Ok(before);
            }
            // SAFETY: 删除前已验证命令属于本应用，保留同键的其他值和系统的禁用记录。
            unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, run, name) }
        };
        status
            .ok()
            .map_err(|_| "无法修改开机启动项，请检查 Windows 权限和系统策略。")?;
        let after = query()?;
        if (enabled && after != Registration::Enabled)
            || (!enabled && !matches!(after, Registration::Off | Registration::Blocked))
        {
            return Err("Windows 未应用启动项修改，请在任务管理器中核对。".into());
        }
        Ok(after)
    }

    /// 显式运行的 Windows 协议测试。临时键只有随机名称，无可执行文件，绝不接触实际开机目录。
    #[test]
    #[ignore = "写入并删除两项隔离的非启动注册表键，仅在 Windows 本地验收时运行"]
    fn isolated_user_registration() {
        struct Keys([HSTRING; 2]);
        impl Drop for Keys {
            fn drop(&mut self) {
                for key in &self.0 {
                    // SAFETY: 路径由本测试新生成，仅删除该空子树的叶键，不操作其父级。
                    unsafe {
                        let _ = RegDeleteKeyW(HKEY_CURRENT_USER, key);
                    }
                }
            }
        }
        let keys = Keys(std::array::from_fn(|_| {
            HSTRING::from(format!(r"Software\AgentTips-QA-{}", uuid::Uuid::new_v4()))
        }));
        let [run, approval] = &keys.0;
        let name = HSTRING::from("App");
        let first = command(r"C:\测试环境\原位置.exe");
        let moved = command(r"D:\模拟 位置\AgentTips.exe");
        let update = |exe: &str, change| {
            apply(
                PCWSTR(run.as_ptr()),
                PCWSTR(approval.as_ptr()),
                &name,
                exe,
                change,
            )
        };
        assert_eq!(update(&first, None).unwrap(), Registration::Off);
        assert_eq!(update(&first, Some(true)).unwrap(), Registration::Enabled);
        assert_eq!(update(&moved, None).unwrap(), Registration::Moved);
        assert_eq!(update(&moved, Some(true)).unwrap(), Registration::Enabled);
        let disabled = [3_u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        // SAFETY: 只在第二个隔离键写入模拟禁用状态；已知长度的常量在同步返回前有效。
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                approval,
                &name,
                REG_BINARY.0,
                Some(disabled.as_ptr().cast()),
                disabled.len() as u32,
            )
            .ok()
            .unwrap();
        }
        assert_eq!(update(&moved, None).unwrap(), Registration::Disabled);
        assert!(update(&moved, Some(true)).is_err());
        assert_eq!(update(&moved, Some(false)).unwrap(), Registration::Blocked);
        let check = keys.0.clone();
        drop(keys);
        for key in check {
            assert!(read(PCWSTR(key.as_ptr()), &name, RRF_RT_ANY)
                .unwrap()
                .is_none());
        }
    }
}

/// 状态始终从系统读取，不将当前机器的启动路径混入个人数据或导出的设置。
#[tauri::command]
pub fn auto_launch(app: AppHandle, enabled: Option<bool>) -> Result<Registration, String> {
    #[cfg(windows)]
    {
        native::registration(&app, enabled)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, enabled);
        Err("仅 Windows 支持开机自动启动。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_user_registration_is_explicit_and_path_aware() {
        let current = command(r"C:\应用 目录\AgentTips.exe");
        assert_eq!(
            current,
            r#""C:\应用 目录\AgentTips.exe" --agent-tips-launch"#
        );
        assert_eq!(classify(None, &current, true).unwrap(), Registration::Off);
        assert_eq!(
            classify(Some(&current), &current, true).unwrap(),
            Registration::Enabled
        );
        assert_eq!(
            classify(Some(&command(r"D:\其他目录\旧版.exe")), &current, true).unwrap(),
            Registration::Moved
        );
        assert_eq!(
            classify(Some(&current), &current, false).unwrap(),
            Registration::Disabled
        );
        assert_eq!(
            classify(None, &current, false).unwrap(),
            Registration::Blocked
        );
        for foreign in [
            r"C:\other.exe",
            r#""C:\other.exe" --something"#,
            r#""C:\first.exe" "C:\second.exe" --agent-tips-launch"#,
        ] {
            assert!(classify(Some(foreign), &current, true).is_err());
        }
    }
}
