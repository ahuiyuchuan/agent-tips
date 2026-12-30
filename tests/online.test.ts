/**
 * 从真实导入计划验证目录、工作台快照及可分享内容的边界。只使用测试数据，不连接远端。
 * @author ahui
 */
import { expect, it } from "vitest";
import { defaults } from "../src/data/defaults";
import {
  parseCatalog,
  catalogSummary,
  refreshMessage,
  type OnlinePrompt,
  type Catalog,
} from "../src/lib/online/catalog";
import {
  requestFor,
  requestCurrent,
  compareLibrary,
  planOnline,
  snapshot,
  matchSnapshots,
  reconcileSelection,
  createAppendPlanner,
} from "../src/lib/online/import";
import {
  buildShare,
  buildBackup,
  parsePackage,
  encodePackage,
} from "../src/lib/packages";
import {
  compose,
  librarySchema,
  localReferencePaths,
} from "../src/lib/prompts";
import { importPlan } from "../src/lib/importPlan";

const first: OnlinePrompt = {
  id: "b56339ef-b9e8-4077-9446-106e396e53c8",
  name: "联调检查",
  description: "试填接口名",
  category: "复核",
  tags: ["契约"],
  author: "demo",
  version: 1,
  createdAt: "2026-12-18",
  updatedAt: "2026-12-18",
  body: "核对 {{接口名}} {{补充需求?}}",
};
const second: OnlinePrompt = {
  ...first,
  id: "1676a1d8-45db-46ff-ad6c-a479661c42b7",
  name: "风险",
  body: "登记风险",
  dependencyOnly: true,
};
const combo = {
  ...first,
  id: "d29f6d8e-6499-4378-a2fa-0a886a0d20b2",
  name: "联调与交付",
  ids: [second.id, first.id],
};
const { body: _, ...group } = combo;
const feed: Catalog = {
  schemaVersion: 1,
  revision: "a",
  updatedAt: "2026-12-18",
  prompts: [first, second],
  combinations: [group],
};
const request = (p = first, origin = "official") =>
  requestFor(p, origin, [p], "a");
const saved = () => planOnline(defaults, request(), {}, []).next;

it("新库的 17 条、3 个追问和 1 个组合都能独立使用，备份保留来源，分享包仅传用户选择的正文", () => {
  expect(defaults.prompts).toHaveLength(17);
  expect(defaults.shortcutIds).toHaveLength(3);
  expect(librarySchema.parse(defaults).combos).toHaveLength(1);
  const data = saved();
  const id = data.prompts.at(-1)!.id;
  expect(
    parsePackage(encodePackage(buildBackup(data))).prompts.at(-1),
  ).toMatchObject({ online: { origin: "official" }, passive: true });
  const item = buildShare(data, { prompts: [id], combos: [], shortcuts: [] })
    .prompts[0];
  expect(item.body).toBe(first.body);
  expect(item).not.toHaveProperty("online");
  expect(item).not.toHaveProperty("passive");
});

it("分享覆盖只修改本地副本，不丢失接收方的更新基准和路径限制", () => {
  const data = saved();
  const local = data.prompts.at(-1)!;
  const pack = buildShare(data, {
    prompts: [local.id],
    combos: [],
    shortcuts: [],
  });
  pack.prompts[0].body = "接收分享后的本地修改";
  const result = importPlan(data, pack, { p0: "replace" });
  expect(result.issues).toEqual([]);
  expect(result.next.prompts.at(-1)).toMatchObject({
    online: local.online,
    passive: true,
    id: local.id,
  });
  expect(compareLibrary(result.next, "official", feed).status(first)).toBe(
    "本地已修改",
  );
});

it("旧组合按同名同序与正文精确识别，不自动认领其他来源的副本", () => {
  const data = planOnline(
    defaults,
    requestFor(group, "official", [second, first], "a"),
    {},
    [],
  ).next;
  const combo = data.combos.at(-1)!;
  delete combo.online;
  expect(compareLibrary(data, "official", feed).status(group)).toBe("已添加");
  expect(compareLibrary(data, "team", feed).status(group)).toBe("同名组合");
  combo.ids.reverse();
  expect(compareLibrary(data, "official", feed).status(group)).toBe("同名组合");
  expect(combo.online).toBeUndefined();
});

