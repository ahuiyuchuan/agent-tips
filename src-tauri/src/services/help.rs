//! 文档由 GitHub 维护。只允许用户主动打开以下固定页面，不接收地址、文件路径或表单数据。
//! @author ahui
use super::{shell, updates::HOME};

/// 所有跳转均为固定用途。章节名与文档的显式锚点同步检查，绝不反射用户输入。
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Topic {
    Setup,
    Contribute,
    Example,
    Address,
    Bearer,
    Gitlab,
    Token,
    Http,
    Format,
}

impl Topic {
    fn anchor(self) -> Option<&'static str> {
        match self {
            Self::Address => Some("address"),
            Self::Bearer => Some("bearer"),
            Self::Gitlab => Some("gitlab"),
            Self::Token => Some("token"),
            Self::Http => Some("http"),
            Self::Format => Some("format"),
            _ => None,
        }
    }

    /// 正式帮助固定到主分支。只选择允许的文件与锚点，中文路径交由 URL 库编码。
    fn url(self) -> url::Url {
        let path = match self {
            Self::Contribute => "如何贡献提示词.md",
            Self::Example => "examples/catalog.json",
            _ => "如何搭建自己的提示词库.md",
        };
        let mut url = url::Url::parse(&format!("{HOME}/blob/main/docs/{path}"))
            .expect("固定的项目文档地址应为合法 HTTPS 地址");
        url.set_fragment(self.anchor());
        url
    }
}

/// 仅向系统浏览器交付目标，无法启动时由调用方就地提示。此操作不读取或写入应用数据。
#[tauri::command]
pub async fn open_help(target: Topic) -> Result<(), String> {
    shell::open_web(target.url().into()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 核对正式地址和固定主题集合。只有测试目标才读取仓库里的文档。
    #[test]
    fn only_known_topics_and_existing_sections_open() {
        for bad in [
            "../test.html",
            "https://example.com",
            "http?x",
            "setup#http",
        ] {
            assert!(serde_json::from_value::<Topic>(bad.into()).is_err());
        }
        let setup = include_str!("../../../docs/如何搭建自己的提示词库.md");
        for key in [
            "setup",
            "contribute",
            "example",
            "address",
            "bearer",
            "gitlab",
            "token",
            "http",
            "format",
        ] {
            let topic: Topic = serde_json::from_value(key.into()).unwrap();
            let (path, anchor) = match key {
                "contribute" => ("如何贡献提示词.md", None),
                "example" => ("examples/catalog.json", None),
                "setup" => ("如何搭建自己的提示词库.md", None),
                _ => ("如何搭建自己的提示词库.md", Some(key)),
            };
            let url = topic.url();
            let mut expected = url::Url::parse(HOME).unwrap();
            expected.set_path(&format!("/ahuiyuchuan/agent-tips/blob/main/docs/{path}"));
            expected.set_fragment(anchor);
            assert_eq!(url, expected);
            assert!(url.as_str().is_ascii());
            if let Some(id) = anchor {
                assert!(setup.contains(&format!("id=\"{id}\"")));
            }
        }
    }
}
