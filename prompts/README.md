<!-- @author ahui -->

# 在线提示词库

在「提示词库 → 在线提示词库」中选择来源，可以试填变量、使用或追加片段。需要长期复用时，再添加到本地提示词库或常用组合。更新在线目录不会改写已经保存到本地的内容。

**贡献内容**请先看[网页投稿教程](../docs/如何贡献提示词.md)和[贡献规范](../CONTRIBUTING.md)。投稿目标为 `main`，合并后由 GitHub Pages 发布[官方目录](https://ahuiyuchuan.github.io/agent-tips/prompts/catalog.json)。下面介绍如何维护 [Markdown 模板](templates) 和[组合 JSON](combinations)。客户端每次刷新只读取一份完整的 `catalog.json`，无需访问 Git 历史或逐条下载正文。

## 新增或修改模板

复制[一个已有模板](templates/01-api-contract.md)，放到 `prompts/templates/`。文件名使用小写英文字母、数字和连字符，主文件名最多 80 个字符。按文件名字典序生成推荐顺序。新增时可用 `node -p "crypto.randomUUID()"` 生成小写 UUID，修改和改名时保留原 ID。

```markdown
---
id: 6996bb7b-c1fc-433c-8479-5b77b5bbde20
name: 检查接口兼容性
category: 复核
description: 比较新旧接口的请求字段、响应结构及错误码。
tags:
  - 接口
  - 兼容性
author: demo
---

对照实际调用方和服务端实现，检查 {{检查范围}} 的兼容性。
旧版本：{{旧版本?}}

列出不兼容字段、受影响的调用位置和最小回归用例。
```

上例仅演示文件格式。请使用真实、可公开的贡献者署名和新 ID。模板头采用受限的纯文本格式，每行使用 `字段名: 值`，不解析 YAML 表达式、锚点、多行对象或脚本。标签也可以用一行 JSON 字符串数组，空标签写 `tags: []`。仅支持 UTF-8 无 BOM 与 LF 换行。

| 字段             | 约束                                                                  |
| ---------------- | --------------------------------------------------------------------- |
| `id`             | 提示词和组合共用唯一 UUID，跨版本保持稳定                             |
| `name`、`author` | 必填，各最多 80 个 UTF-16 单元                                        |
| `description`    | 必填，最多 300 个 UTF-16 单元，说明场景及预期结果                     |
| `category`       | 需求、Bug、文档、复核、规范之一                                       |
| `tags`           | 最多 12 个不重复的标签，每个最多 32 个 UTF-16 单元                    |
| `role`           | 模板可选，只有明确匹配已有工作台用途时填写，取值见[协议](schema.json) |
| 正文             | 非空，最多 50,000 个 UTF-16 单元，保留正文缩进及内部空行              |

使用 `{{名称}}` 表示必填、`{{名称?}}` 表示选填。同名变量共用输入。`{{补充需求}}` 始终选填，`{{禅道链接}}` 沿用工作台的工单规则。每条模板最多 256 处占位符，名称最多 80 个 UTF-16 单元。不要使用空名、嵌套括号、对象保留属性或多个问号。

## 新增或修改组合

只维护独立模板时可省略 `prompts/combinations/`，生成结果中的 `combinations` 为空数组。

参考[线上 Bug 定位与回归](combinations/01-bug-regression.json)，在 `prompts/combinations/` 中保存 JSON。包含 `id`、`name`、`description`、`category`、`tags`、`author` 和 `ids`。其中 `ids` 是按实际使用顺序排列的 1～100 个提示词 UUID。整套使用时第一项为主提示词。组合内的正文合计不超过 500,000 个 UTF-16 单元和 512 处变量。禁止重复、跨来源、嵌套组合或引用缺失内容。移除模板前应同步更新所有依赖它的组合。

构建脚本从 [范围控制](../src/data/scope.txt) 和 [提交检查](../src/data/commit.txt) 读取公共正文，分别使用 UUID `2595bab5-659d-453c-a28a-e3e65f1ac1a1` 和 `2fc042a8-8d77-4f33-a741-9bed03718e7a`。生成目录将其标为 `dependencyOnly: true`。它们可以脱离本地提示词库供组合使用，在独立条目列表中隐藏。

## 构建目录

在仓库根目录使用 Node.js 24 执行下列命令。脚本仅使用 Node.js 内置模块。

```sh
node scripts/validate-prompts.mjs
node --test scripts/check-catalog.mjs
node scripts/build-catalog.mjs
```

网页投稿由只读的 GitHub Actions 执行同样的三步检查。第一步校验源文件，第二步用临时目录检查异常输入与生成一致性，另需保留 [docs/examples](../docs/examples/) 中的五个独立示例。回归测试会把示例源文件生成的内容与 [docs/examples/catalog.json](../docs/examples/catalog.json) 逐项对照，避免教学样本误入正式库。最后一步重新校验并生成 `.build/site/prompts/catalog.json` 和站点入口。源文件不超过 256 KiB，完整目录不超过 5 MiB。校验失败时会报告文件位置及原因，保留上次完整生成的目录。生成文件不提交到主分支。

**目录和桌面应用独立发布。** 在完整 Git 历史下，脚本沿正式分支的首父提交历史统计每个文件的变更次数。首次收录的条目从版本 1 开始，首次和最近变更日期取自 Git。纯改名尽量沿用旧路径历史。首次收录的提交标题以 `(#编号)` 结尾时才附带 PR 编号。组合自身版本跟踪组合定义，所用提示词的版本独立记录。全目录的 `revision` 是序列化内容的 SHA-256 摘要。

没有 Git 历史的源码包和新文件可直接预览。此时未入库条目使用版本 1、构建时的 UTC 日期，不生成 PR 编号。需要可重复构建时，设置 `SOURCE_DATE_EPOCH` 为 0 至 253402300799 之间的 Unix 整数秒。正式发布应检出完整历史，避免浅克隆误判版本。

## 团队自建来源

只需托管符合 [JSON Schema](schema.json) 的 UTF-8 单文件。下载[独立示例目录](../docs/examples/catalog.json)即可试用 3 条提示词和 1 套组合。支持[手工维护](../docs/如何搭建自己的提示词库.md#format)或[自动化生成](../docs/如何搭建自己的提示词库.md#automation)。文件接口和认证方式请查阅 [GitHub](../docs/如何搭建自己的提示词库.md#bearer)、[GitLab](../docs/如何搭建自己的提示词库.md#gitlab)、[Gitea 与 Forgejo](../docs/如何搭建自己的提示词库.md#token) 或[静态服务](../docs/如何搭建自己的提示词库.md#static)。

- 客户端按 `schemaVersion: 1` 读取。`revision` 为 1～160 个 UTF-16 单元的单行标识，`updatedAt` 使用 `YYYY-MM-DD`。`prompts` 最多 2,000 条（含隐藏依赖），`combinations` 最多 500 套，均允许为空数组。
- 每个模板和组合使用独立且唯一的小写 UUID。`version` 从 1 起，最大 9,007,199,254,740,991。`updatedAt` 不早于 `createdAt`。更改时维护版本和修订标识，参阅[更新与回滚案例](../docs/如何搭建自己的提示词库.md#updates)。
- 目录服务应直接返回完整 JSON。规范化地址最多 2,048 个字符，不能含凭据、片段或控制字符，查询参数仅支持一个非空 `ref` 或 `sha`。不跟随重定向。支持 ETag 的服务可以在文件未变时返回 304 复用已验证缓存。HTTPS 可以使用对应平台的只读认证，令牌与 URL 分开配置。
- [内网和本机 HTTP](../docs/如何搭建自己的提示词库.md#http) 只允许「无需认证」。用户按来源确认规范化地址，联网时重新解析、检查并限定连接目标。版本 1 的目录协议不增加网络地址或凭据字段。自定义来源的主页和反馈地址由用户单独配置，HTTP 网页仅接受与已确认 HTTP 目录相同的站点和端口。
- 在线库的连接测试按客户端实际兼容性返回本人可浏览的提示词数、组合数、不兼容项数和目录更新时间。隐藏依赖不计入独立提示词数，受不兼容模板影响的组合单独计入不兼容项。目录更新日期和本机检查时间含义不同。

## 发布与回滚

1. 管理员在仓库 Pages 设置中选择 GitHub Actions，核实站点访问范围。工作流只从 `main` 发布至 `github-pages` 环境。此工作流会接管站点根目录，自建时请先确认不会覆盖已有网站。
2. PR 先运行[只读校验](../.github/workflows/validate-prompts.yml)。维护者确认授权、内容质量与脱敏后合入正式分支。[发布工作流](../.github/workflows/publish-prompts.yml) 串行构建并部署触发本次发布的 `main` 提交。部署前若检测到后续目录变更，则跳过过期产物。需要补发时请在最新 `main` 上手动触发。
3. 发布成功后检查站点下的 `prompts/catalog.json`，在客户端手动刷新并核对修订、依赖与示例变量。校验失败不会部署新内容。
4. 需要回滚时，通过 PR 恢复此前审核通过的源文件并重新发布。保留稳定 ID，核实受影响组合。客户端已保存的本地副本不会被目录回滚覆盖。

官方内容按 [GPL-3.0-or-later](../LICENSE) 授权。自建方须确保授权与使用场景相符，保留必要的署名和许可信息。