it("混合预览只核对本地片段和填写值，远端静态路径及跨区间拼接的路径均不探测", () => {
  const p = { ...defaults.prompts[0], body: "参考【D:/local.md】" };
  const remote = snapshot(
    { ...first, body: "【D:/remote.md】\n{{文件}}\n【D:/{{文件名}}】" },
    "official",
  );
  const result = compose([p, remote], {
    文件: "【D:/input.md】",
    文件名: "name.md",
  });
  expect(localReferencePaths(result, new Map([[p.id, p]]))).toEqual([
    "D:/local.md",
    "D:/input.md",
  ]);
  expect(localReferencePaths(result, new Map())).toEqual(["D:/input.md"]);
});

it("拒绝未知协议、行为字段、重复条目、越界依赖以及可能污染变量对象的名称", () => {
  expect(parseCatalog(feed)).toEqual(feed);
  const partial = parseCatalog({
    ...feed,
    prompts: [first, { ...second, role: "future" }],
  });
  expect(partial.prompts).toEqual([first]);
  expect(partial.combinations).toEqual([]);
  // 隐藏依赖不独立展示，只统计受其影响的可见组合。可见的未知用途仍单独报告。
  expect(partial.unsupported).toEqual([group.name]);
  expect(catalogSummary(partial)).toEqual({
    prompts: 1,
    combinations: 0,
    skipped: 1,
    updatedAt: feed.updatedAt,
  });
  const visible = parseCatalog({
    ...feed,
    prompts: [first, { ...second, dependencyOnly: undefined, role: "future" }],
  });
  expect(visible.unsupported).toEqual([second.name, group.name]);
  expect(() =>
    parseCatalog({ ...feed, prompts: [{ ...first, role: "future" }, second] }),
  ).toThrow(/请更新软件/);
  for (const invalid of [
    { schemaVersion: 2 },
    { prompts: [first, first] },
    { prompts: [first] },
    { url: "file:///invalid" },
    { combinations: [{ ...group, ids: [first.id, first.id] }] },
  ])
    expect(() => parseCatalog({ ...feed, ...invalid })).toThrow();
  for (const body of [
    "{{",
    "{{__proto__}}",
    "{{constructor}}",
    "{{}}",
    "{{x??}}",
    "{{{嵌套}}}",
  ])
    expect(() =>
      parseCatalog({ ...feed, prompts: [{ ...first, body }, second] }),
    ).toThrow(/变量/);
});

it("重复添加复用本地 ID，改名仍关联，三方修改默认另存，明确更新后可回看原文", () => {
  const data = saved(),
    local = data.prompts.at(-1)!;
  expect(planOnline(data, request(), {}, []).changed).toBe(false);
  const newer = {
    ...first,
    name: "联调检查新版",
    body: "更新 {{接口名}}",
    version: 2,
  };
  const state = () => compareLibrary(data, "official", feed);
  expect(state().status(newer)).toBe("有更新");
  local.body = "个人版";
  local.star = true;
  expect(state().status(first)).toBe("本地已修改");
  expect(state().status(newer)).toBe("存在差异");
  const alternate = planOnline(data, request(newer), {}, []);
  expect(alternate.next.prompts).toHaveLength(19);
  expect(alternate.next.prompts.at(-1)?.online).toBeUndefined();
  const retry = planOnline(alternate.next, request(newer), {}, []);
  expect(retry.changed).toBe(false);
  expect(retry.rows[0].duplicateCopy).toBe(true);
  const update = planOnline(data, request(newer), { p0: "replace" }, [
    local.id,
  ]);
  expect(update.next.prompts.at(-1)).toMatchObject({
    id: local.id,
    name: newer.name,
    star: true,
    body: newer.body,
  });
  expect(update.next.previousPrompts.at(-1)?.prompt.body).toBe("个人版");
  expect(local.body).toBe("个人版");
  expect(compareLibrary(update.next, "official", feed).status(newer)).toBe(
    "已添加",
  );
});

it("相同 UUID 在两个来源不共享更新权，来源撤销及切换后旧请求立即失效", () => {
  const data = saved();
  const other = request(first, "team");
  expect(planOnline(data, other, {}, []).rows[0].conflict).toBe(true);
  expect(
    planOnline(data, other, { p0: "replace" }, []).issues.length,
  ).toBeGreaterThan(0);
  expect(requestCurrent(other, "team", feed)).toBe(true);
  expect(requestCurrent(other, "official", feed)).toBe(false);
  expect(requestCurrent(other, "team")).toBe(false);
  expect(requestCurrent(other, "team", { ...feed, revision: "b" })).toBe(false);
});

