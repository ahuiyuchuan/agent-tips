/**
 * 纯函数验收使用保留域名和合成数据，生产包不包含样例工单。
 * @author ahui
 */
import { describe, it, expect } from "vitest";
import { defaults } from "../src/data/defaults";
import initialSnapshot from "./fixtures/library-v010.json";
import {
  appendTickets,
  matchManual,
  combinePage,
  reconcile,
  reviewLinkedTickets,
  needsTicketReview,
  snapshotTicket,
  removedTicket,
  pendingTicket,
  changedTicket,
  recommend,
  renderBatch,
  mergeTickets,
  identity,
  statusLabel,
  appendTicketReferences,
  type Ticket,
  type Kind,
} from "../src/lib/zentao";
import { resolveScenario } from "../src/lib/scenarios";
import { librarySchema, compose, validUrl } from "../src/lib/prompts";
// 测试规则与应用预设解耦，匹配合成工单的项目名称。
const demoRule = {
  match: "例子",
  name: "demo",
  enabled: true,
  exact: true,
  task: "",
  bug: "",
  materials: [],
};
// 存量库的批量场景包含不再随软件初始化的模板和组合，固定旧数据覆盖这些引用。
const previous = librarySchema.parse(initialSnapshot);
const prompts = (...ids: string[]) =>
  ids.map((id) => previous.prompts.find((p) => p.id === id)!);
const ticket = (kind: Kind, id: number): Ticket => ({
  kind,
  id,
  title: "中文{{变量}}$&<b> / " + id,
  status: "待处理",
  priority: "1",
  project: "例子",
  product: "",
  execution: "",
  deadline: "",
  link:
    "https://example.invalid/team/index.php?m=" +
    kind +
    "&f=view&" +
    kind +
    "ID=" +
    id,
});
const task = ticket("task", 1),
  bug = ticket("bug", 1);
const page = { tasks: [task], bugs: [bug], task_total: 1, bug_total: 1 };
const mixed = {
  items: [task, bug],
  secondary: ["fix", "batch"],
};

