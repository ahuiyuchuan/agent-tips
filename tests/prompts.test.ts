/**
 * 用本地样例覆盖工单、片段和多轮流程，不连接禅道或实际工作区。
 * @author ahui
 */
import { describe, it, expect } from "vitest";
import { defaults } from "../src/data/defaults";
import initialSnapshot from "./fixtures/library-v010.json";
import {
  compose,
  starredFirst,
  reorderGroup,
  issueType,
  normalizeLinks,
  librarySchema,
  matches,
  removePrompt,
  restoreRemovedPrompt,
  restoreRemovedCombo,
  copyName,
  setShortcut,
  withCombos,
  type Prompt,
} from "../src/lib/prompts";
import { flows, flowFor, switchStage } from "../src/lib/workflow";

// 由 v0.1.0 出厂库生成，规范和资料路径已替换为示例，保留旧 ID、组合、快捷追问和字段结构。
// 迁出默认列表的模板仍可能被旧组合、项目规则和追问引用。
const previous = librarySchema.parse(initialSnapshot);
const item = (id: string): Prompt => previous.prompts.find((p) => p.id === id)!;
const task = "https://example.invalid/index.php?m=task&f=view&taskID=10";
const bug = "https://example.invalid/bug-view-12.html";
describe("工单输入", () => {
  it("任务说明标签和间距不依赖任务链接在模板中的出现顺序", () => {
    const before = {
      ...item("scope"),
      body: "{{补充需求}}\n{{禅道链接}}",
    };
    const after = {
      ...item("scope"),
      body: "{{禅道链接}}\n补充说明：{{补充需求}}",
    };
    for (const prompt of [before, after]) {
      const result = compose([prompt], {
        补充需求: "补充内容",
        禅道链接: task,
      });
      expect(
        result.segments.some((segment) => segment.label === "任务说明"),
      ).toBe(true);
    }
    expect(
      compose([after], { 补充需求: "补充内容", 禅道链接: task }).text,
    ).toBe(task + "\n\n任务说明：\n补充内容");
  });
  it("只在同一模板的相邻工单和任务说明之间补空行，保留自定义段落", () => {
    const link = { ...item("scope"), body: "{{禅道链接}}" };
    const notes = { ...link, id: "notes", body: "{{补充需求}}" };
    const values = { 禅道链接: task, 补充需求: "复核", 模块: "订单" };
    const label = "任务说明：\n复核";
    expect(compose([link, notes], values).text).toBe(task + "\n\n" + label);
    const render = (middle: string) =>
      compose([{ ...link, body: link.body + middle + notes.body }], values)
        .text;
    expect(render("\n{{模块}}\n")).toBe(task + "\n订单\n" + label);
    expect(render("\r\n")).toBe(task + "\r\n\r\n" + label);
    expect(render("\n\n\n")).toBe(task + "\n\n\n" + label);
  });
  it("按首次出现顺序去重，兼容聊天 Markdown 与 Windows 换行", () => {
    expect(
      normalizeLinks("  " + task + "\r\n[任务](" + task + ")\n\n" + bug + "\\"),
    ).toBe(task + "\n" + bug);
    expect(normalizeLinks("http\\://example.invalid/")).toBe(
      "http://example.invalid/",
    );
  });
  it("只识别类型明确的单一工单批次", () => {
    expect(issueType(task)).toBe("需求");
    expect(issueType(bug + "\nhttps://example.invalid/?bugID=1")).toBe("Bug");
    expect(issueType(task + "\n" + bug)).toBeUndefined();
    expect(issueType("https://example.invalid")).toBeUndefined();
  });
  it("禁止复制空白必填项，不输出空任务说明", () => {
    const empty = compose([item("develop")], { 禅道链接: " " });
    expect(empty.missing).toEqual(["禅道链接"]);
    const done = compose([item("develop")], { 禅道链接: task });
    expect(done.text).toContain(task + "\n\n核心要求");
    expect(done.text).not.toContain("{{");
    expect(compose([], { 补充需求: "孤立草稿" }).text).toBe("孤立草稿");
  });
  it("保留自定义变量中的特殊字符、空行和路径，不展开输入内容", () => {
    const input = "D:\\示例\\$&.md\n\n\n{{文件}}";
    const p = { ...item("scope"), body: "{{文件}}\n{{文件}}" };
    const result = compose([p, p], { 文件: input });
    expect(result.required).toEqual(["文件"]);
    expect(result.text).toBe(input + "\n" + input);
    expect(compose([{ ...p, body: "{{constructor}}" }], {}).missing).toEqual([
      "constructor",
    ]);
  });
});
describe("多轮使用", () => {
  it("需求开发、抽检、复核、收尾复用已选片段，不叠加旧主模板", () => {
    let ids = ["develop", "scope", "batch"];
    for (const [stage] of flows.需求) {
      ids = switchStage(ids, stage);
      expect(ids).toEqual([stage, "scope", "batch"]);
      const result = compose(ids.map(item), {
        禅道链接: task,
        补充需求: "验收字段",
      });
      expect(result.missing).toEqual([]);
      expect(result.text.match(/验收字段/g)).toHaveLength(1);
      expect(result.text.indexOf(item("scope").body)).toBeLessThan(
        result.text.indexOf(item("batch").body),
      );
      if (stage !== "commit") expect(result.text).toContain(task);
      else expect(result.text).toContain("不执行 Git 提交或推送");
    }
  });
  it("Bug 与文档收尾后仍能返回原流程，正文不引用工作区会话", () => {
    expect(flowFor("regression", "需求")).toBe("Bug");
    expect(flowFor("commit", "Bug")).toBe("Bug");
    expect(flowFor("docDev", "Bug")).toBe("文档");
    expect(switchStage(["taskReview", "scope", "commit"], "commit")).toEqual([
      "commit",
      "scope",
    ]);
    expect(
      compose([item("docDev")], { 说明文档路径: "D:\\测试.md" }).text,
    ).toContain("D:\\测试.md");
  });
  it("新库仅精简初始化列表，保留通用、禅道、文档主流程和完整的提交前组合", () => {
    expect(librarySchema.parse(defaults)).toEqual(defaults);
    expect(defaults.prompts).toHaveLength(17);
    expect(defaults.shortcutIds).toEqual(["changes", "files", "message"]);
    expect(defaults.combos).toEqual([
      { id: "git", name: "提交前检查", ids: ["commit", "scope"] },
    ]);
    const active = new Set(defaults.prompts.map((p) => p.id));
    const hidden = Object.values(flows).flatMap((flow) =>
      flow.flatMap(([id]) => (active.has(id) ? [] : [id])),
    );
    expect(hidden).toEqual(["sample", "bugAnalysis", "analysis", "docReview"]);
    const byId = new Map(defaults.prompts.map((p) => [p.id, p]));
    for (const [id] of flows.通用)
      expect(compose([byId.get(id)!], {}).fields).not.toContain("禅道链接");
    const submit = compose(
      defaults.combos[0].ids.map((id) => byId.get(id)!),
      {},
    );
    expect(submit.missing).toEqual([]);
    expect(submit.text.match(/重点注意：不要超出需求范围/g)).toHaveLength(1);
    expect(submit.text).toContain("不执行 Git 提交或推送");
    for (const p of defaults.prompts) {
      expect(p.body).not.toMatch(/在此粘贴|已经登录|(?:bug|task)ID=\d+/i);
      expect(p.body).not.toContain("不要搞特例，不要搞特例");
    }
  });
  it("v0.1.0 旧库无历史工单，所有流程引用可解析，保留原组合和快捷追问", () => {
    // 桌面开关沿用原值，只有已停用的自定义组合键不再进入新快照。
    expect(previous).toEqual({
      ...initialSnapshot,
      organization: expect.objectContaining({ fallbackId: "unassigned" }),
      prompts: initialSnapshot.prompts.map((p) => ({
        ...p,
        categoryId: "category:" + p.category,
        constraint: p.category === "规范",
      })),
      globalSearch: { enabled: initialSnapshot.globalSearch.enabled },
    });
    expect(previous.prompts).toHaveLength(34);
    expect(previous.shortcutIds).toEqual([
      "changes",
      "remaining",
      "files",
      "message",
    ]);
    for (const p of previous.prompts)
      expect(p.body).not.toMatch(/在此粘贴|已经登录|(?:bug|task)ID=\d+/i);
    for (const flow of Object.values(flows))
      for (const [id] of flow) expect(item(id)).toBeDefined();
    for (const combo of previous.combos) {
      const body = compose(combo.ids.map(item), { 禅道链接: task }).text;
      expect(body.match(/重点注意：不要超出需求范围/g)).toHaveLength(1);
    }
  });
  it("删除时同步移除失效引用，保留历史和原始快照", () => {
    const data = {
      ...previous,
      history: [
        {
          id: "copied",
          name: "复核",
          time: 1,
          text: "原文",
          draft: { ids: ["commit"], values: {} },
        },
      ],
    };
    const updated = removePrompt(removePrompt(data, "commit"), "scope");
    expect(updated.combos.some((c) => c.id === "git")).toBe(false);
    expect(updated.history[0].text).toBe(data.history[0].text);
    expect(updated.history[0].draft?.ids).not.toContain("commit");
    expect(updated.history[0].draft?.snapshots?.[0].body).toBe(
      item("commit").body,
    );
    expect(previous.combos).toHaveLength(4);
    expect(librarySchema.safeParse(updated).success).toBe(true);
    expect(
      librarySchema.safeParse({ ...updated, combos: previous.combos }).success,
    ).toBe(false);
  });
  it("标题和正文可同时检索，英文忽略大小写", () => {
    expect(matches(item("project"), "DEMO-MAIN 下游")).toBe(true);
    expect(matches(item("project"), "DEMO-MAIN 不存在的检索条件")).toBe(false);
  });
});
describe("快捷追问引用", () => {
  it("缺省沿用旧条目，显式空列表和已删除的内置追问不会复活", () => {
    const legacy = {
      ...removePrompt(previous, "changes"),
      shortcutIds: undefined,
    };
    expect(librarySchema.parse(legacy).shortcutIds).toEqual([
      "remaining",
      "files",
      "message",
    ]);
    expect(
      librarySchema.parse({ ...legacy, shortcutIds: [] }).shortcutIds,
    ).toEqual([]);
    expect(removePrompt(defaults, "changes").shortcutIds).not.toContain(
      "changes",
    );
  });
  it("只按标识去重，重存时保留同名提示词及其原有顺序", () => {
    const data = librarySchema.parse({
      ...defaults,
      prompts: [...defaults.prompts, { ...item("message"), id: "custom" }],
      shortcutIds: ["message", "missing", "custom", "message"],
    });
    expect(data.shortcutIds).toEqual(["message", "custom"]);
    expect(setShortcut(data.shortcutIds, "message", true)).toEqual(
      data.shortcutIds,
    );
    expect(setShortcut(data.shortcutIds, "custom", false)).toEqual(["message"]);
    expect(setShortcut(data.shortcutIds, "changes", true)).toEqual([
      "message",
      "custom",
      "changes",
    ]);
  });
  it("选填说明也可以独立填写，路径中的花括号不触发追问变量", () => {
    const p = item("changes");
    expect(compose([{ ...p, body: "继续\n{{补充需求}}" }], {}).usesNotes).toBe(
      true,
    );
    expect(
      compose([{ ...p, body: "【C:/资料/{{补充需求}}.md】" }], {}).usesNotes,
    ).toBe(false);
    expect(compose([{ ...p, body: "检查\n条件：{{条件?}}" }], {}).text).toBe(
      "检查",
    );
  });
});
it("变量独占行保留代码首尾换行，路径旁的同名变量不会重复解析", () => {
  const text = "\n  {{内容}} $&\n\n";
  const p = { ...item("changes"), body: "{{内容}}\n版本：{{版本?}}" };
  expect(compose([p], { 内容: text }).text).toBe(text);
  expect(
    compose([{ ...p, body: "【D:/{{内容}}.md】\n{{内容}}" }], { 内容: text })
      .text,
  ).toBe("【D:/{{内容}}.md】\n" + text);
  expect(compose([item("diagnose"), item("docCheck")], {}).conflict).toBe(true);
});
it("移除组合或改为不兼容类型时仅清理关联默认项，旧快照保持不变", () => {
  const rules = [
    {
      match: "Demo系统",
      name: "demo",
      enabled: true,
      exact: true,
      task: "task",
      bug: "bug",
      materials: [],
    },
  ];
  const original = {
    ...previous,
    integration: { ...previous.integration, rules },
  };
  const changed = withCombos(
    original,
    original.combos.map((c) => (c.id === "task" ? { ...c, ids: ["fix"] } : c)),
  );
  expect(changed.integration.rules[0].task).toBe("");
  expect(changed.integration.rules[0].bug).toBe("bug");
  const removed = withCombos(
    original,
    original.combos.filter((c) => c.id !== "bug"),
  );
  expect(removed.integration.rules[0].bug).toBe("");
  expect(removed.integration.rules[0].task).toBe("task");
  expect(original.integration.rules).toEqual(rules);
});