it("仅依赖发生变化时更新整套，保存顺序不变且不再反复提示更新", () => {
  const initial = planOnline(
    defaults,
    requestFor(group, "official", [second, first], "a"),
    {},
    [],
  ).next;
  const revised = { ...first, body: "版本二", version: 2 };
  const catalog = { ...feed, prompts: [revised, second] };
  expect(compareLibrary(initial, "official", catalog).status(group)).toBe(
    "有更新",
  );
  const applied = planOnline(
    initial,
    requestFor(group, "official", [second, revised], "b"),
    { p1: "replace" },
    [],
  );
  expect(applied.issues).toEqual([]);
  expect(applied.saved?.ids).toEqual(initial.combos.at(-1)?.ids);
  expect(compareLibrary(applied.next, "official", catalog).status(group)).toBe(
    "已添加",
  );
  expect(applied.next.prompts.slice(-2).map((p) => p.body)).toEqual([
    second.body,
    revised.body,
  ]);
  expect(initial.prompts.at(-1)?.body).toBe(first.body);
});

it("从本地反向追加同一条在线模板时只保留一个位置，差异需确认且不误合并其他来源", () => {
  const local = saved();
  const original = local.prompts.at(-1)!;
  const temp = snapshot(first, "official");
  const secondTemp = snapshot(second, "official");
  const candidates = [temp, secondTemp, original];
  const previous = [temp.id, secondTemp.id];
  const index = new Map(local.prompts.map((p) => [p.id, p]));
  expect(reconcileSelection(candidates, previous, index)).toEqual({
    ids: previous,
    versions: 0,
    skipped: 1,
  });
  original.body = "本地修订版";
  expect(reconcileSelection(candidates, previous, index)).toEqual({
    ids: [original.id, secondTemp.id],
    versions: 1,
    skipped: 0,
  });
  original.online!.origin = "team";
  expect(reconcileSelection(candidates, previous, index).ids).toEqual([
    ...previous,
    original.id,
  ]);
});

it("工作台临时片段按来源和正文去重，保存混合组合时一次性映射本地依赖", () => {
  const a = snapshot(first, "official"),
    b = snapshot(first, "official");
  expect(matchSnapshots([a], [b]).unique).toEqual([]);
  expect(
    matchSnapshots([a], [{ ...b, body: "不同内容" }]).versions.has(a.id),
  ).toBe(true);
  const local = defaults.prompts[0];
  const mixed = {
    workspace: true,
    templates: [local, a],
    combo: { id: "", name: "自定义", ids: [local.id, a.id] },
  };
  const plan = planOnline(defaults, mixed, {}, []);
  expect(plan.issues).toEqual([]);
  expect(plan.next.prompts).toHaveLength(18);
  expect(plan.next.combos[0].ids).toEqual([local.id, plan.mapping.get(a.id)]);
  expect(
    librarySchema.parse(plan.next).prompts.some((p) => p.id === a.id),
  ).toBe(false);
  expect(requestCurrent(mixed)).toBe(true);
});
it("刷新按可见条目及有序依赖比较，首载、改日期、仅重排、隐藏依赖和删除各有准确反馈", () => {
  const base = parseCatalog(feed);
  expect(refreshMessage(undefined, base)).toBe("已刷新当前来源");
  expect(
    refreshMessage(base, {
      ...base,
      revision: "other",
      prompts: [second, { ...first, version: 2, updatedAt: "2026-12-19" }],
    }),
  ).toBe("当前已是最新目录。");
  expect(
    refreshMessage(base, {
      ...base,
      prompts: [first, { ...second, body: "新增约束" }],
    }),
  ).toBe("目录已更新，更新 1 项。");
  expect(
    refreshMessage(base, {
      ...base,
      combinations: [{ ...group, ids: [first.id, second.id] }],
    }),
  ).toBe("目录已更新，更新 1 项。");
  const extra = { ...first, id: crypto.randomUUID() };
  expect(
    refreshMessage(base, {
      ...base,
      prompts: [extra, { ...first, body: "改变" }],
      combinations: [],
    }),
  ).toBe("目录已更新，新增 1 项，更新 1 项，移除 1 项。");
  const empty = parseCatalog({ ...feed, prompts: [], combinations: [] });
  expect(catalogSummary(empty)).toMatchObject({
    prompts: 0,
    combinations: 0,
    skipped: 0,
  });
  expect(refreshMessage(base, empty)).toBe("目录已更新，移除 2 项。");
});

