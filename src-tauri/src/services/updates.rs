//! GitHub 只用于检查正式版本，下载由浏览器处理，不在本机静默执行外部文件。
//! @author ahui
use super::{client, request};
use semver::Version;
use serde::Serialize;
use serde_json::Value;

pub const HOME: &str = "https://github.com/ahuiyuchuan/agent-tips";
const API: &str = "https://api.github.com/repos/ahuiyuchuan/agent-tips/releases";

/// 正式版本摘要。tag 保留原始 v 前缀和构建号，只用它拼接固定仓库内的下载页面。
#[derive(Serialize)]
pub struct Release {
    pub version: String,
    pub tag: String,
    pub newer: bool,
    pub notes: String,
    pub published: String,
}

/// 标签也会用作网页路径段，必须在检查和点击下载两处使用相同规则。
fn stable_version(tag: &str) -> Result<Version, String> {
    if tag.len() > 128 {
        return Err("发布标签过长，请检查正式版本".into());
    }
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag))
        .map_err(|_| "发布标签不是有效的语义版本")?;
    if !version.pre.is_empty() {
        return Err("发布标签属于预发布版本，无法确认最新正式版".into());
    }
    Ok(version)
}

/// 比较语义版本，避免将 0.10 错误地排在 0.9 之前。构建号只用于展示和定位，不影响优先级。
fn parse(value: &Value, local: &str) -> Result<Release, String> {
    let tag = value["tag_name"].as_str().ok_or("发布记录缺少版本号")?;
    let version = stable_version(tag)?;
    let local = Version::parse(local).map_err(|_| "本地版本异常")?;
    Ok(Release {
        newer: version.cmp_precedence(&local).is_gt(),
        tag: tag.into(),
        version: version.to_string(),
        notes: value["body"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(16000)
            .collect(),
        published: value["published_at"]
            .as_str()
            .filter(|s| s.len() <= 64)
            .unwrap_or("")
            .into(),
    })
}

/// 对应已检测到的精确版本。只接受无路径分隔符的正式语义版本，域名及路径前缀完全由本机决定。
pub fn release_url(tag: &str) -> Result<String, String> {
    stable_version(tag)?;
    Ok(format!("{HOME}/releases/tag/{tag}"))
}

/// 两个端点共用错误分类。补查列表只用于确认仓库可访问，不把列表第一条猜作最新正式版。
/// 缺少必要发布状态时保留前端上次可靠的检查结果，不向用户推荐未经确认的版本。
fn resolve(code: u16, value: &Value, listing: bool) -> Result<Option<Release>, String> {
    match code {
        403 | 429 => Err("GitHub 限制访问，请稍后再试".into()),
        401 | 404 => Err("仓库不可访问，请核实仓库公开状态或网络".into()),
        200 if listing && value.is_array() => Ok(None),
        200 if listing => Err("无法识别 GitHub 发布列表，请稍后重试".into()),
        200 => match (value["draft"].as_bool(), value["prerelease"].as_bool()) {
            (Some(true), _) | (_, Some(true)) => Ok(None),
            (Some(false), Some(false)) => parse(value, env!("CARGO_PKG_VERSION")).map(Some),
            _ => Err("发布记录缺少有效的发布状态，请稍后重试".into()),
        },
        _ => Err(format!("GitHub 检查失败（HTTP {code}）")),
    }
}

/// 仅在 latest 不存在时检查公开列表，区分空仓库和无权限；不进行循环重试。
pub async fn check() -> Result<Option<Release>, String> {
    let http = client()?;
    let (status, json) = request(http.get(format!("{API}/latest"))).await?;
    match status.as_u16() {
        404 => {
            let (status, list) = request(http.get(format!("{API}?per_page=1"))).await?;
            resolve(status.as_u16(), &list, true)
        }
        code => resolve(code, &json, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 仅手动执行，检查 GitHub 返回的发布状态，不下载或安装产物。
    #[test]
    #[ignore]
    fn live_releases() {
        let release = tauri::async_runtime::block_on(check()).unwrap();
        println!("GitHub stable version: {:?}", release.map(|v| v.version));
    }

    #[test]
    fn stable_tags_only() {
        for invalid in [
            "v0.3.0/../x",
            "0.4.0-rc.1",
            "https://example.org",
            "0.2.0?token=x",
            "",
            "vv1.0.0",
            "test",
            "v1.10.0-beta.1",
            &format!("v1.0.0+{}", "a".repeat(128)),
        ] {
            assert!(release_url(invalid).is_err());
            assert!(parse(&json!({"tag_name":invalid}), "0.2.0").is_err());
        }
        for (local, tag, newer) in [
            ("0.3.0", "v1.0.0", true),
            ("1.0.0", "v1.0.0", false),
            ("1.0.0", "v1.0.1", true),
            ("0.1.0", "v0.3.0", true),
            ("0.2.0", "v0.3.0", true),
            ("0.3.0", "v0.3.0", false),
            ("0.2.0", "v0.2.1", true),
            ("0.9.0", "0.10.0", true),
            ("0.2.0-rc.2", "v0.2.0", true),
            ("0.2.0+1", "0.2.0+2", false),
            ("0.2.0", "v0.2.0", false),
            ("1.10.0", "v1.9.9", false),
        ] {
            let release = parse(&json!({"tag_name":tag}), local).unwrap();
            assert_eq!(release.newer, newer);
            assert_eq!(release.tag, tag);
            assert_eq!(
                release_url(&release.tag).unwrap(),
                format!("{HOME}/releases/tag/{tag}")
            );
        }
    }

    #[test]
    fn incomplete_releases_never_offer_a_download() {
        for hidden in [
            json!({"draft":true,"tag_name":"v1.0.0"}),
            json!({"prerelease":true,"tag_name":"v1.0.0"}),
        ] {
            assert!(resolve(200, &hidden, false).unwrap().is_none());
        }
        for malformed in [
            json!({"tag_name":"v1.0.0"}),
            json!({"draft":false,"prerelease":false}),
            json!({"tag_name":"v1.0.0","draft":"false","prerelease":false}),
            json!({"tag_name":"v1.0.0-rc.1","draft":false,"prerelease":false}),
        ] {
            assert!(resolve(200, &malformed, false).is_err());
        }
        // 正文和日期是可选展示字段，缺失时仍可以比较版本。链接只能由本机仓库和标签拼接。
        let mut item = json!({"draft":false,"prerelease":false,"tag_name":"v0.2.0+build","html_url":"https://example.org/"});
        let release = resolve(200, &item, false).unwrap().unwrap();
        assert_eq!(
            release_url(&release.tag).unwrap(),
            format!("{HOME}/releases/tag/v0.2.0+build")
        );
        assert!(release.notes.is_empty() && release.published.is_empty());
        item["body"] = json!("字".repeat(16001));
        assert_eq!(
            resolve(200, &item, false)
                .unwrap()
                .unwrap()
                .notes
                .chars()
                .count(),
            16000
        );
    }

    #[test]
    fn fallback_does_not_hide_rate_limits_or_permission_failures() {
        assert!(resolve(200, &json!([]), true).unwrap().is_none());
        assert!(resolve(200, &json!([{"prerelease":true}]), true)
            .unwrap()
            .is_none());
        assert!(resolve(200, &json!({}), true).is_err());
        for listing in [false, true] {
            for code in [403, 429] {
                assert_eq!(
                    resolve(code, &Value::Null, listing).err().unwrap(),
                    "GitHub 限制访问，请稍后再试"
                );
            }
            for code in [401, 404, 500] {
                let result = resolve(code, &json!({"message":"private content"}), listing);
                assert!(!result.err().unwrap().contains("private content"));
            }
        }
    }
}
