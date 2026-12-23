/**
 * 用随教程交付的原始 JSON 走真实的解析、组合和本地保存流程。
 * 不接入数据库、联网或读取系统凭据，任何隐式依赖默认模板的情况都应失败。
 * @author ahui
 */
import { expect, it } from "vitest";
import example from "../docs/examples/catalog.json";
import combination from "../docs/examples/combination.json";
import prompt from "../docs/examples/prompt.md?raw";
import contribute from "../docs/如何贡献提示词.md?raw";
import setup from "../docs/如何搭建自己的提示词库.md?raw";
import {
  catalogSummary,
  parseCatalog,
  refreshMessage,
} from "../src/lib/online/catalog";
import {
  compareLibrary,
  planOnline,
  requestFor,
  snapshot,
} from "../src/lib/online/import";
import { compose, librarySchema } from "../src/lib/prompts";
import { defaults } from "../src/data/defaults";

it("独立示例可用于全新来源，整套按声明顺序试填、保存且不依赖内置模板", () => {
  const catalog = parseCatalog(example);
  expect(catalog.unsupported).toBeUndefined();
  expect(catalogSummary(catalog)).toEqual({
    prompts: 3,
    combinations: 1,
    skipped: 0,
    updatedAt: example.updatedAt,
  });
  const combo = catalog.combinations[0];
  const members = combo.ids.map((id) =>
    catalog.prompts.find((p) => p.id === id)!,
  );
  expect(members.map((p) => p.name)).toEqual([
    "数据库事务及并发检查",
    "代码复核与失败路径",
    "团队开发与交付规范",
  ]);
  const request = requestFor(combo, "example", members, catalog.revision);
  expect(compose(request.templates, {}).missing).toEqual(["检查范围"]);
  const input = { 检查范围: "库存扣减与取消订单" };
  const omitted = compose(request.templates, input);
  expect(omitted.missing).toEqual([]);
  expect(omitted.text).not.toContain("补充说明");
  const result = compose(request.templates, {
    ...input,
    补充说明: "验证库存恢复",
  });
  expect(result.text).toContain(
    "请只读检查 库存扣减与取消订单 的事务边界。\n补充说明：验证库存恢复",
  );
  expect(result.text).not.toContain("{{");
  expect(result.errors).toEqual([]);
  expect(result.conflict).toBe(false);

  // 清空所有依赖后再使用真实导入映射，防止测试意外借用本地已有内容。
  const empty = librarySchema.parse({
    ...defaults,
    prompts: [],
    combos: [],
    shortcutIds: [],
  });
  const plan = planOnline(empty, request, {}, []);
  expect(plan.issues).toEqual([]);
  const saved = librarySchema.parse(plan.next);
  expect(saved.prompts).toHaveLength(3);
  expect(saved.combos[0].ids).toEqual(
    request.templates.map((p) => plan.mapping.get(p.id)),
  );
});

it("网页投稿示例与配套源文件逐项一致，特殊变量的示例可实际生成", () => {
  expect(contribute).toContain(prompt.trim());
  const json = contribute.match(/```json\n([\s\S]*?)\n```/u);
  expect(JSON.parse(json![1])).toEqual(combination);
  const template = snapshot(parseCatalog(example).prompts[2], "example");
  template.body =
    "说明：{{补充需求}}\n关联工单：{{禅道链接}}\n依据：{{说明文档路径}}";
  expect(compose([template], {}).missing).toEqual(["禅道链接", "说明文档路径"]);
  const filled = compose([template], {
    补充需求: "仅分析",
    禅道链接: "https://tickets.example/task-view-42.html",
    说明文档路径: "docs/design.md",
  });
  expect(filled.errors).toEqual([]);
  expect(filled.text).toBe(
    "任务说明：\n仅分析\n关联工单：https://tickets.example/task-view-42.html\n依据：docs/design.md",
  );
});

it("教程里的手工更新案例能识别成员和组合变化，旧本地副本保持不变", () => {
  // 教程只展示首句差异，应用替换时保留后续正文、原有署名和所有依赖。
  const [before, after] = Array.from(
    setup.matchAll(/```json\n([\s\S]*?)\n```/gu),
    (match) =>
      JSON.parse(match[1]) as Pick<
        typeof example,
        "revision" | "updatedAt" | "prompts"
      >,
  );
  const old = before.prompts[0];
  const updated = after.prompts[0];
  const initial = parseCatalog(example);
  const original = initial.prompts.find((p) => p.id === old.id)!;
  expect(initial.revision).toBe(before.revision);
  expect(initial.updatedAt).toBe(before.updatedAt);
  expect(original.body.startsWith(old.body)).toBe(true);
  expect(updated.id).toBe(old.id);
  expect(updated.version).toBe(original.version + 1);
  expect(updated.updatedAt).toBe(after.updatedAt);
  expect(after.revision).not.toBe(initial.revision);
  const item = initial.combinations[0];
  const members = compareLibrary(defaults, "team", initial).members(item);
  const plan = planOnline(
    defaults,
    requestFor(item, "team", members, initial.revision),
    {},
    [],
  );
  expect(plan.issues).toEqual([]);
  const current = parseCatalog({
    ...initial,
    revision: after.revision,
    updatedAt: after.updatedAt,
    prompts: initial.prompts.map((p) =>
      p.id === old.id
        ? {
            ...p,
            ...updated,
            body: p.body.replace(old.body, updated.body),
          }
        : p,
    ),
  });
  const compared = compareLibrary(plan.next, "team", current);
  const incoming = compared.onlineById.get(old.id)!;
  expect(compared.status(incoming)).toBe("有更新");
  expect(compared.status(current.combinations[0])).toBe("有更新");
  expect(compared.find(incoming)).toMatchObject({ body: original.body });
  expect(refreshMessage(initial, current)).toContain("更新 2 项");
});
