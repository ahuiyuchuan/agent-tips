/** 草稿按稳定标识交换，最近保存的活动版本独立于暂存列表。@author ahui */
import {
  workspaceDraftSchema,
  type WorkspaceDraft,
  type Library,
} from "./prompts";

/** 判断最后成功保存后是否有实际修改。跳过时间和旧版可选字段的序列化差异。 */
export function sameDraft(
  saved: WorkspaceDraft | undefined,
  current: WorkspaceDraft,
) {
  if (saved?.id !== current.id) return false;
  const normalized = (draft: WorkspaceDraft) =>
    workspaceDraftSchema.safeParse({
      ...draft,
      updatedAt: 0,
      batch: draft.batch && { ...draft.batch, linksOnly: false },
    });
  const a = normalized(saved),
    b = normalized(current);
  return (
    a.success && b.success && JSON.stringify(a.data) === JSON.stringify(b.data)
  );
}

/** 先移出即将激活的草稿，再合并同 ID 的最近版本，因此满八份也能交换。 */
export function stagedDrafts(
  list: WorkspaceDraft[],
  saved?: WorkspaceDraft,
  current?: WorkspaceDraft,
  opening?: WorkspaceDraft,
) {
  const records = new Map(list.map((d) => [d.id, d]));
  if (saved) records.set(saved.id, saved);
  records.delete(opening?.id ?? "");
  if (current) records.set(current.id, current);
  return [...records.values()];
}

/** 已保存的在线快照单独解析。缺少组首时暂不使用该组，不能让约束片段自动变为主模板。 */
export function draftImpact(
  d: WorkspaceDraft,
  local: ReadonlyMap<string, unknown>,
) {
  const available = (key: string) =>
    local.has(key) || !!d.snapshots?.some((p) => p.id === key);
  const missing = new Set(
    [...d.ids, ...(d.batch?.secondary ?? [])].filter((id) => !available(id)),
  );
  const usable = (keys: string[]) =>
    keys.length && !available(keys[0]) ? [] : keys.filter(available);
  const ids = usable(d.ids),
    secondary = usable(d.batch?.secondary ?? []);
  return {
    missing,
    ids,
    secondary,
    held: [
      ...new Set(
        [...d.ids, ...(d.batch?.secondary ?? [])].filter(
          (k) => available(k) && !ids.includes(k) && !secondary.includes(k),
        ),
      ),
    ],
  };
}

/** 恢复前比较正文、引用顺序和项目默认映射，不按名称推断替代关系。 */
export function restoreImpact(
  before: Library,
  after: Library,
  drafts: WorkspaceDraft[],
) {
  const old = new Map(before.prompts.map((p) => [p.id, p]));
  const next = new Map(after.prompts.map((p) => [p.id, p]));
  const updated = (id: string) => old.get(id)?.body !== next.get(id)?.body;
  let missing = 0,
    changed = 0,
    primary = 0;
  for (const d of drafts) {
    const impact = draftImpact(d, next);
    if (impact.missing.size) missing++;
    if (
      impact.missing.has(d.ids[0]) ||
      impact.missing.has(d.batch?.secondary[0] ?? "")
    )
      primary++;
    if (
      impact.missing.size ||
      [...d.ids, ...(d.batch?.secondary ?? [])].some(updated)
    )
      changed++;
  }
  const combos = new Map(after.combos.map((c) => [c.id, c.ids]));
  const altered = new Set(
    before.combos
      .filter(
        (c) =>
          JSON.stringify(combos.get(c.id)) !== JSON.stringify(c.ids) ||
          c.ids.some(updated),
      )
      .map((c) => c.id),
  );
  // 以合并后的真实规则逐项核对。资料 ID 只在同一规则内比较，同名异条件不会被计为保留。
  // 同名同条件的历史重复项也逐条消费，不能把一份结果重复计给多个工作区。
  type Rule = Library["integration"]["rules"][number];
  const ruleKey = (rule: Rule) =>
    JSON.stringify([rule.name, rule.match, rule.exact]);
  const buckets = new Map<string, Rule[]>();
  let added = 0,
    removed = 0,
    replaced = 0,
    kept = 0;
  for (const rule of after.integration.rules) {
    const key = ruleKey(rule);
    const group = buckets.get(key) ?? [];
    group.push(rule);
    buckets.set(key, group);
    added += rule.materials.length;
  }
  const rules = before.integration.rules.filter((rule) => {
    const group = buckets.get(ruleKey(rule));
    const target = group?.shift();
    const affected =
      !target ||
      target.task !== rule.task ||
      target.bug !== rule.bug ||
      target.enabled !== rule.enabled ||
      [rule.task, rule.bug].some((key) => key && altered.has(key));
    // 每条规则最多 30 行。旧包的资料 ID 可能重复，先逐一配对完整内容，
    // 再按同 ID 统计替换。只操作副本，避免换序或删掉前一行时误报其余资料。
    const remaining = [...(target?.materials ?? [])];
    const unmatched = rule.materials.filter((item) => {
      const index = remaining.findIndex(
        (other) =>
          other.id === item.id &&
          other.name === item.name &&
          other.variable === item.variable &&
          other.value === item.value,
      );
      if (index < 0) return true;
      remaining.splice(index, 1);
      kept++;
      added--;
      return false;
    });
    for (const item of unmatched) {
      const index = remaining.findIndex((other) => other.id === item.id);
      if (index < 0) removed++;
      else {
        remaining.splice(index, 1);
        replaced++;
        added--;
      }
    }
    return affected || unmatched.length > 0 || remaining.length > 0;
  });
  return (
    "保留已保存的草稿。" +
    (changed
      ? "其中 " +
        changed +
        " 份引用有变化，缺少提示词 " +
        missing +
        " 份（主提示词缺失 " +
        primary +
        " 份），可恢复可用内容。"
      : "") +
    (altered.size || rules.length
      ? "原有 " +
        altered.size +
        " 个组合、" +
        rules.length +
        " 条项目默认规则受影响。"
      : "") +
    (kept + removed + replaced + added
      ? `项目资料保留 ${kept} 条，替换 ${replaced} 条，移除 ${removed} 条，新增 ${added} 条。`
      : "") +
    "恢复后原通知和撤销失效。"
  );
}