it("收藏优先，组内排序跳过筛选隐藏项，组合顺序和追问独立", () => {
  const items = [
    { id: "A" },
    { id: "B", star: true },
    { id: "C", star: true },
    { id: "D" },
    { id: "E", star: true },
  ];
  const list = starredFirst(items);
  expect(list.map((i) => i.id)).toEqual(["B", "C", "E", "A", "D"]);
  const visible = ["B", "E", "A", "D"];
  expect(reorderGroup(list, visible, "E", "B").map((i) => i.id)).toEqual([
    "E",
    "C",
    "B",
    "A",
    "D",
  ]);
  expect(reorderGroup(list, visible, "A", "B")).toBe(list);
  expect(reorderGroup(list, visible, "C", "E")).toBe(list);
  const old = librarySchema.parse(previous);
  const data = librarySchema.parse({
    ...old,
    combos: old.combos.map((c) => ({ ...c, star: c.id === "git" })),
  });
  expect(starredFirst(data.combos)[0].id).toBe("git");
  expect(data.combos[0].ids).toEqual(old.combos[0].ids);
  expect(data.shortcutIds).toEqual(old.shortcutIds);
});

it("内置约束保留范围、交互和代码归属核实要求，通用工作无需禅道", () => {
  expect(item("scope").body).toContain("重点注意：不要超出需求范围");
  expect(item("project").body).toContain("实际调用链");
  expect(item("project").body).not.toContain("指的就是v2");
  expect(item("commit").body).toContain("不执行 Git 提交或推送");
  for (const p of previous.prompts)
    expect(p.body).not.toContain("不要搞特例，不要搞特例");
  for (const [id] of flows.通用)
    expect(compose([item(id)], {}).fields).not.toContain("禅道链接");
});

