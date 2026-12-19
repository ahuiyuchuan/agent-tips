/**
 * 先解析提示词，再映射组合和快捷追问。计划只生成内存副本，
 * 确认时由现有 revision 条件写入一次完整快照。任何校验失败都不会部分提交。
 * @author ahui
 */
import {
  librarySchema,
  withCombos,
  type Library,
  type Combo,
  type Prompt,
} from "./prompts";
import { flows, roleOf, type Role } from "./workflow";
import { sourceOf, sharedPrompt, type Share } from "./packages";

export type Decision = "new" | "keep" | "both" | "replace" | "skip" | "blocked";
export type PlanRow = {
  key: string;
  name: string;
  kind: "提示词" | "组合";
  status: string;
  decision: Decision;
  local?: Prompt | Combo;
  target?: string;
  impact: string;
  conflict: boolean;
  /** 其他来源已认领的副本不能覆盖。相同版本另存过时直接提示用户复用或更新。 */
  protectedSource?: boolean;
  duplicateCopy?: boolean;
  detail: string;
};
// 优先沿用工作台阶段名称。旧模板和独立片段没有阶段按钮，但用途仍影响冲突判断。
const purposes = new Map<Role, string>(Object.values(flows).flat());
purposes.set("bugReview", "Bug 复核");
purposes.set("taskReview", "任务复核");
purposes.set("optimize", "代码优化");
purposes.set("style", "界面调整");
purposes.set("accept", "验收检查");

/**
 * 分享导入和在线差异的两列必须按相同规则显示用途，避免呈现内部标识。
 * @param prompt 已解析的本地或待导入提示词，旧内置模板仍按 ID 识别用途。
 * @returns 分类、用途和原始正文，仅用于展示，不参与比较或持久化。
 */
export function promptDetail(prompt: Prompt): string {
  const role = roleOf(prompt);
  return (
    prompt.category +
    " · " +
    ((role && purposes.get(role)) || "通用") +
    "\n" +
    prompt.body
  );
}
const sameOrder = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => b[i] === id);
const sameMeaning = (a: Prompt, b: Prompt) =>
  a.body === b.body && a.category === b.category && roleOf(a) === roleOf(b);