it("追加预告与实际去重同源，净增、旧位置换版及不同工单类型分别计数", () => {
  const local = saved();
  const temp = snapshot(first, "official");
  const original = local.prompts.at(-1)!;
  const index = new Map(local.prompts.map((p) => [p.id, p]));
  const fromOnline = createAppendPlanner([temp], index);
  expect(fromOnline([original.id], false)).toMatchObject({
    count: 0,
    versions: 0,
    blocked: "已选",
  });
  original.body = "本地修订版";
  expect(fromOnline([original.id], false)).toMatchObject({
    count: 0,
    versions: 1,
    blocked: "",
  });
  expect(fromOnline([original.id, "scope", "scope"], true)).toMatchObject({
    count: 1,
    versions: 1,
    blocked: "",
  });
  const group = createAppendPlanner([index.get("develop")!], index);
  expect(group(["fix", "regression", "scope", "scope"], true)).toMatchObject({
    count: 1,
    conflict: true,
    ids: ["develop", "scope"],
  });
  expect(group(["fix", "regression"], true)).toMatchObject({
    count: 0,
    blocked: "无可追加项",
  });
  expect(group(["develop"], true)).toMatchObject({ count: 0, blocked: "已选" });
  expect(group(["missing"], true).blocked).toContain("失效");
});

it("保存整套组合时修订号相同也要核实组合版本、顺序及依赖类型", () => {
  const request = requestFor(group, "official", [second, first], feed.revision);
  expect(requestCurrent(request, "official", feed)).toBe(true);
  const version = structuredClone(feed);
  version.combinations[0].version++;
  expect(requestCurrent(request, "official", version)).toBe(false);
  const order = structuredClone(feed);
  order.combinations[0].ids.reverse();
  expect(requestCurrent(request, "official", order)).toBe(false);
  const deps = structuredClone(feed);
  delete deps.prompts[1].dependencyOnly;
  expect(requestCurrent(request, "official", deps)).toBe(false);
});

it("单条提升主项、同文不同来源与追加版本分别按实际目标处理", () => {
  const main = snapshot(first, "official");
  const extra = snapshot(second, "official");
  const owner = snapshot(first, "team");
  const selection = [main, extra];
  const promote = matchSnapshots(
    selection,
    [snapshot(second, "official")],
    false,
  );
  expect(promote.proposed.map((p) => p.name)).toEqual([second.name]);
  expect(promote.unchanged).toBe(false);
  const source = matchSnapshots(selection, [owner], false);
  expect(source.unchanged).toBe(false);
  expect(source.proposed[0].online?.origin).toBe("team");
  expect(source.proposed[1]).toBe(extra);
  expect(
    matchSnapshots(selection, [snapshot(first, "official")], false).unchanged,
  ).toBe(true);
  expect(
    matchSnapshots(selection, [{ ...owner, constraint: true }], true).unique,
  ).toHaveLength(1);
  expect(matchSnapshots(selection, [owner], true).unchanged).toBe(true);
  const update = snapshot({ ...second, body: "更新后的依赖" }, "official");
  const add = matchSnapshots(
    selection,
    [update, snapshot(first, "official")],
    true,
  );
  expect(add.proposed).toEqual([main, update]);
  expect(add.versions.get(extra.id)).toBe(update);
  expect(add.unique).toEqual([]);
  expect(selection[1].body).toBe(second.body);
});

it("追加对现有内容及本次输入同时去重，正文相同但用途、分类或约束不同时保留", () => {
  const sample = snapshot(first, "team");
  const selected = snapshot(second, "official");
  const extra = { ...sample, id: "local", online: undefined };
  const items = [
    sample,
    extra,
    { ...extra, id: "another-role", role: "analysis" as const },
    { ...extra, id: "another-category", category: "规范" },
    { ...extra, id: "another-constraint", constraint: true },
  ];
  const result = matchSnapshots([selected], items, true);
  expect(result.proposed.map((p) => p.id)).toEqual([
    selected.id,
    sample.id,
    "another-role",
    "another-category",
    "another-constraint",
  ]);
  expect(matchSnapshots([selected], items, false).proposed).toEqual(items);
});