describe("正文与来源区间", () => {
  it("新建未命名时的来源没有多余分隔符，正文不受影响", () => {
    const draft = { ...item("scope"), id: "", name: "", body: "试填 {{变量}}" };
    const result = compose([draft], { 变量: "原文" });
    expect(result.segments[0].section).toBe("主提示词");
    expect(result.text).toBe("试填 原文");
    expect(draft.name).toBe("");
  });

  it("内联和相邻的同名变量保留独立区间，重复正文按 ID 区分，任何装饰都不进入正文", () => {
    const body = "前 {{内容?}}{{内容}} 后\n备注：{{备注?}}\n尾";
    const value = "  开始\n    $& <b> {{字面量}}😀\n";
    const prompts = ["alpha", "beta"].map((id) => ({
      ...item("scope"),
      body,
      id,
    }));
    const result = compose(prompts, { 内容: value });
    expect(result.required).toEqual(["内容"]);
    expect(result.fields).toEqual(["内容", "备注"]);
    const expected = "前 " + value + value + " 后\n尾";
    expect(result.text).toBe(expected + "\n\n" + expected);
    const segments = result.segments;
    expect(
      segments.map((s) => result.text.slice(s.start, s.end)).join(""),
    ).toBe(result.text);
    const fills = segments.filter((s) => s.kind === "variable");
    expect(fills.map((s) => s.promptId)).toEqual([
      "alpha",
      "alpha",
      "beta",
      "beta",
    ]);
    for (const s of fills)
      expect(result.text.slice(s.start, s.end)).toBe(value);
    expect(fills.at(-1)?.section).toMatch(/^附加片段 1/);
  });
  it("保留说明的前后换行，来源只标出本次输入，链接仍按原规则规范化", () => {
    const input = "  说明\n\n第二行\n";
    const result = compose([item("develop")], {
      补充需求: input,
      禅道链接: "[任务](" + task + ")\n" + task,
    });
    for (const [kind, text] of [
      ["input", input],
      ["ticket-link", task],
    ]) {
      const segment = result.segments.find((s) => s.kind === kind)!;
      expect(result.text.slice(segment.start, segment.end)).toBe(text);
    }
  });
  it("内置名称、正文和 ID 不重复，仅复核文档与实际开发冲突", () => {
    for (const data of [defaults, previous])
      for (const key of ["name", "body", "id"] as const) {
        expect(new Set(data.prompts.map((p) => p[key].trim())).size).toBe(
          data.prompts.length,
        );
      }
    expect(compose([item("docReview"), item("docDev")], {}).conflict).toBe(
      true,
    );
    expect(compose([item("docReview"), item("scope")], {}).conflict).toBe(
      false,
    );
  });
});

