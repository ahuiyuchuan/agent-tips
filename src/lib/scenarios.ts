/**
 * 单条复制、批量导入和工作台统一解析场景，仅引用库中当前有效的 ID。
 * @author ahui
 */
import { roleOf } from "./workflow";
import { issueKind, linkKey, type Library, type Prompt } from "./prompts";
import { recommend, type Ticket, type Kind } from "./zentao";
/** 将已有组合与单模板放入同一菜单。纯约束组合可叠加在本类型的默认主模板后。 */
function scenarios(data: Library, kind: Kind, chosen: Prompt[]) {
  const valid = (p: Prompt) => !issueKind(p) || issueKind(p) === kind;
  const templates = data.prompts.filter((p) => issueKind(p) === kind);
  const primary =
    templates.find(
      (p) => roleOf(p) === (kind === "task" ? "develop" : "fix"),
    ) ??
    data.prompts.find(
      (p) => roleOf(p) === (kind === "task" ? "general" : "generalFix"),
    );
  const custom = data.prompts.filter(
    (p) => !issueKind(p) && p.category !== "规范",
  );
  const options = [...templates, ...custom].map((p) => ({
    key: "p:" + p.id,
    name: p.name,
    ids: [p.id],
  }));
  const combos = data.combos.flatMap((c) => {
    const prompts = c.ids.map((id) => data.prompts.find((p) => p.id === id)!);
    if (!prompts.every(valid)) return [];
    const ids =
      primary && prompts.every((p) => p.category === "规范")
        ? [primary.id, ...c.ids]
        : c.ids;
    return [{ key: "c:" + c.id, name: "组合 · " + c.name, ids }];
  });
  if (chosen.length && chosen.every(valid))
    options.unshift({
      key: "current",
      name: "沿用工作台 · " + chosen[0].name,
      ids: chosen.map((p) => p.id),
    });
  return [...options, ...combos];
}

/** 显式选择优先。无适用的映射时只回退到已知通用场景，禁止取库中任意第一项。 */
export function resolveScenario(
  data: Library,
  kind: Kind,
  items: Ticket[],
  manual: string,
  chosen: Prompt[] = [],
) {
  const match = recommend(items, data.integration.rules);
  const options = scenarios(data, kind, chosen);
  const get = (key: string) => options.find((o) => o.key === key);
  const current = chosen.some((p) => p.body.includes(linkKey) || issueKind(p))
    ? get("current")
    : undefined;
  const fallback = (id: string) =>
    get("p:" + id) ??
    get("p:" + data.prompts.find((p) => roleOf(p) === id)?.id);
  const mapped = match.rule?.[kind];
  const option = manual
    ? get(manual)
    : (current ??
      (mapped
        ? get("c:" + mapped)
        : (fallback(kind === "task" ? "develop" : "fix") ??
          fallback(kind === "task" ? "general" : "generalFix"))));
  const uncertain =
    match.cross ||
    match.choices.length > 1 ||
    (match.unmatched && match.choices.length > 0);
  return { options, option, match, uncertain };
}

/** 场景顺序由组合决定，收藏、库排序和搜索不能改变生成顺序。 */
export function promptsById(prompts: Prompt[], ids: string[]) {
  const map = new Map(prompts.map((p) => [p.id, p]));
  return ids.flatMap((id) => map.get(id) ?? []);
}
