/**
 * 内置流程仅供首次迁移与手动补齐。日常操作以本机配置和显式关联为准。
 * 环境登录状态和仓库归属不随阶段推断，统一由用户显式选择或补充。
 * @author ahui
 */
export const flows = {
  通用: [
    ["general", "需求开发"],
    ["generalFix", "问题修复"],
    ["quick", "小改动"],
    ["diagnose", "仅分析"],
    ["generalReview", "复核"],
    ["commit", "Git 收尾"],
  ],
  需求: [
    ["develop", "开发验证"],
    ["sample", "快速抽检"],
    ["review", "全面复核"],
    ["commit", "Git 收尾"],
  ],
  Bug: [
    ["fix", "定位修复"],
    ["bugAnalysis", "仅分析"],
    ["regression", "逐行复核"],
    ["commit", "Git 收尾"],
  ],
  文档: [
    ["generalDoc", "编写说明"],
    ["analysis", "任务分析"],
    ["docReview", "复核文档"],
    ["docDev", "按文档开发"],
    ["docCheck", "验收"],
    ["commit", "Git 收尾"],
  ],
} as const;
export type Flow = string;
/** 只用于初始化新库，后续顺序完全由用户维护。 */
export const defaultShortcutIds = ["changes", "files", "message"];

/**
 * 用主模板判断当前流程，仅通用收尾保留上一流程。自定义关联由主库配置决定。
 * @param id 主模板 ID，空库时可缺省。
 * @param previous 最近使用的流程。
 * @returns 与主模板对应的流程名称。
 */
export function flowFor(id: string | undefined, previous: Flow): Flow {
  if (id === "bugReview") return "Bug";
  if (id === "taskReview") return "需求";
  if (id === "commit") return previous;
  return (
    (Object.keys(flows) as (keyof typeof flows)[]).find((key) =>
      flows[key].some(([p]) => p === id),
    ) ?? ""
  );
}

/**
 * 替换主模板，保留现有片段顺序，避免把新主模板再拼一次。
 * @param ids 当前模板及附加片段的 ID。
 * @param target 新主模板的 ID。
 * @returns 去重后的组合，首位固定为主模板。
 */
export function switchStage(ids: string[], target: string) {
  return [target, ...ids.slice(1).filter((id) => id !== target)];
}

/** 可跨设备保留的模板用途。包内引用与本地 ID 从不参与此枚举判定。 */
export const roles = [
  "develop",
  "fix",
  "review",
  "regression",
  "sample",
  "analysis",
  "bugAnalysis",
  "bugReview",
  "taskReview",
  "general",
  "generalFix",
  "generalReview",
  "generalDoc",
  "quick",
  "diagnose",
  "optimize",
  "style",
  "docDev",
  "docCheck",
  "docReview",
  "accept",
  "commit",
] as const;
export type Role = (typeof roles)[number];
/** 旧库原生 ID 兼容；另存的外部模板有独立 UUID，只有明确声明的受支持用途生效。 */
export function roleOf(p?: { id: string; role?: Role }) {
  return (
    p?.role ?? (p && roles.includes(p.id as Role) ? (p.id as Role) : undefined)
  );
}

// 优先沿用工作台阶段名称。旧模板和独立片段没有阶段按钮，但用途仍影响冲突判断。
const purposes = new Map<Role, string>(Object.values(flows).flat());
purposes.set("bugReview", "Bug 复核");
purposes.set("taskReview", "任务复核");
purposes.set("optimize", "代码优化");
purposes.set("style", "界面调整");
purposes.set("accept", "验收检查");

/**
 * 编辑器上一版、分享导入和在线差异使用相同的用途名称，避免把内部枚举当成产品文案。
 * @param prompt 本地或待导入模板，旧内置模板仍通过 roleOf 识别用途。
 * @returns 仅用于对比展示的中文名称，无专用角色时显示通用。
 */
export function purposeLabel(prompt: { id: string; role?: Role }) {
  const role = roleOf(prompt);
  return (role && purposes.get(role)) || "通用";
}
