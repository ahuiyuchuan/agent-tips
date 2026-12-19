// @vitest-environment jsdom
/**
 * 恢复流程始终使用隔离的浏览器存储。分别验证跨模板引用、旧库、故障和工作台重建。
 * @author ahui
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { App } from "../src/App";
import { defaults } from "../src/data/defaults";
import { planReset } from "../src/lib/reset";
import { librarySchema, type WorkspaceDraft } from "../src/lib/prompts";
import { loadLibrary, resetLibrary, saveLibrary } from "../src/lib/api";
import legacyData from "./fixtures/library-v010.json";

const draft: WorkspaceDraft = {
  id: crypto.randomUUID(),
  name: "临时代码复核",
  ids: ["commit"],
  values: { 补充需求: "工作台输入" },
  mode: "all",
  include: false,
  notesOn: true,
  lastFlow: "通用",
  imported: {},
  updatedAt: 1,
  batch: { items: [], secondary: ["commit", "scope"] },
};
const backupKeys = () =>
  Object.keys(localStorage).filter((k) => k.startsWith("agent-tips.reset."));
function fixture() {
  const data = librarySchema.parse(defaults);
  const commit = data.prompts.find((p) => p.id === "commit")!;
  data.previousPrompts = [{ prompt: { ...commit }, savedAt: 1 }];
  commit.body = "单独定制的提交规范";
  data.combos.push({
    id: "custom",
    name: "自定义组合",
    ids: ["scope", "commit"],
  });
  data.shortcutIds = ["commit", "general"];
  data.integration.rules = [
    {
      name: "测试",
      match: "test",
      enabled: true,
      exact: true,
      task: "git",
      bug: "custom",
      materials: [],
    },
  ];
  data.integration.server = "https://example.org";
  data.history = [
    {
      id: "1",
      time: 1,
      name: "原文",
      text: "不可改写",
      sourceId: "commit",
      promptIds: ["commit"],
      draft: { ids: ["commit"], values: {} },
    },
  ];
  data.workspaceDrafts = [draft];
  data.theme = "dark";
  data.globalSearch.enabled = false;
  return data;
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("恢复内置模板时保留改写副本，历史、项目规则、快捷追问和两组草稿引用同步切换，重复执行不增殖", () => {
  const source = fixture();
  const { data, prompt, scenario, drafts } = planReset(source, "builtins", [
    draft,
  ]);
  const copy = prompt("commit");
  expect(copy).not.toBe("commit");
  expect(data.prompts.find((p) => p.id === copy)).toMatchObject({
    role: "commit",
    name: "全面检查与 Git 提交消息（保留）",
    body: "单独定制的提交规范",
  });
  expect(data.combos[0]).toEqual(defaults.combos[0]);
  expect(data.combos.find((c) => c.id === "custom")?.ids).toEqual([
    "scope",
    copy,
  ]);
  const rule = data.integration.rules[0];
  expect(rule.bug).toBe("custom");
  expect(rule.task).not.toBe("git");
  expect(data.combos.find((c) => c.id === rule.task)?.ids).toEqual([
    copy,
    "scope",
  ]);
  expect(scenario("c:git")).toBe("c:" + rule.task);
  expect(scenario("p:commit")).toBe("p:" + copy);
  expect(data.shortcutIds).toEqual([...defaults.shortcutIds, copy, "general"]);
  expect(data.history[0]).toMatchObject({
    text: "不可改写",
    sourceId: copy,
    promptIds: [copy],
    draft: { ids: [copy] },
  });
  expect(data.previousPrompts[0].prompt.id).toBe(copy);
  expect(data.workspaceDrafts[0].ids).toEqual([copy]);
  expect(drafts[0].batch?.secondary).toEqual([copy, "scope"]);
  expect(data.theme).toBe("dark");
  expect(planReset(data, "builtins", drafts).data).toEqual(data);
  expect(source).toEqual(fixture());
});
it("旧库已迁出的模板和追问保留，已删除的内置项补回，同名自定义仍按原 ID 使用", () => {
  const old = librarySchema.parse(legacyData);
  const removed = old.prompts.find((p) => p.id === "changes")!;
  old.prompts = old.prompts.filter((p) => p !== removed);
  old.prompts.push(
    { ...removed, id: "local", body: "自定义" },
    { ...removed, id: "other", name: removed.name + "（保留）" },
  );
  const { data } = planReset(old, "builtins", []);
  expect(data.prompts.find((p) => p.id === "remaining")).toEqual(
    old.prompts.find((p) => p.id === "remaining"),
  );
  expect(data.shortcutIds).toContain("remaining");
  expect(data.prompts.find((p) => p.id === "changes")).toEqual(
    defaults.prompts.find((p) => p.id === "changes"),
  );
  expect(data.prompts.find((p) => p.id === "local")).toMatchObject({
    name: removed.name + "（保留 2）",
    body: "自定义",
  });
});
it("恢复偏好保留连接、规则、历史与临时草稿，完整出厂重置只保留初始化数据", () => {
  const data = fixture();
  data.workspaceDrafts = [];
  data.persistDrafts = false;
  data.remember = false;
  const settings = planReset(data, "settings", [draft]).data;
  expect(settings).toEqual({
    ...data,
    theme: "system",
    globalSearch: { enabled: true },
    remember: true,
    persistDrafts: true,
    workspaceDrafts: [draft],
  });
  const result = planReset(data, "factory", [draft]);
  expect(result.data).toEqual(defaults);
  expect(result.drafts).toEqual([]);
  expect([
    result.data.prompts.length,
    result.data.combos.length,
    result.data.shortcutIds.length,
  ]).toEqual([17, 1, 3]);
});
it("版本冲突或备份写入失败时旧库仍可读取", async () => {
  const data = fixture();
  await saveLibrary(0, data);
  const reset = (revision: number) =>
    resetLibrary(revision, data, defaults, "factory", { drafts: [] });
  await expect(reset(0)).rejects.toThrow("变化");
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key.startsWith("agent-tips.reset.")) throw Error("quota");
    set.call(this, key, value);
  });
  await expect(reset(1)).rejects.toThrow("备份");
  expect(backupKeys()).toEqual([]);
  expect(await loadLibrary()).toEqual({ data, revision: 1 });
});

const button = (name: string) => screen.getByRole("button", { name });
it("关闭草稿落盘后，重置前仍保留独立工作台保存点和八份暂存，不提前写回业务库", async () => {
  const source = fixture();
  source.savedWorkspace = draft;
  source.workspaceDrafts = Array.from({ length: 8 }, (_, i) => ({
    ...draft,
    id: crypto.randomUUID(),
    name: "暂存 " + (i + 1),
  }));
  await saveLibrary(0, source);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("自定义组合");
  fireEvent.click(button("设置"));
  fireEvent.click(button("数据"));
  fireEvent.click(screen.getByRole("switch", { name: "重启后保留暂存草稿" }));
  fireEvent.click(button("关闭并清除草稿"));
  await waitFor(async () =>
    expect((await loadLibrary()).data.persistDrafts).toBe(false),
  );
  expect((await loadLibrary()).data.savedWorkspace).toBeUndefined();
  fireEvent.click(button("恢复出厂设置"));
  expect(screen.getByRole("dialog").textContent).toContain(
    "即使已关闭草稿保存",
  );
  expect(backupKeys()).toHaveLength(0);
  fireEvent.click(button("确认恢复出厂设置"));
  await screen.findByRole("dialog", { name: "恢复完成" });
  const backup = JSON.parse(localStorage.getItem(backupKeys()[0])!);
  expect(backup.session.savedWorkspace).toEqual(draft);
  expect(backup.session.drafts).toEqual(source.workspaceDrafts);
  expect(JSON.parse(backup.content).savedWorkspace).toBeUndefined();
  expect((await loadLibrary()).data.savedWorkspace).toBeUndefined();
}, 15000);

it("在实际工作台恢复内置库保留输入，恢复偏好保留自定义组合，恢复出厂后新工作台为空且旧备份可读", async () => {
  const source = fixture();
  await saveLibrary(0, source);
  localStorage.setItem("agent-tips.sidebar.collapsed", "false");
  localStorage.setItem(
    "agent-tips.zen.view",
    JSON.stringify({ kind: "bug", sort: "priority" }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { staleTime: Infinity } },
        })
      }
    >
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const field = () =>
    screen.getByLabelText("需求 / 问题描述") as HTMLTextAreaElement;
  await screen.findByText("自定义组合");
  fireEvent.change(field(), { target: { value: "未保存的业务输入" } });
  const open = () => {
    fireEvent.click(button("设置"));
    fireEvent.click(button("数据"));
  };
  const action = async (name: string) => {
    const count = backupKeys().length;
    fireEvent.click(button(name));
    expect(backupKeys()).toHaveLength(count);
    fireEvent.click(button("确认" + name));
    await screen.findByRole("dialog", { name: "恢复完成" });
    expect(backupKeys()).toHaveLength(count + 1);
    fireEvent.click(button("完成"));
  };
  open();
  await action("恢复内置提示词库");
  fireEvent.click(button("返回"));
  expect(field().value).toBe("未保存的业务输入");
  open();
  await action("恢复默认设置");
  expect((await loadLibrary()).data.combos.some((c) => c.id === "custom")).toBe(
    true,
  );
  expect(localStorage.getItem("agent-tips.sidebar.collapsed")).toBeNull();
  await action("恢复出厂设置");
  await waitFor(() => expect(field().value).toBe(""));
  expect(await loadLibrary()).toEqual({ revision: 4, data: defaults });
  expect(screen.queryByText("自定义组合")).toBeNull();
  const backups = backupKeys().map((k) => JSON.parse(localStorage.getItem(k)!));
  expect(JSON.parse(backups.find((b) => b.revision === 1).content)).toEqual(
    source,
  );
  expect(
    backups.find((b) => b.revision === 3).session.currentDraft.values,
  ).toEqual(expect.objectContaining({ 补充需求: "未保存的业务输入" }));
}, 15000);