describe("工单导入与增量数据", () => {
  it("同号跨类型与部署路径独立，重复选择保留位置", () => {
    expect(mergeTickets([task, bug], [{ ...task, note: "补充" }])).toEqual([
      { ...task, note: "补充" },
      bug,
    ]);
    expect(identity(task.link)).toBe(
      identity("https://example.invalid/team/task-view-1.html"),
    );
    expect(identity(task.link)).not.toBe(
      identity("https://example.invalid/task-view-1.html"),
    );
  });
  it("分页变化、重复页和未重新核实记录均不能伪装成完整列表", () => {
    const data = combinePage(undefined, page, 1);
    expect(() => combinePage(data, page, 2)).toThrow();
    expect(() => combinePage(data, { ...page, task_total: 2 }, 2)).toThrow();
    expect(reconcile([ticket("task", 2)], data)[0].warning).toContain("移出");
    expect(
      reconcile([ticket("task", 2)], { ...data, task_total: 3 })[0].warning,
    ).toContain("尚未核实");
    const changed = reconcile(
      [{ ...task, status: "旧状态", note: "保留" }],
      data,
    )[0];
    expect(changed.warning).toContain("信息变化");
    expect(changed.note).toBe("保留");
  });
  it("未确认的信息变化经过分页缺失后仍须确认，已移出的标题不因只取到前一页而重新展示", () => {
    const complete = combinePage(undefined, page, 1);
    const partial = { ...complete, tasks: [] };
    const absent = { ...partial, task_total: 0 };
    const updated = reconcile(
      [{ ...task, title: "上次已确认", note: "原说明" }],
      complete,
    );
    const next = reconcile(updated, partial);
    expect(pendingTicket(next[0])).toBe(true);
    expect(changedTicket(next[0])).toBe(false);
    expect(changedTicket(reconcile(next, complete)[0])).toBe(true);
    const hidden = reconcile(updated, absent);
    const later = reconcile(hidden, partial);
    expect(removedTicket(later[0])).toBe(true);
    expect(later[0].note).toBe("原说明");
    expect(changedTicket(reconcile(later, complete)[0])).toBe(true);
    // 普通翻页后内容和确认范围都没有变化，无须二次确认。
    expect(
      reconcile(reconcile([task], partial), complete)[0].warning,
    ).toBeUndefined();
  });
  it("只有已关联内容可复用，同号 Bug、分页缺口和面板选择分别核实", () => {
    const complete = combinePage(undefined, page, 1);
    const absent = { ...complete, tasks: [], task_total: 0 };
    const partial = { ...absent, task_total: 1 };
    const linked = reviewLinkedTickets([task, bug], absent, false);
    expect(snapshotTicket(linked[0])).toBe(true);
    expect(linked[1]).toBe(bug);
    expect(linked.some(needsTicketReview)).toBe(false);
    expect(reviewLinkedTickets(linked, absent, false)).toBe(linked);
    expect(removedTicket(reconcile([task], absent)[0])).toBe(true);
    const later = reviewLinkedTickets(linked, partial, false);
    expect(pendingTicket(later[0])).toBe(true);
    expect(needsTicketReview(later[0])).toBe(true);
    expect(changedTicket(reviewLinkedTickets(later, complete, false)[0])).toBe(
      true,
    );
    expect(snapshotTicket(reviewLinkedTickets(later, absent, false)[0])).toBe(
      true,
    );
  });
  it("旧草稿中已移出的 Bug 仅在完整响应后恢复本地引用，同号任务不受影响", () => {
    const complete = combinePage(undefined, page, 1);
    const absent = { ...complete, bugs: [], bug_total: 0 };
    const draft = [
      task,
      { ...bug, warning: "已移出待办或失去权限，请移除", note: "核对修复" },
    ];
    const waiting = reviewLinkedTickets(draft, undefined, false);
    expect(removedTicket(waiting[1])).toBe(true);
    const restored = reviewLinkedTickets(waiting, absent, false);
    expect(restored[0].warning).toBeUndefined();
    expect(snapshotTicket(restored[1])).toBe(true);
    expect(restored[1].note).toBe("核对修复");
  });
  it("未确认的变化、编号冲突和失权记录不能借空列表转为本地副本", () => {
    const complete = combinePage(undefined, page, 1);
    const absent = { ...complete, tasks: [], task_total: 0 };
    for (const items of [
      reviewLinkedTickets([{ ...task, title: "改动前" }], complete, false),
      reviewLinkedTickets(
        [task],
        { ...complete, tasks: [{ ...task, id: 2 }] },
        false,
      ),
      reviewLinkedTickets([task], undefined, true),
    ]) {
      const hidden = reviewLinkedTickets(items, absent, false);
      expect(removedTicket(hidden[0])).toBe(true);
      expect(needsTicketReview(hidden[0])).toBe(true);
      expect(
        changedTicket(reviewLinkedTickets(hidden, complete, false)[0]),
      ).toBe(true);
    }
  });
  it("精确匹配优先、多义和跨项目都不决定代码归属", () => {
    const r = { ...demoRule, name: "a" };
    const keyword = { ...r, exact: false, name: "b" };
    expect(recommend([task], [r, keyword]).rule).toEqual(r);
    expect(recommend([task], [r, { ...r, name: "c" }]).rule).toBeUndefined();
    expect(
      recommend([task, { ...bug, project: "例子2" }], [keyword]).cross,
    ).toBe(true);
    expect(recommend([task], [{ ...r, enabled: false }]).unmatched).toBe(true);
  });
  it("多选与手填链接只生成一套正文，特殊字符和单项说明不被解析", () => {
    const input = {
      禅道链接:
        "https://example.invalid/team/task-view-1.html\n" +
        ticket("task", 3).link,
      补充需求: "全局要求",
    };
    const result = renderBatch(
      prompts("develop", "batch"),
      input,
      {
        items: [{ ...task, note: "说明 {{变量}}" }, ticket("task", 2)],
        secondary: [],
      },
      previous.prompts,
      "all",
    );
    expect(result.errors).toEqual([]);
    expect(result.text).toContain(task.title);
    expect(result.text).toContain("说明 {{变量}}");
    expect(result.text).not.toContain("task-view");
    expect(result.text.match(/taskID=/g)).toHaveLength(3);
    expect(result.text.match(/全局要求/g)).toHaveLength(1);
    expect(result.text.match(/请根据以下禅道任务/g)).toHaveLength(1);
  });
  it("批量预览统一旧版补充说明标签，并在工单链接后保留空行", () => {
    const prompt = {
      ...prompts("scope")[0],
      body: "{{禅道链接}}\n补充说明：{{补充需求}}",
    };
    const result = renderBatch(
      [prompt],
      { 补充需求: "能实打实的" },
      { items: [task], secondary: [] },
      [prompt],
      "all",
    );

    expect(result.text).toContain(task.link + "\n\n任务说明：\n能实打实的");
    expect(result.text).not.toContain("补充说明：");
  });
  it("混合分组和分别复制都能去重公共约束，不串用链接", () => {
    const render = (mode: Kind | "all") =>
      renderBatch(
        prompts("develop", "batch"),
        { 补充需求: "共同说明" },
        mixed,
        previous.prompts,
        mode,
      );
    expect(render("bug").text).not.toContain(task.link);
    expect(render("task").text).not.toContain(bug.link);
    const all = render("all");
    expect(all.text.indexOf(task.link)).toBeLessThan(
      all.text.indexOf("【禅道Bug】"),
    );
    expect(all.text.split(prompts("batch")[0].body)).toHaveLength(2);
    expect(all.text.match(/共同说明/g)).toHaveLength(1);
    expect(all.errors).toEqual([]);
  });
  it("标题、链接和自定义模板均完整保留，错误类型阻止复制", () => {
    const batch = { items: [bug], secondary: [] };
    const result = renderBatch(
      prompts("general"),
      {},
      batch,
      defaults.prompts,
      "all",
    );
    expect(result.text).toContain(bug.link);
    expect(result.text).toContain(bug.title);
    expect(
      renderBatch(prompts("develop"), {}, batch, defaults.prompts, "all").errors
        .length,
    ).toBeGreaterThan(0);
  });
});
it("仅关联工单会在原正文后追加完整标题和链接，并标记准确来源", () => {
  const baseText = "现有正文\n变量：{{原样}}";
  const result = appendTicketReferences(
    baseText,
    [{ start: 0, end: 4, kind: "prompt", label: "主提示词" }],
    [{ ...task, note: "逐行说明\n第二行" }, bug],
  );
  expect(result.text.startsWith(baseText + "\n\n")).toBe(true);
  expect(result.text).toContain("1. 【#1】" + task.title + "\n" + task.link);
  expect(result.text).toContain("单项说明：逐行说明\n第二行");
  expect(result.text).toContain("2. 【#1】" + bug.title + "\n" + bug.link);
  expect(
    result.segments
      .slice(1)
      .filter((s) => s.kind !== "separator")
      .map(({ kind }) => kind),
  ).toEqual([
    "ticket-title",
    "ticket-link",
    "ticket-note",
    "ticket-title",
    "ticket-link",
  ]);
  expect(result.text).not.toContain("<span");
  const onlyTickets = appendTicketReferences(
    "",
    [],
    [{ ...task, note: "逐行说明\n第二行" }, bug],
  );
  expect(onlyTickets.text).toBe(result.tail.text);
  expect(onlyTickets.segments).toEqual(result.tail.segments);
  expect(
    onlyTickets.segments.every(
      (s) => s.standalone === "tickets" && !s.promptId,
    ),
  ).toBe(true);
  expect(appendTicketReferences(baseText, [], []).segments).toEqual([]);
});
describe("本地独立工作台", () => {
  it("空库和长原文保持缩进与末尾换行，隐藏字段不进入正文", () => {
    const notes = "  {{路径}}\n    $&\n".repeat(5000);
    expect(compose([], { 补充需求: notes, 禅道链接: bug.link }).text).toBe(
      notes,
    );
    expect(compose([], { 补充需求: "  " }).text).toBe("");
    expect(
      compose(prompts("generalFix", "scope"), {
        补充需求: notes,
        禅道链接: bug.link,
      }).text,
    ).not.toContain(bug.link);
  });
  it("无链接通用场景独立可用，选填标题随空值移除；冲突提醒", () => {
    for (const id of [
      "general",
      "generalFix",
      "diagnose",
      "quick",
      "generalReview",
      "optimize",
      "style",
      "generalDoc",
      "commit",
    ]) {
      const result = compose(prompts(id), {});
      expect(result.missing).toEqual([]);
      expect(result.text).not.toContain("禅道链接");
    }
    const p = {
      ...prompts("general")[0],
      body: "正文\n路径：{{可选?}}\n{{必填}}\n{{补充需求}}",
    };
    const r = compose([p, ...prompts("analysis")], { 补充需求: "仅一次" });
    expect(r.text).not.toContain("路径：");
    expect(r.missing).toEqual(["必填", "禅道链接"]);
    expect(r.text.match(/仅一次/g)).toHaveLength(1);
    expect(compose(prompts("diagnose", "generalFix"), {}).conflict).toBe(true);
  });
  it("旧快照仅在缺少禅道配置时采用空站点和空规则，配置中多余字段不保存", () => {
    const parsed = librarySchema.parse({
      ...defaults,
      catalogVersion: undefined,
      integration: undefined,
    });
    expect(parsed.integration).toEqual({
      enabled: true,
      server: "",
      cache: true,
      remember: false,
      rules: [],
    });
    const saved = {
      enabled: false,
      server: "https://example.invalid/team",
      cache: false,
      remember: true,
      rules: [
        {
          ...demoRule,
          materials: [
            {
              id: "98765432-1111-4234-8888-012345678901",
              name: "Demo资料",
              variable: "文档",
              value: "示例",
            },
          ],
        },
      ],
    };
    expect(
      librarySchema.parse({
        ...defaults,
        integration: saved,
        catalogVersion: undefined,
      }).integration,
    ).toEqual(saved);
    expect(parsed.prompts).toEqual(defaults.prompts);
    expect(
      librarySchema.parse({
        ...defaults,
        integration: { ...defaults.integration, password: "test" },
      }).integration,
    ).not.toHaveProperty("password");
    expect(validUrl("http://test@example.invalid/")).toBe(false);
    expect(
      compose(prompts("develop"), { 禅道链接: "非链接" }).errors.length,
    ).toBeGreaterThan(0);
    expect(
      compose(prompts("fix"), { 禅道链接: task.link }).errors.length,
    ).toBeGreaterThan(0);
  });
});
it("状态取决于工单类型，定制状态与原始字段不改写，通用模板也校验追加链接", () => {
  expect(statusLabel({ kind: "task", status: "wait" })).toBe("未开始");
  expect(statusLabel({ kind: "bug", status: "active" })).toBe("激活");
  expect(statusLabel({ kind: "task", status: "active" })).toBe("active");
  expect(statusLabel({ kind: "bug", status: "已核实" })).toBe("已核实");
  expect(
    renderBatch(
      prompts("general"),
      { 禅道链接: "不是链接" },
      { items: [task], secondary: [] },
      defaults.prompts,
      "all",
    ).errors.length,
  ).toBeGreaterThan(0);
});