const copyName = (name: string, used: Set<string>) => {
  let next = name;
  for (let i = 1; used.has(next); i++) {
    const suffix = i === 1 ? "（导入）" : "（导入 " + i + "）";
    next =
      name.slice(0, 80 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") +
      suffix;
  }
  return next;
};
/**
 * 默认精确复用，差异另存。只有显式选择覆盖时才修改本机目标，保存收藏且保留本机引用。
 * @param data 已校验的接收库。
 * @param pack 已通过包内引用校验的分享。
 * @param choices 按包内键记录操作，不从文件读取用户策略。
 * @param pin 是否按来源相对顺序追加追问。
 * @param active 当前工作台中实际使用的提示词 ID。
 * @param targets 仅供在线库传入已核实来源和稳定 ID 的本地目标，外部分享包不能指定。
 * @returns 可预览的行、引用映射、完整快照和不可提交原因。
 */
export function importPlan(
  data: Library,
  pack: Share,
  choices: Record<string, Decision> = {},
  pin = true,
  active: string[] = [],
  targets?: ReadonlyMap<string, string>,
) {
  const rows: PlanRow[] = [],
    mapping = new Map<string, string>();
  const prompts = [...data.prompts],
    combos = [...data.combos];
  const usedPromptNames = new Set(prompts.map((p) => p.name)),
    usedComboNames = new Set(combos.map((c) => c.name));
  const reserved = new Set<string>();
  const issues: string[] = [];
  const impact = (id: string, type: "提示词" | "组合") => {
    const linked =
      type === "提示词"
        ? data.combos.filter((c) => c.ids.includes(id))
        : data.combos.filter((c) => c.id === id);
    const rules = data.integration.rules.filter((r) =>
      linked.some((c) => r.task === c.id || r.bug === c.id),
    ).length;
    const inUse =
      type === "提示词"
        ? active.includes(id)
        : linked.some((c) => sameOrder(c.ids, active));
    return [
      type === "提示词" ? "关联 " + linked.length + " 个组合" : "",
      type === "提示词" && data.shortcutIds.includes(id) ? "1 个快捷追问" : "",
      rules + " 条项目规则",
      inUse ? "工作台正在使用" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  // 同名副本通过原始名称和精确内容识别；同源只用于提示冲突，不授予覆盖权限。
  function resolve<T extends Prompt | Combo>(
    kind: PlanRow["kind"],
    key: string,
    incoming: T,
    items: T[],
    names: Set<string>,
    equal: (a: T, b: T) => boolean,
    similar: (a: T, b: T) => boolean,
    detail: string,
  ) {
    const src = incoming.source;
    const related = (p: T) => !!src && sourceOf(p) === src;
    const alias = (p: T) => {
      const suffix = p.name.match(/（导入(?: \d+)?）$/)?.[0];
      return (
        !!suffix &&
        p.name.slice(0, -suffix.length) ===
          incoming.name
            .slice(0, 80 - suffix.length)
            .replace(/[\uD800-\uDBFF]$/, "")
      );
    };
    const bound = targets?.get(key);
    const linked = bound ? items.find((p) => p.id === bound) : undefined;
    // 在线目录只能复用未绑定的旧模板或已核实的同一来源，不能把不同团队同名内容当成同一条。
    const reusable = (p: T) => !targets || !p.online;
    const exact = linked
      ? equal(linked, incoming) &&
        (linked.name === incoming.name || alias(linked))
        ? linked
        : undefined
      : (items.find(
          (p) => reusable(p) && p.name === incoming.name && equal(p, incoming),
        ) ?? items.find((p) => reusable(p) && alias(p) && equal(p, incoming)));
    const local =
      linked ??
      exact ??
      items.find(related) ??
      items.find((p) => p.name === incoming.name) ??
      items.find((p) => similar(p, incoming));
    const conflict = !!local && !exact;
    const protectedSource = !!(targets && local?.online && local.id !== bound);
    const duplicateCopy = !!(
      linked &&
      conflict &&
      items.some(
        (p) =>
          p !== linked &&
          !p.online &&
          (p.name === incoming.name || alias(p)) &&
          equal(p, incoming),
      )
    );
    const status = duplicateCopy
      ? "已有相同副本"
      : exact
        ? "已存在"
        : !local
          ? "新增"
          : local.name === incoming.name
            ? "同名有差异"
            : related(local)
              ? "来源有更新"
              : "可能重复";
    const requested = Object.hasOwn(choices, key) ? choices[key] : undefined;
    const decision: Decision =
      requested === "skip"
        ? "skip"
        : exact
          ? "keep"
          : !local
            ? "new"
            : requested === "replace" || requested === "keep"
              ? requested
              : duplicateCopy
                ? "keep"
                : "both";
    let target: string | undefined;
    if (decision === "new" || decision === "both") {
      const name = copyName(incoming.name, names);
      names.add(name);
      items.push({ ...incoming, name });
      target = incoming.id;
    } else if (local && decision !== "skip") {
      target = local.id;
      if (decision === "replace") {
        if (reserved.has(kind + target))
          issues.push("同一目标存在多项修改，请选择另存或跳过。");
        if (kind === "提示词" && roleOf(local) !== roleOf(incoming))
          issues.push("用途不同的模板不能直接覆盖，请另存或复用。");
        if (local.name !== incoming.name && names.has(incoming.name))
          issues.push("覆盖后的名称重复，请另存。");
        items[items.indexOf(local)] = {
          ...incoming,
          id: target,
          star: local.star,
          source: local.source ?? incoming.source,
          // 分享包不携带在线身份。明确覆盖同一条本地记录等同于本地编辑，保留接收方原有的
          // 比较基准和纯文本限制，避免下次刷新认不出已修改的副本或恢复对目录路径的探测。
          ...(local.online ? { online: local.online } : {}),
          ...("body" in local && (local.passive || local.online)
            ? { passive: true }
            : {}),
        };
        names.add(incoming.name);
      }
    }
    if (target) reserved.add(kind + target);
    rows.push({
      kind,
      key,
      name: incoming.name,
      status,
      decision,
      local,
      target,
      conflict,
      protectedSource,
      duplicateCopy,
      impact: local ? impact(local.id, kind) : "",
      detail,
    });
    return target;
  }
  for (const p of pack.prompts) {
    const incoming = sharedPrompt(p, crypto.randomUUID());
    const target = resolve(
      "提示词",
      p.key,
      incoming,
      prompts,
      usedPromptNames,
      sameMeaning,
      (a, b) => a.body === b.body,
      promptDetail(incoming),
    );
    if (target) mapping.set(p.key, target);
  }
  const definitions = new Map(pack.prompts.map((p) => [p.key, p.name]));
  const sameCombo = (a: Combo, b: Combo) => sameOrder(a.ids, b.ids);
  for (const c of pack.combos) {
    const ids = c.refs.flatMap((ref) => mapping.get(ref) ?? []);
    const detail = c.refs
      .map((ref, i) => i + 1 + ". " + definitions.get(ref))
      .join("\n");
    if (ids.length !== c.refs.length || new Set(ids).size !== ids.length) {
      rows.push({
        key: c.key,
        kind: "组合",
        name: c.name,
        status: "依赖已跳过或合并，整组不导入",
        decision: "blocked",
        conflict: true,
        impact: "",
        detail,
      });
      continue;
    }
    const incoming = {
      id: crypto.randomUUID() as string,
      name: c.name,
      ids,
      source: c.source,
    };
    resolve<Combo>(
      "组合",
      c.key,
      incoming,
      combos,
      usedComboNames,
      sameCombo,
      sameCombo,
      detail,
    );
  }
  const shortcuts = pin
    ? pack.shortcuts.flatMap((k) => mapping.get(k) ?? [])
    : [];
  const shortcutIds = [...new Set([...data.shortcutIds, ...shortcuts])];
  const changedRules = withCombos({ ...data, prompts, shortcutIds }, combos);
  const next = librarySchema.parse(changedRules);
  const added = rows.filter(
    (r) => r.decision === "new" || r.decision === "both",
  ).length;
  const overwritten = rows.filter((r) => r.decision === "replace").length;
  const shortcutCount = shortcutIds.length - data.shortcutIds.length;
  return {
    rows,
    next,
    issues,
    mapping,
    added,
    overwritten,
    shortcutCount,
    changed: !!(added + overwritten + shortcutCount),
    cleaned: changedRules.integration !== data.integration,
  };
}
