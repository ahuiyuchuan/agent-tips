/**
 * 使用合成历史覆盖去重、旧记录、搜索匹配和阶段排序。不得修改库和组合的原始顺序。
 * @author ahui
 */
import { describe, expect, it } from "vitest";
import legacy from "./fixtures/library-v010.json";
import {
  excerpt,
  findFragments,
  historyPromptIds,
  recordCopy,
} from "../src/lib/fragmentSearch";
import { librarySchema, type Library } from "../src/lib/prompts";
import { buildShare, buildBackup, restoredLibrary } from "../src/lib/packages";

// 含历史扩展阶段的本地库仍应允许按使用记录排序。
const defaults = librarySchema.parse(legacy);
const prompt = (id: string) => defaults.prompts.find((p) => p.id === id)!;
const entry = (sourceId: string, time: number, copies = 1) => ({
  id: sourceId,
  name: sourceId,
  text: sourceId,
  sourceId,
  time,
  copies,
});
const pool = ["general", "fix", "style", "scope", "optimize"].map(prompt);
const history = [
  entry("scope", 4, 7),
  entry("fix", 3, 2),
  entry("style", 2, 9),
  entry("general", 1),
];

describe("候选片段", () => {
  it("收藏和普通项各按次数排列，最近按时间，分类与范围可叠加", () => {
    expect(
      findFragments(pool, history, undefined, "", "全部", "").map((p) => p.id),
    ).toEqual(["fix", "general", "style", "scope", "optimize"]);
    expect(
      findFragments(pool, history, undefined, "", "最近", "").map((p) => p.id),
    ).toEqual(["fix", "general", "scope", "style"]);
    expect(findFragments(pool, history, undefined, "", "收藏", "Bug")).toEqual([
      prompt("fix"),
    ]);
    expect(pool.map((p) => p.id)).toEqual([
      "general",
      "fix",
      "style",
      "scope",
      "optimize",
    ]);
    expect(findFragments(pool, [], undefined, "", "最近", "")).toEqual([]);
  });
  it("准确名称优先于正文，支持多词、分类和不区分大小写", () => {
    const body = { ...prompt("fix"), body: "性能优化 SQL" };
    expect(
      findFragments(
        [body, prompt("optimize")],
        history,
        undefined,
        "性能优化",
        "全部",
        "",
      ).map((p) => p.id),
    ).toEqual(["optimize", "fix"]);
    expect(
      findFragments(
        [body, prompt("optimize")],
        history,
        undefined,
        "bug sql",
        "全部",
        "",
      ),
    ).toEqual([body]);
  });
  it("无记录时按阶段推荐，高频片段优先于推荐", () => {
    const options = ["style", "message", "regression"].map(prompt);
    const first = (id: string, records: Library["history"] = []) =>
      findFragments(options, records, prompt(id), "", "全部", "")[0].id;
    expect(first("general")).toBe("style");
    expect(first("commit")).toBe("message");
    expect(first("fix")).toBe("regression");
    expect(first("commit", history)).toBe("style");
  });
  it("旧历史按一次计算，同正文同来源累加，正文相同但模板不同不继承", () => {
    const prior = {
      id: "1",
      name: "旧组合",
      text: "正文",
      time: 1,
      draft: { ids: ["style", "style", "scope"], values: {} },
    };
    const next = { ...prior, id: "2", time: 2, promptIds: ["scope", "style"] };
    expect([...historyPromptIds(prior)]).toEqual(["style", "scope"]);
    const result = recordCopy([prior], next);
    expect(result).toEqual([{ ...next, copies: 2 }]);
    expect(
      recordCopy(result, { ...next, promptIds: ["fix"] })[0].copies,
    ).toBeUndefined();
    expect([...historyPromptIds({ ...next, promptIds: [] })]).toEqual([]);
  });
  it("统计只随历史备份，分享不携带，清空后不保留排序记录", () => {
    const data = librarySchema.parse({ ...defaults, history });
    expect(buildBackup(data).history).toBeUndefined();
    expect(restoredLibrary(defaults, buildBackup(data, true)).history).toEqual(
      history,
    );
    const shared = buildShare(data, {
      prompts: ["style"],
      shortcuts: [],
      combos: [],
    });
    expect(JSON.stringify(shared)).not.toContain('"copies"');
    expect(findFragments(pool, [], undefined, "", "最近", "")).toEqual([]);
  });
});

it("长正文相隔很远的词都可核对，检索词换序、重复和重叠不改变摘录位置", () => {
  const body =
    "开始 核对收货\n" +
    "很长的介绍".repeat(70) +
    "同步发货\n" +
    "补充".repeat(160) +
    "生成回执";
  const first = excerpt(body, "收货 发货 回执");
  expect(first).toMatch(/收货.*发货.*回执/);
  expect(first).not.toContain("\n");
  expect(first.length).toBeLessThan(160);
  expect(excerpt(body, "回执 发货 收货 收货")).toBe(first);
  expect(excerpt(body, "核对收货 收货")).toBe(excerpt(body, "核对收货"));
  expect(excerpt(body, "")).toBe(
    body.slice(0, 150).replace(/\s+/g, " ").trim(),
  );
});

it("摘要不会在边缘劈开字符，第二个完整匹配超过第一段时保留完整线索", () => {
  const gap = "正".repeat(118);
  const body = "头" + gap + "🚚尾单";
  const sample = excerpt(body, "头 尾单");
  expect(sample).toContain("尾单");
  expect(sample).not.toMatch(/[\ud800-\udfff]/u);
  expect(excerpt("示".repeat(149) + "🧪", "")).not.toMatch(/[\ud800-\udfff]/u);
  const edge = "发货" + "示".repeat(117) + "入库确认";
  expect(excerpt(edge, "入库确认 发货")).toContain("入库确认");
  expect(excerpt("🚀" + "号".repeat(5) + "复核", "复核")).not.toMatch(
    /[\ud800-\udfff]/u,
  );
});