it("全量导入采用显式新顺序，单项备注冲突只提示同站同类型同编号", () => {
  const prior = [{ ...task, note: "保留" }, bug];
  const moved = appendTickets(prior, [bug, task]);
  expect(moved.items).toEqual([bug, prior[0]]);
  expect(moved.conflicts).toEqual([]);
  const next = appendTickets(prior, [{ ...task, note: "修改" }]);
  expect(next.conflicts).toEqual(["任务 #1"]);
  expect(next.items[1]).toEqual(bug);
  expect(prior[0].note).toBe("保留");
});
it("手填链接只关联已加载的同站详情地址，去重并保留顺序", () => {
  const data = combinePage(undefined, page, 1);
  const input = [
    task.link,
    bug.link,
    "https://example.invalid/team/task-view-1.html",
  ].join("\n");
  expect(matchManual(input, data, [])).toEqual([task, bug]);
  expect(matchManual(input, data, [task])).toEqual([bug]);
  expect(matchManual(task.link.replace("view", "edit"), data, [])).toEqual([]);
  expect(matchManual(task.link.replace("team", "another"), data, [])).toEqual(
    [],
  );
  expect(matchManual(input, undefined, [])).toEqual([]);
});
it("新库保留任务和 Bug 主模板，不会因场景模板迁出而误用提交前组合", () => {
  expect(resolveScenario(defaults, "task", [task], "").option?.ids).toEqual([
    "develop",
  ]);
  expect(resolveScenario(defaults, "bug", [bug], "").option?.ids).toEqual([
    "fix",
  ]);
  expect(
    resolveScenario(defaults, "task", [task], "p:analysis").option,
  ).toBeUndefined();
  expect(
    resolveScenario(defaults, "bug", [bug], "c:bug").option,
  ).toBeUndefined();
});
it("单条映射、手动选择、多义与失效场景不会误用不匹配的默认组合", () => {
  const rule = {
    ...demoRule,
    task: "task",
    bug: "bug",
  };
  const data = {
    ...previous,
    integration: { ...previous.integration, rules: [rule] },
  };
  expect(resolveScenario(data, "task", [task], "").option?.ids).toEqual(
    previous.combos[0].ids,
  );
  expect(
    resolveScenario(data, "task", [task], "p:analysis").option?.ids,
  ).toEqual(["analysis"]);
  expect(resolveScenario(data, "bug", [bug], "c:task").option).toBeUndefined();
  expect(
    resolveScenario(data, "bug", [bug], "c:deleted").option,
  ).toBeUndefined();
  data.integration.rules.push({ ...rule, name: "另一个环境" });
  const res = resolveScenario(data, "task", [task], "");
  expect(res.uncertain).toBe(true);
  expect(res.option?.ids).toEqual(["develop"]);
});