it("主模板删除后项目不再套用约束，撤销只恢复尚未另行编辑的组合及规则", () => {
  const before = librarySchema.parse({
    ...previous,
    combos: [{ id: "sample", name: "组合", ids: ["general", "scope"] }],
    integration: {
      ...previous.integration,
      rules: [
        {
          name: "样例",
          match: "样例",
          enabled: true,
          exact: true,
          task: "sample",
          bug: "",
        },
      ],
    },
  });
  const removed = removePrompt(before, "general");
  expect(removed.integration.rules[0].task).toBe("");
  expect(removed.combos[0].ids).toEqual(["scope"]);
  const restored = restoreRemovedPrompt(removed, before, "general");
  expect(restored.integration.rules).toEqual(before.integration.rules);
  expect(restored.combos).toEqual(before.combos);
  removed.combos[0].name = "手动调整";
  const kept = restoreRemovedPrompt(removed, before, "general");
  expect(kept.integration.rules[0].task).toBe("");
  expect(kept.combos).toEqual(removed.combos);
});
it("副本名称按实际已有记录避重，截断不切断代理对", () => {
  const name = "中文".repeat(37) + "字📝正文";
  const first = copyName(name, []);
  expect(first.endsWith("（副本）")).toBe(true);
  expect(first.length).toBeLessThanOrEqual(80);
  expect(decodeURIComponent(encodeURIComponent(first))).toBe(first);
  expect(copyName(name, [{ ...item("scope"), name: first }])).toMatch(
    /（副本 2）$/,
  );
});

