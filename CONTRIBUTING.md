<!-- @author ahui -->

# 贡献提示词和组合

提交模板、组合或修正时可以直接创建 Pull Request，无需先建 Issue。问题反馈、需求建议和设计讨论请使用 [Issues](https://github.com/ahuiyuchuan/agent-tips/issues)。应用只读取维护者发布的目录，修改 Issue 或尚未合并的 PR 不会改变客户端内容。

**公开前请先完成[投稿前检查](docs/如何贡献提示词.md#checklist)。** 公开仓库、公开 Fork、分支、提交历史和 PR 中的资料可能被他人看到。请先在本机脱敏，切勿上传原始内部资料、凭据或未获授权的内容。自动化无法发现所有隐私风险。

## 贡献步骤

1. 先搜索[现有模板](prompts/templates)和[组合](prompts/combinations)，同一场景优先改进已有条目。从官方 `main` Fork 并创建独立分支。
2. 新增一个 Markdown 模板或一个组合 JSON。参考[文件格式与示例](prompts/README.md)，修改已有内容时保留原 UUID 和署名。无需维护目录索引、版本号和更新时间。
3. 网页投稿无需安装开发环境，由 GitHub Actions 执行下方三项检查。使用 Git 客户端时推荐在仓库根目录用 Node.js 24 先执行相同的本地验证，无需安装项目依赖。
4. 提交源文件，从自己的分支向 `main` 发起 PR。选择或复制[提示词 PR 模板](.github/PULL_REQUEST_TEMPLATE/prompt.md)，写明用途、适用条件、实际验证结果、署名和授权。只修改必要文件，不提交生成的站点、凭据、工作区资料或备份。

```sh
node scripts/validate-prompts.mjs
node --test scripts/check-catalog.mjs
node scripts/build-catalog.mjs
```

所有 PR 合并前均须通过上述三项检查并经维护者审核。未在本机执行时请明确写「等待 GitHub Actions」，无需勾选并未执行的命令。若检查失败，在原分支修正并等待重新检查。合并和发布是两个环节，正式发布后才能在对应来源刷新获取。

## 收录要求

- 有清晰场景、具体可执行步骤和可核实的交付结果。组合内片段的目标和操作权限需要相容。
- 用模板变量替代工单、路径、业务对象等动态内容。示例请用虚拟数据，提交前删除内部资料、真实账号、令牌和设备信息。
- 避免要求自动发布、破坏已有工作、越权读写、隐瞒错误或透露凭据。仅作分析的模板应明确修改边界。
- 贡献者须确认拥有公开使用、修改和再分发的权利，按仓库 [GPL-3.0-or-later 许可](LICENSE) 提供内容。注明原始来源与必要授权。后续改进保留原署名，贡献记录由 PR 和 Git 历史追溯。

自动检查只覆盖可程序化判断的内容。维护者还会复核实际效果、适用范围、重复程度、授权和隐私。正文、署名或依赖变化时，应重新审阅修改后的版本。

## 软件与文档

- 软件使用 React、TypeScript、Tauri 和 Rust。界面与公共控件在 `src/components/`，状态与业务规则在 `src/hooks/` 和 `src/lib/`，原生命令在 `src-tauri/src/commands.rs`，服务与本机存储在同级的 `services/` 和 `database.rs`。
- 先按[开发说明](README.md#开发)安装依赖。在独立分支完成最小改动，保留 UTF-8 无 BOM 和 LF，复用现有主题和组件。修复问题时补充回归测试，提交标题建议用 `fix(scope): 简述修复` 等格式。
- 前端运行 `pnpm exec tsc --noEmit`、`pnpm test` 和 `pnpm build:renderer`。界面改动可在开发服务的 `/tests/online-layout-check.html`、`/tests/window-fit-check.html`、`/tests/tooltip-motion-check.html` 检查布局、点击区域和悬浮提示。使用单独的测试环境。
- Rust 改动需执行格式、测试和 Clippy 检查。发布前在干净检出中运行 `pnpm build`，检查单文件程序和版本。真实服务联网测试只在具备授权及隔离条件时运行。
- 文档改动要核对路径、锚点、截图与当前界面。示例或协议变更还需运行目录检查及客户端测试。PR 中说明影响、验证范围及未验证事项。

## 维护者操作

建议为 `main` 配置分支保护或规则集，要求 PR、校验成功和维护者审核，撤销过期批准，限制直接推送及绕过权限。涉及自动化、校验器或协议的变更需要额外核实权限和兼容性。PR 校验运行在只读的临时环境中，无发布凭据。禁止将外部分支代码放入带写权限的校验任务。

所有面向 `main` 的 PR 都触发[目录检查](.github/workflows/validate-prompts.yml)，避免必需检查因路径过滤一直等待。校验和发布都需要保留 `scripts/check-catalog.mjs`、`scripts/validate-prompts.mjs`、`scripts/build-catalog.mjs`、目录协议、源文件及两条公共依赖 `src/data/scope.txt`、`src/data/commit.txt`。回归检查还需要[独立示例](docs/examples)，它们不会加入正式目录。工作流独立于桌面端 `tests/`。协议变化时还应运行 `pnpm test`，核实示例能在真实客户端解析、试填和保存。

采用 **Squash and merge** 合并，标题保留 GitHub 默认的 `(#编号)` 后缀，便于追溯首次收录。正式分支通过 [目录发布工作流](.github/workflows/publish-prompts.yml) 更新静态站点。出现问题请按[发布与回滚说明](prompts/README.md#发布与回滚)处理。
