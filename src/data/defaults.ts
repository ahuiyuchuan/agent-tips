/**
 * 用户提供的提示词只作为静态文本加载。禅道链接、补充说明及文档位置
 * 从当前草稿注入，不使用旧工单号或历史会话中的登录状态。
 * @author ahui
 */
import { defaultShortcutIds } from "../lib/workflow";
import { librarySchema } from "../lib/prompts";
import type { Library, Prompt } from "../lib/prompts";
// 明确列出随软件交付的正文。在线目录由独立构建发布，绝不按目录通配打包。
const texts = import.meta.glob<string>(
  "./{scope,commit,fix,develop,review,regression}.txt",
  {
    eager: true,
    query: "?raw",
    import: "default",
  },
);
import integration from "./integration.json";
const checks =
  "先核实业务依据、验收范围和实际调用链，查找并复用项目同类实现，保持命名、注释和交互一致。只处理本次范围，不增加特例，不覆盖既有改动。检查边界、空值、异常、权限、并发与兼容性，按需同步注释、文档和测试。完成后逐文件复核差异，执行适用检查并说明修改位置、验证结果、未验证风险和待确认事项。未经要求不提交、不推送。";
const additions: [string, string, Prompt["category"], string][] = [
  [
    "general",
    "通用需求开发",
    "需求",
    "依据提供的需求、截图说明、路径和上下文，完成开发与验证。重要歧义先列明，能够独立完成的部分继续推进。\n{{补充需求}}\n\n" +
      checks,
  ],
  [
    "generalFix",
    "通用问题修复",
    "Bug",
    "根据问题描述和日志核实复现条件、实际与预期表现，沿调用链找到根因，最小范围修复，并验证原问题和相邻流程。\n{{补充需求}}\n\n" +
      checks,
  ],
  [
    "quick",
    "临时小需求与小问题",
    "需求",
    "先看同类写法，复用已有能力，仅处理下面的小改动，验证直接受影响的行为并简要说明结果。",
  ],
  [
    "generalReview",
    "通用代码全面复核",
    "复核",
    "对照需求和现有改动逐项检查业务、交互、数据一致性和回归风险。范围内问题直接修复后再次检查，范围外单列原因和影响。\n{{补充需求}}\n\n" +
      checks,
  ],
  [
    "diagnose",
    "仅分析，不修改代码",
    "Bug",
    "仅分析问题，暂不修改代码或配置。结合现象、日志、复现条件和调用链，区分已确认事实与推测。给出根因、证据位置、影响范围、最小修复建议和回归方案，列出仍需补充的信息。",
  ],
  [
    "generalDoc",
    "仅分析需求并编写 AI 开发说明",
    "文档",
    "仅分析给出的需求和资料，结合代码现状编写可交给 AI 独立实施的说明文档。不修改业务代码，不提供提交消息。覆盖范围、业务依据、同类实现、复用点、数据和接口、交互、异常、实施顺序、验收、回归与回滚。待确认问题单独列出，不编造结论。",
  ],
  [
    "docCheck",
    "按说明文档复核实现",
    "文档",
    "对照【{{说明文档路径}}】逐项检查实际实现、遗漏和边界，直接修正范围内偏差，再核对验收结果。\n{{补充需求}}\n\n" +
      checks,
  ],
];
export const addedIds = new Set(additions.map(([id]) => id));
const items: [string, string, Prompt["category"], string?][] = [
  ["develop", "新需求开发与验证", "需求"],
  ["fix", "Bug 定位与修复", "Bug"],
  ["review", "新需求全面复核", "需求"],
  ["regression", "Bug 修复复核", "Bug"],
  ["scope", "范围控制与代码复用", "规范"],
  ["commit", "全面检查与 Git 提交消息", "复核"],
  [
    "docDev",
    "按说明文档开发",
    "文档",
    "依据【{{说明文档路径}}】实施开发。先对照现有代码核实范围和可复用实现，按文档逐项完成并验证正常流程、交互与异常边界。遇到矛盾时明确指出，不擅自扩大范围。交付改动清单及实际验证结果。",
  ],
  [
    "changes",
    "列出本轮改动",
    "复核",
    "请按仓库逐文件列出本次对话实际新增、修改和删除的内容，说明业务目的、改动边界和验证结果。区分原有未提交改动与本轮改动，不要漏掉公共模块及下游生效条件。",
  ],
  [
    "files",
    "确认业务提交文件",
    "复核",
    "请按仓库核对本次需求还需提交的业务代码文件，列出完整相对路径和作用。排除无关、已提交、测试和文档文件，单独提醒业务生效必需但未纳入的内容。仅列清单，不执行 Git 提交或推送。",
  ],
  [
    "message",
    "仅生成 Git 提交消息",
    "复核",
    "请根据与本次任务有关的待提交业务代码，参考各仓库以往提交的风格、写法和规范，分别提供 Git 提交消息。覆盖本次全部业务改动，突出关键细节、边界和交互，详细但不赘述。排除测试、文档、已提交及无关改动。没有业务改动的仓库请明确说明。仅提供消息，不执行提交或推送。",
  ],
];
export const defaults: Library = librarySchema.parse({
  version: 1,
  catalogVersion: 3,
  dismissStar: false,
  integration,
  theme: "system",
  remember: true,
  history: [],
  shortcutIds: [...defaultShortcutIds],
  globalSearch: {
    enabled: true,
  },
  persistDrafts: true,
  workspaceDrafts: [],
  previousPrompts: [],
  prompts: [...additions, ...items].map(([id, name, category, body]) => ({
    id,
    name,
    category,
    star: ["general", "generalFix", "develop", "fix", "commit"].includes(id),
    body: body ?? texts["./" + id + ".txt"].trim(),
  })),
  combos: [{ id: "git", name: "提交前检查", ids: ["commit", "scope"] }],
});