/** 先删前两项再按原顺序恢复，第二次快照里的零下标已经不可靠。 */
it("连续撤销按仍在的相邻 ID 归位，原来同名的记录不互换", () => {
  const before = {
    ...defaults,
    combos: ["a", "b", "c"].map((id) => ({ ...defaults.combos[0], id })),
  };
  const first = withCombos(before, before.combos.slice(1));
  const second = withCombos(first, first.combos.slice(1));
  const a = restoreRemovedCombo(second, before, "a");
  expect(restoreRemovedCombo(a, first, "b").combos).toEqual(before.combos);
  const prompts = defaults.prompts.slice(0, 3);
  const one = removePrompt(defaults, prompts[0].id);
  const two = removePrompt(one, prompts[1].id);
  const restored = restoreRemovedPrompt(two, defaults, prompts[0].id);
  expect(restoreRemovedPrompt(restored, one, prompts[1].id).prompts).toEqual(
    defaults.prompts,
  );
});
it("组合撤销不把重复匹配规则的旧默认值张冠李戴，不替换后来选定的组合", () => {
  const rule = {
    match: "demo",
    name: "示例",
    enabled: true,
    exact: false,
    task: "",
    bug: "",
    materials: [],
  };
  const combo = defaults.combos[0];
  const extra = { ...combo, id: "later" };
  const before = {
    ...defaults,
    combos: [combo, extra],
    integration: {
      ...defaults.integration,
      rules: [
        { ...rule, task: combo.id },
        { ...rule, bug: combo.id },
        { ...rule, name: "其他", task: combo.id },
      ],
    },
  };
  const removed = withCombos(before, [extra]);
  expect(
    restoreRemovedCombo(removed, before, combo.id).integration.rules,
  ).toEqual(before.integration.rules);
  removed.integration.rules[2].task = extra.id;
  expect(
    restoreRemovedCombo(removed, before, combo.id).integration.rules[2].task,
  ).toBe(extra.id);
});
it("撤销提示词删除保留原已归档阶段的关联，不重新绑定后来改用其他模板的阶段", () => {
  const step = defaults.organization.stages.find(
    (s) => s.promptId === "quick",
  )!;
  const before = structuredClone(defaults);
  before.organization.stages.find((s) => s.id === step.id)!.deleted = true;
  const removed = removePrompt(before, "quick");
  expect(
    restoreRemovedPrompt(removed, before, "quick").organization.stages,
  ).toEqual(before.organization.stages);
  removed.organization.stages.find((s) => s.id === step.id)!.promptId =
    "general";
  expect(
    restoreRemovedPrompt(removed, before, "quick").organization.stages,
  ).toEqual(removed.organization.stages);
});
