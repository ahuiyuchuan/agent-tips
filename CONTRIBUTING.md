<!-- @author ahui -->

# Agent Tips 贡献指南

欢迎改进提示词、常用组合、桌面应用和使用文档。请选择适合你的参与方式。

- **分享提示词或组合**。按[网页投稿教程](docs/如何贡献提示词.md#web)提交 Pull Request（PR），无需先建 Issue 或安装开发环境。
- **反馈问题或建议**。在 [Issues](https://github.com/ahuiyuchuan/agent-tips/issues) 说明使用场景、实际表现和期望结果。软件问题请附版本、系统环境和脱敏的复现步骤。
- **改进软件与文档**。参阅[开发与验证说明](#软件与文档)和[提交规范](#提交规范)。一次 PR 聚焦一个问题，说明对现有行为的影响。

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

- 软件使用 React、TypeScript、Tauri 和 Rust。界面与公共控件在 `src/components/`，状态与业务规则在 `src/hooks/` 和 `src/lib/`。从 `src-tauri/src/main.rs` 核对命令注册。桌面能力在 `desktop.rs`、`window_fit.rs` 和 `auto_launch.rs`，业务服务与本机存储在同级的 `services/`、`database.rs` 和 `database/`。
- 在独立分支完成最小改动，保留 UTF-8 无 BOM 和 LF，复用现有主题和组件。修复问题时补充回归测试。
- 新增本机偏好时说明默认值、存储位置和三类重置的行为。改动快照或恢复流程时，请同步检查旧库、个人备份、双库恢复和降级路径。设备偏好和系统凭据不应随个人 JSON 转移。
- 文档改动要核对路径、锚点、截图与当前界面。将待发布的变化写入[更新日志](CHANGELOG.md#更新日志)，正式发布时填写实际日期并链接对应标签，保留正式版历史。版本摘要、默认值和用户教程需要同步维护。

### 提交前检查

在 Windows 的 PowerShell 7 中按[开发说明](README.md#开发)安装依赖，再从仓库根目录运行以下命令。先构建前端，确保 Rust 编译时可以找到前端资源。

```powershell
pnpm exec prettier --check src tests scripts/verify-windows-artifact.mjs "*.ts" "*.js" "*.json" index.html README.md CHANGELOG.md CONTRIBUTING.md
pnpm exec tsc --noEmit
pnpm test
pnpm build:renderer
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked --release --target x86_64-pc-windows-msvc
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --release --target x86_64-pc-windows-msvc --all-targets -- -D warnings
```

修改目录、示例或协议时，同时运行 `pnpm catalog:check`、`pnpm catalog:test`、`pnpm catalog:build` 并在客户端检查。GitHub 上的提示词工作流只检查目录相关内容。

### 桌面端验证

需要补测桌面功能时，请使用隔离的 Windows 账号或虚拟机和虚构数据。同一账号下更换 EXE 路径仍可能共用数据库和正在运行的实例。不要使用真实凭据、个人备份或生产工单。验证后退出测试进程并还原测试环境。

- **界面**。用 `pnpm dev:renderer` 启动预览，可在 `/tests/online-layout-check.html`、`/tests/window-fit-check.html`、`/tests/tooltip-motion-check.html` 检查布局、点击区域和悬浮提示。在前两个测试地址末尾加 `?desktop` 可交叉检查两种密度和四档应用等效缩放。再用 Windows WebView2 客户端交叉核对主题、密度、缩放、键盘和输入法。
- **分段复制**。给主提示词和附加片段填入相同文字，保留一项未填，分别检查实时和完整预览。仅复制完整片段时核对空行、缩进、变量和路径范围。独立任务说明和工单组也应可单独复制，手改后只读工单组仍保留入口。单段复制不应记入整套草稿、解除其他输入的放弃确认或改变整篇复制快捷键。
- **输入保护**。同编号任务和 Bug 分别勾选，解除其中一条，检查已选、关联与最终正文。让保存、复制、工单刷新和导入延迟返回，等待中继续编辑或返回，核对新输入、选区、焦点和写入次数。剪贴板已成功时补记历史不能再次复制。
- **连续操作**。用键盘和鼠标依次搜索、追加、拖动排序、切页、核对长预览和撤销。检查中文输入法选词、按键重复、菜单和弹窗逐层关闭。已有数据刷新前、中、后记录相同目标的位置、选择和滚动。分别核对首次加载、重试和失权。
- **启动与更新**。完全退出托盘进程，冷启动较低内部版本，不点击检查按钮，核对圆点、关于页和发布链接。启动检查失败后验证手动重试。使用同一份隔离数据先运行测试包，再运行新版正式包，确认测试包只列出先前正式版摘要，正式包首次显示升级摘要，再次启动不重复显示。
- **数据与隐私**。按[备份与恢复](docs/本机备份与恢复.md)检查旧副本、临时草稿、保护副本、清理范围和双库回滚。按[窗口与启动](docs/窗口与启动.md)检查托盘退出、自启路径、托盘搜索入口和应用内双击 `Shift`。分别验证系统剪贴板写入失败与历史保存失败。
- **备份和联网回归**。在空缓存且关闭自动刷新时，对比恢复页面、聚焦和手动刷新请求次数。分别恢复个人文件和双库副本，检查差异、取消与预览后换文件。保持详情打开并隐藏到托盘，验证已保存内容能备份，临时草稿不写入。用可控时钟验证占用、权限不足、退避、重启和关闭策略。分组记录不同规模历史列表的耗时与摘要读取量，确保同长度篡改仍会在恢复前被拒绝。
- **清理受阻**。在隔离目录保留可读但无法删除的旧副本，验证后续项目仍可轮换、实际占用与上限一致。分别检查全部只读、时间异常和最新副本过大。刷新、重启和手动创建不能掩盖问题，解除占用后重新检查不应删除文件。
- **内部命令兼容**。前后端随单文件一起构建。选择文件的 `read_package` 返回正文和原路径供确认前复读，取消返回空值。路径不写入偏好。双库预检 `backup_inspect` 返回恢复后的自动刷新偏好，个人副本该字段为空。`backup_create` 失败时返回脱敏提示和是否允许自动重试。成功时返回可空的副本标识和独立清理提醒。仅有新自动副本通过校验后才执行滚动清理。只读命令 `backup_check_cleanup` 按当前策略复核，停用时传空策略，正常返回空值，异常返回处理建议。设备仅另存待检查标记，调度记录无需改变业务数据库结构。

PR 中分别说明自动化、模拟响应、真实联网和桌面验证的结果及未覆盖项。真实服务联网测试只在具备授权及隔离条件时运行。

## 提交规范

提交和 PR 标题采用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/) 格式。用类型说明改动目的，括号内写实际模块，中文摘要描述具体变化。必要时在正文说明原因、兼容性、验证方式和回退注意事项。

```text
feat(prompts): 新增事务回滚时序复核模板
fix(backup): 跳过被占用的旧副本并保留清理提醒
docs(desktop): 补充移动程序后的开机启动说明
```

## 维护者操作

建议为 `main` 配置分支保护或规则集，要求 PR、校验成功和维护者审核，撤销过期批准，限制直接推送及绕过权限。涉及自动化、校验器或协议的变更需要额外核实权限和兼容性。PR 校验运行在只读的临时环境中，无发布凭据。禁止将外部分支代码放入带写权限的校验任务。

所有面向 `main` 的 PR 都触发[目录检查](.github/workflows/validate-prompts.yml)，避免必需检查因路径过滤一直等待。校验和发布都需要保留 `scripts/check-catalog.mjs`、`scripts/validate-prompts.mjs`、`scripts/build-catalog.mjs`、目录协议、源文件及两条公共依赖 `src/data/scope.txt`、`src/data/commit.txt`。回归检查还需要[独立示例](docs/examples)，它们不会加入正式目录。工作流独立于桌面端 `tests/`。协议变化时还应运行 `pnpm test`，核实示例能在真实客户端解析、试填和保存。

采用 **Squash and merge** 合并，标题保留 GitHub 默认的 `(#编号)` 后缀，便于追溯首次收录。正式分支通过 [目录发布工作流](.github/workflows/publish-prompts.yml) 更新静态站点。出现问题请按[发布与回滚说明](prompts/README.md#发布与回滚)处理。

### 发布 Windows 单文件版

1. 同步 `package.json`、`src-tauri/Cargo.toml` 和 `src-tauri/tauri.conf.json` 的应用版本，通过 Cargo 更新并核对锁文件。同步客户端「近期更新」、更新日志、README 版本徽章与发布链接。在最终提交的干净检出中运行 `pnpm install --frozen-lockfile` 和 `pnpm build`，核对 Windows x64 产物的名称、版本、依赖和 SHA-256。已有的桌面手测结果可直接沿用，无需在发布前重复运行最终 EXE。
2. 确认远端 `main` 包含已验证的提交，为该提交创建附注标签（例如 `v1.2.0`）。在 GitHub Release 草稿中上传 `AgentTips.exe`，写明主要变化、运行环境、数据保护、文件大小和校验值。正文开头用三条简短的无序列表项概括主要变化，方便「关于」页面提取摘要。
3. 公开稳定版后，从版本固定链接及 [Latest 入口](https://github.com/ahuiyuchuan/agent-tips/releases/latest/download/AgentTips.exe) 下载并比对 SHA-256，核对客户端检查更新的结果。已发布标签和二进制保持不变，需要修正程序时发布新版本。