it("多工单来源精确覆盖分隔符和备注，单看 Bug 时保留正确组名，手动追加链接仅选填", () => {
  const second = ticket("task", 2);
  const items = [{ ...task, note: "多行\n  备注" }, second, bug];
  const result = renderBatch(
    prompts("develop"),
    {},
    { ...mixed, items },
    previous.prompts,
    "all",
  );
  expect(result.text).toContain(
    task.link + "\n单项说明：多行\n  备注\n\n2. 【#2】" + second.title,
  );
  expect(
    result.segments
      .filter((s) => s.kind === "ticket-link")
      .every((s) => s.promptId && !s.standalone),
  ).toBe(true);
  expect(result.required).not.toContain("禅道链接");
  expect(result.missing).not.toContain("禅道链接");
  expect(
    result.segments.map((s) => result.text.slice(s.start, s.end)).join(""),
  ).toBe(result.text);
  expect(
    result.segments
      .filter((s) => s.kind === "ticket-link")
      .map((s) => result.text.slice(s.start, s.end)),
  ).toEqual([task.link, second.link, bug.link]);
  const onlyBug = renderBatch(
    prompts("develop"),
    {},
    mixed,
    previous.prompts,
    "bug",
  );
  expect(onlyBug.text.startsWith("【禅道Bug】")).toBe(true);
  expect(onlyBug.text).not.toContain(task.link);
  expect(compose(prompts("develop"), {}).required).toContain("禅道链接");
});
