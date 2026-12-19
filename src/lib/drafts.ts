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
  const rules = before.integration.rules.filter(
    (r) =>
      [r.task, r.bug].some((k) => k && altered.has(k)) ||
      !after.integration.rules.some(
        (n) =>
          n.name === r.name &&
          n.match === r.match &&
          n.exact === r.exact &&
          n.task === r.task &&
          n.bug === r.bug,
      ),
  );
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
    "恢复后原通知和撤销失效。"
  );
}
