//! GitHub 仅用于用户主动检查稳定版，下载由浏览器处理，不在本机静默执行外部文件。
//! @author ahui
use super::{client, request};
use semver::Version;
use serde::Serialize;
use serde_json::Value;
pub const HOME: &str = "https://github.com/ahuiyuchuan/agent-tips";
const API: &str = "https://api.github.com/repos/ahuiyuchuan/agent-tips/releases";
#[derive(Serialize)]
pub struct Release {
    pub version: String,
    pub newer: bool,
    pub notes: String,
    pub published: String,
}

/// 比较语义版本，避免将 0.10 错误地排在 0.9 之前。忽略构建号，拒绝非版本标签。
fn parse(value: &Value) -> Result<Release, String> {
    let tag = value["tag_name"].as_str().ok_or("发布记录缺少版本号")?;
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag))
        .map_err(|_| "发布标签不是有效的语义版本")?;
    let local = Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| "本地版本异常")?;
    Ok(Release {
        newer: version.cmp_precedence(&local).is_gt() && version.pre.is_empty(),
        version: version.to_string(),
        notes: value["body"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(16000)
            .collect(),
        published: value["published_at"].as_str().unwrap_or("").into(),
    })
}
/// 仅在 latest 不存在时检查公开列表，区分空仓库和无权限；不进行循环重试。
pub async fn check() -> Result<Option<Release>, String> {
    let http = client()?;
    let (status, json) = request(http.get(format!("{API}/latest"))).await?;
    match status.as_u16() {
        200 if json["draft"] == true || json["prerelease"] == true => Ok(None),
        200 => parse(&json).map(Some),
        404 => {
            let (status, list) = request(http.get(format!("{API}?per_page=1"))).await?;
            if status.is_success() && list.is_array() {
                Ok(None)
            } else {
                Err("仓库不可访问，请核实仓库公开状态或网络".into())
            }
        }
        403 | 429 => Err("GitHub 限制访问，请稍后再试".into()),
        _ => Err(format!("GitHub 检查失败（HTTP {status}）")),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    /// 仅手动执行，检查 GitHub 返回的发布状态，不下载或安装产物。
    #[test]
    #[ignore]
    fn live_releases() {
        let release = tauri::async_runtime::block_on(check()).unwrap();
        println!("GitHub stable version: {:?}", release.map(|v| v.version));
    }
    #[test]
    fn stable_tags_only() {
        assert!(
            parse(&serde_json::json!({"tag_name":"v1.10.0"}))
                .unwrap()
                .newer
        );
        assert!(
            !parse(&serde_json::json!({"tag_name":"v1.10.0-beta.1"}))
                .unwrap()
                .newer
        );
        assert!(parse(&serde_json::json!({"tag_name":"test"})).is_err());
        assert!(parse(&serde_json::json!({"tag_name":"vv1.0.0"})).is_err());
        assert!(
            !parse(&serde_json::json!({"tag_name":env!("CARGO_PKG_VERSION")}))
                .unwrap()
                .newer
        );
    }
}
