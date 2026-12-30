/**
 * 附加片段检索和使用量。排序只作用于候选视图，不改写库、已选顺序或组合。
 * @author ahui
 */
import { historyLimit, matches, type Library, type Prompt } from "./prompts";
import { roleOf } from "./workflow";

type Entry = Library["history"][number];
export type FragmentFilter = "全部" | "收藏" | "最近";

/** 优先采用实际输出的来源；旧版工作台历史和单条复制分别回退到草稿和来源 ID。 */
export function historyPromptIds(entry: Entry) {
  return new Set(
    entry.promptIds ??
      entry.draft?.ids ??
      (entry.sourceId ? [entry.sourceId] : []),
  );
}

/**
 * 与剪贴板提交共用一次快照写入。相同正文仍只留一条；来源集合也一致才累加次数，
 * 避免正文相同的不同模板继承对方的使用量。失败、取消和关闭历史时调用方不会落盘。
 * @param history 当前按最新在前保存的历史。
 * @param entry 本次待提交的复制记录。
 * @returns 新历史，清除、删除或超出上限时对应使用量自动消失。
 */
export function recordCopy(history: Library["history"], entry: Entry) {
  const prior = history.find((h) => h.text === entry.text);
  const ids = historyPromptIds(entry);
  if (prior && ids.size) {
    const before = historyPromptIds(prior);
    if (before.size === ids.size && [...ids].every((id) => before.has(id)))
      entry = {
        ...entry,
        copies: Math.min(Number.MAX_SAFE_INTEGER, (prior.copies ?? 1) + 1),
      };
  }
  return [entry, ...history.filter((h) => h.text !== entry.text)].slice(
    0,
    historyLimit,
  );
}

// 使用量相同才参考阶段。仅关联明确的内置用途，不从用户的正文或项目名称猜测业务类型。
const common = [
  "style",
  "generalReview",
  "agents",
  "optimize",
  "scope",
  "browser",
  "check",
  "message",
  "changes",
];
const fixing = ["regression", "check", "scope", "optimize", "style"];
const reviewing = ["check", "changes", "scope", "remaining", "message"];
const analysis = ["scope", "agents", "browser", "generalDoc"];
const docs = ["docReview", "docCheck", "accept", "scope"];
const byStage: Record<string, string[]> = {
  quick: ["style", "generalReview", "optimize", "message", "scope"],
  commit: ["message", "files", "changes", "remaining", "check"],
  generalFix: fixing,
  fix: fixing,
  generalReview: reviewing,
  review: reviewing,
  regression: reviewing,
  sample: reviewing,
  taskReview: reviewing,
  bugReview: reviewing,
  diagnose: analysis,
  bugAnalysis: analysis,
  generalDoc: analysis,
  analysis,
  docDev: docs,
  docCheck: docs,
  docReview: docs,
  develop: ["review", "style", "scope", "optimize", "check"],
};

/** 精确名称、名称前缀、多词名称、分类、正文依次降低优先级。仅比较已命中的条目。 */
export function matchRank(name: string, query: string, category = "") {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const lower = name.toLowerCase();
  if (lower === q) return 0;
  if (lower.startsWith(q)) return 1;
  const words = q.split(/\s+/);
  if (words.every((word) => lower.includes(word))) return 2;
  if (words.some((word) => lower.includes(word))) return 3;
  return words.some((word) => category.toLowerCase().includes(word)) ? 4 : 5;
}

/**
 * 搜索先区分命中质量，避免正文命中挤掉准确名称。相同相关度或未搜索时先分收藏和普通项。
 * 组内默认按成功复制次数排序，最近页改按时间；
 * 同分再按阶段、常用用途和库中原顺序稳定排列。每次检索仅扫描一次本机历史。
 * @param prompts 当前库，调用方随后排除已选 ID，以便连续选择不必重复检索正文。
 * @param history 本机仍保留的复制记录，同一次复制中同一模板只计一次。
 * @param primary 当前主提示词，缺省时使用通用顺序。
 * @param query 支持空格分隔的多关键词。
 * @param filter 快速筛选范围。
 * @param category 分类，空字符串表示不限。
 * @returns 排序后的新数组，不改变输入。
 */
export function findFragments(
  prompts: Prompt[],
  history: Library["history"],
  primary: Prompt | undefined,
  query: string,
  filter: FragmentFilter,
  category: string,
) {
  const usage = new Map<string, { count: number; time: number }>();
  for (const entry of history) {
    for (const id of historyPromptIds(entry)) {
      const previous = usage.get(id);
      usage.set(id, {
        count: (previous?.count ?? 0) + (entry.copies ?? 1),
        time: Math.max(previous?.time ?? 0, entry.time),
      });
    }
  }
  const defaults = [...(byStage[roleOf(primary) ?? ""] ?? []), ...common];
  return prompts
    .filter(
      (p) =>
        (!category || p.category === category) &&
        (filter !== "收藏" || p.star) &&
        (filter !== "最近" || usage.has(p.id)) &&
        (!query.trim() || matches(p, query)),
    )
    .map((p) => {
      const index = defaults.indexOf(roleOf(p) ?? p.id);
      const stats = usage.get(p.id);
      return {
        p,
        rank: matchRank(p.name, query, p.category),
        count: stats?.count ?? 0,
        time: stats?.time ?? 0,
        priority: index < 0 ? defaults.length : index,
      };
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.p.star) - Number(a.p.star) ||
        (filter === "最近" ? b.time - a.time : 0) ||
        b.count - a.count ||
        a.priority - b.priority,
    )
    .map((item) => item.p);
}

/**
 * 截取当前列表所展示的原文。多个词相距较远时，以正文顺序展示摘录，不因查询先后改变核对位置。
 * @param body 模板原文或已经选中的历史正文，不能从工作台补入实时填写。
 * @param query 已完成交集匹配的查询；标题、分类等命中词可能不在正文。
 * @returns 合并空白的一行。保留原有单段长度，多段共享同一空间，只截短展示，不参与排序与匹配。
 */
export function excerpt(body: string, query: string) {
  // 按原有 UTF-16 预算截取。不得拆开表情或生僻字的代理对，也不为短摘要展开整个长正文。
  const segment = (start: number, end: number) =>
    body
      .slice(start, end)
      .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "")
      .replace(/\s+/g, " ");
  if (!query.trim()) return segment(0, 150).trim();
  const lower = body.toLowerCase();
  const positions = [...new Set(query.toLowerCase().trim().split(/\s+/))]
    .map((word) => ({ index: lower.indexOf(word), size: word.length }))
    .filter((hit) => hit.index >= 0)
    .sort((a, b) => a.index - b.index || b.size - a.size);
  const first = positions[0]?.index ?? 0;
  const length = 120;
  const start = Math.max(0, first - 6);
  const starts = [start];
  // 大多数结果仍使用原来的一整段。远距离命中最多展示三段，避免单个摘要挤占整行。
  if (positions.some((hit) => hit.index + hit.size > start + length)) {
    for (const hit of positions) {
      if (starts.length === 3) break;
      const previous = starts[starts.length - 1];
      if (
        hit.index + hit.size > previous + length / 3 &&
        hit.index > previous + 6
      )
        starts.push(hit.index - 6);
    }
  }
  const part = Math.floor(length / starts.length);
  const sections = starts.map((from, i) => {
    const end = Math.min(from + part, starts[i + 1] ?? body.length);
    return segment(from, end);
  });
  return (
    (start ? "…" : "") +
    sections.join("…") +
    (body.length > starts[starts.length - 1] + part ? "…" : "")
  );
}
