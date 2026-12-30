// @vitest-environment jsdom
/**
 * 隔离桌面 IPC 和外部网络，验证本地数据恢复、编辑及跨账号异步边界。所有工单仅为测试数据。
 * @author ahui
 */
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { toast } from "sonner";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { App } from "../src/App";
import { Preview } from "../src/components/Composer";
import baseCss from "../src/index.css?inline";
import desktopCss from "../src/styles/desktop.css?inline";
import settingsCss from "../src/styles/settings.css?inline";
import zenCss from "../src/styles/zentao.css?inline";
import controlsCss from "../src/styles/controls.css?inline";
import { useZentao } from "../src/hooks/useZentao";
import { pendingEditors } from "../src/hooks/useUnsaved";
import { useReferences } from "../src/hooks/useReferences";
import { useUpdates } from "../src/hooks/useUpdates";
import {
  changeInterface,
  rememberPage,
  resetInterface,
} from "../src/lib/interfacePrefs";
import { defaults } from "../src/data/defaults";
import {
  buildBackup,
  parsePackage,
  restoredLibrary,
} from "../src/lib/packages";
import { ImportPanel } from "../src/components/transfer/ImportPanel";
import { safetyBackup } from "../src/hooks/useImportExport";
import { importPlan } from "../src/lib/importPlan";
import { parseCatalog } from "../src/lib/online/catalog";
import { snapshot } from "../src/lib/online/import";
import { compose, librarySchema } from "../src/lib/prompts";
import onlineExample from "../docs/examples/catalog.json";
import legacyData from "./fixtures/library-v010.json";
const legacy = librarySchema.parse(legacyData);
// 历史用户的扩展阶段、旧快捷追问及项目组合仍需逐项回归，避免用精简库跳过这些路径。
function seedV010() {
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(legacy) }),
  );
}
import {
  appendTicketReferences,
  renderBatch,
  type Ticket,
} from "../src/lib/zentao";
import { TicketList } from "../src/components/zentao/TicketList";
import { loadLibrary } from "../src/lib/api";
import * as windowApi from "@tauri-apps/api/window";
// 保留真实的 CloseRequestedEvent，窗口获取函数由 Vitest 包装，避免直接改写只读的 ESM 导出。
vi.mock("@tauri-apps/api/window", async (importOriginal) => {
  const api = await importOriginal<typeof import("@tauri-apps/api/window")>();
  return { ...api, getCurrentWindow: vi.fn(api.getCurrentWindow) };
});
import desktopConfig from "../src-tauri/tauri.conf.json";
import { listen as listenDesktop } from "@tauri-apps/api/event";
vi.mock("@tauri-apps/api/event", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/event")>()),
  listen: vi.fn(),
}));
import { invoke, isTauri } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
  isTauri: vi.fn(),
}));
const ipc = vi.mocked(invoke),
  writeText = vi.fn();
const offline = vi.fn(() => {
  throw Error("offline");
});
const start = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </QueryClientProvider>,
  );
// jsdom 不计算布局，给真实 dnd-kit 键盘传感器提供分组内各行的确定位置。
// 传感器在激活事件后才订阅 document，依次等待两次键盘事件，不直接调用业务回调。
async function keyboardMoveUp(handle: HTMLElement) {
  const box = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const row = this.closest(".sort-row");
      const i = row?.parentElement
        ? Array.from(row.parentElement.children).indexOf(row)
        : 0;
      return new DOMRect(0, i * 40, 300, 40);
    });
  try {
    handle.focus();
    fireEvent.keyDown(handle, { key: " ", code: "Space" });
    await waitFor(() =>
      expect(handle.getAttribute("aria-pressed")).toBe("true"),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    fireEvent.keyDown(handle, { key: "ArrowUp", code: "ArrowUp" });
    fireEvent.keyDown(handle, { key: " ", code: "Space" });
  } finally {
    box.mockRestore();
  }
}
it("安全副本在项目规则被替换后仍可还原资料，普通导出默认不带路径", async () => {
  const data = structuredClone(defaults);
  data.integration.rules = [
    {
      match: "demo",
      name: "Demo系统",
      enabled: true,
      exact: true,
      task: "",
      bug: "",
      materials: [
        {
          id: crypto.randomUUID(),
          name: "资料",
          variable: "文档",
          value: "D:/docs/demo.md",
        },
      ],
    },
  ];
  data.history = [{ id: "local", name: "本机历史", text: "示例", time: 1 }];
  const manual = buildBackup(data);
  expect(manual.rules[0].materials).toBeUndefined();
  expect(manual.history).toBeUndefined();
  expect(restoredLibrary(data, manual).integration.rules).toEqual(
    data.integration.rules,
  );
  const key = await safetyBackup(data);
  const pack = parsePackage(localStorage.getItem(key)!);
  if (pack.type !== "backup") throw Error("安全副本格式错误");
  const restored = restoredLibrary(defaults, pack);
  expect(restored.integration.rules).toEqual(data.integration.rules);
  expect(restored.history).toEqual(data.history);
});

it("工作台的流程管理入口使用标准按钮样式", async () => {
  start();
  const manage = await screen.findByRole("button", { name: "管理流程" });
  expect(manage.classList.contains("btn")).toBe(true);
  expect(manage.classList.contains("mini")).toBe(false);
});

it("新建空流程后可立即选择，暂存再打开保留原文与选择", async () => {
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保留任务输入" } });
  fireEvent.click(button("管理流程"));
  fireEvent.click(button("新增流程"));
  fireEvent.change(screen.getByLabelText("流程名称"), {
    target: { value: "发布验收" },
  });
  fireEvent.click(button("保存"));
  await screen.findByRole("group", { name: "发布验收" });
  fireEvent.keyDown(document, { key: "Escape" });
  const trigger = await screen.findByRole("combobox", { name: "任务类型" });
  // jsdom 无布局，只替代 Radix 键盘选项定位所需的滚动。
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
  });
  try {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const option = await screen.findByRole("option", { name: "发布验收" });
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
  expect(trigger.textContent).toContain("发布验收");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.change(screen.getByLabelText("暂存名称"), {
    target: { value: "待发布" },
  });
  fireEvent.click(button("暂存当前并新建空白草稿"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const { data } = await loadLibrary();
  expect(data.workspaceDrafts[0].stageId).toBeUndefined();
  fireEvent.click(button(/草稿 · 新任务/));
  fireEvent.click(button(/^待发布/));
  await screen.findByDisplayValue("保留任务输入");
  expect(trigger.textContent).toContain("发布验收");
}, 15000);

it("恢复确认期间库版本变化时中止操作，不生成副本也不覆盖新版本", async () => {
  const save = vi.fn();
  const raw = JSON.stringify(buildBackup(defaults));
  const panel = (revision: number) => (
    <TooltipProvider>
      <ImportPanel
        data={defaults}
        transfer={{ mode: "restore", raw }}
        panelNotes="本批补充说明"
        busy={false}
        run={(action) => void action()}
        close={vi.fn()}
        revision={revision}
        save={save}
        active={[]}
        hasDraft={false}
        create={vi.fn()}
        view={vi.fn()}
      />
    </TooltipProvider>
  );
  const { rerender } = render(panel(0));
  expect(
    screen.getByText(/禅道面板尚未带入的本批补充说明不会写入安全副本/),
  ).toBeTruthy();
  fireEvent.click(button("恢复个人备份"));
  expect(screen.getByRole("dialog").textContent).toContain(
    "恢复将丢弃禅道面板尚未带入的本批补充说明",
  );
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(defaults) }),
  );
  rerender(panel(1));
  fireEvent.click(button("备份并恢复"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "本地数据已变化",
  );
  expect(save).not.toHaveBeenCalled();
  expect(Object.keys(localStorage)).toEqual(["agent-tips.library.v1"]);
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.mocked(isTauri).mockReturnValue(false);
  vi.mocked(listenDesktop).mockResolvedValue(vi.fn());
  vi.stubGlobal("fetch", offline);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  // Sonner 的通知队列跨 React 根节点存在。每个隔离库只应看到自己的查看与撤销操作。
  toast.dismiss();
  vi.unstubAllGlobals();
});

it("断网与未配置禅道时可以自由输入、复制、切换页面、保存组合并重启恢复", async () => {
  seedV010();
  const app = start();
  await screen.findByText("主提示词");
  fireEvent.click(button("移除"));
  const input = screen.getByLabelText("任务说明");
  const text = "  两行\n    $& {{链接}}";
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => {
    expect(writeText).toHaveBeenCalledWith(text);
    expect(button(/复制提示词 Ctrl/).hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(button("问题修复"));
  fireEvent.click(button(/禁止循环查询 SQL 或 API 规范/));
  fireEvent.click(button("保存为常用组合"));
  fireEvent.change(screen.getByPlaceholderText("组合名称"), {
    target: { value: "离线回归" },
  });
  fireEvent.click(button("保存"));
  await screen.findByText("离线回归");
  fireEvent.click(button("编辑预览"));
  fireEvent.change(screen.getByLabelText("临时编辑预览"), {
    target: { value: "临时内容" },
  });
  fireEvent.click(button("设置"));
  fireEvent.click(button("关于"));
  fireEvent.click(button("返回"));
  expect(
    (screen.getByLabelText("临时编辑预览") as HTMLTextAreaElement).value,
  ).toBe("临时内容");
  fireEvent.click(button("新建草稿"));
  fireEvent.click(button("放弃并新建"));
  expect((screen.getByLabelText("任务说明") as HTMLTextAreaElement).value).toBe(
    "",
  );
  app.unmount();
  start();
  await screen.findByText("离线回归");
  fireEvent.click(button("离线回归"));
  expect(screen.getByText("已选 1")).toBeTruthy();
  const { data } = await loadLibrary();
  expect(data.history[0].text).toBe(text);
  expect(data.combos[0].ids).toEqual(["generalFix", "batch"]);
  expect(ipc).not.toHaveBeenCalled();
  expect(offline).not.toHaveBeenCalled();
}, 15000);

/**
 * 仅替换桌面 IPC，保留页面、真实目录解析、导入计划、版本校验与提交后的查询更新。
 * @param catalog 隔离来源返回的原始目录，默认使用随附示例。
 * @param initial 已有的本地库，用于构造同名、复用和恢复场景。
 * @returns 可切换联网或模拟写入失败的内存快照，不接触用户数据库。
 */
function mockOnlineWorkspace(
  catalog: unknown = onlineExample,
  initial?: typeof defaults,
) {
  // Sonner 在根组件卸载后仍保留未到期的通知，隔离上一用例中的同名操作。
  toast.dismiss();
  vi.mocked(isTauri).mockReturnValue(true);
  const db = {
    enabled: true,
    revision: 0,
    failSave: false as boolean | string,
    refresh: undefined as Promise<unknown> | undefined,
  };
  let content = initial ? JSON.stringify(initial) : null;
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "load_library") return { revision: db.revision, content };
    // 进入数据页时只读取模拟路径。重置成功后也会失效并重查列表，不能把空列表模拟成读取异常。
    if (cmd === "backup_locations")
      return { data: "模拟数据", backups: "模拟备份" };
    if (cmd === "backup_list") return [];
    if (cmd === "save_library" || cmd === "reset_library") {
      const payload = args as { revision: number; content: string };
      if (payload.revision !== db.revision) throw Error("旧版本");
      if (typeof db.failSave === "string") throw db.failSave;
      if (db.failSave) throw Error("模拟写入失败");
      content = payload.content;
      db.revision++;
      return cmd === "save_library"
        ? db.revision
        : { revision: db.revision, backupPath: "测试备份" };
    }
    if (cmd === "online_settings")
      return {
        enabled: db.enabled,
        autoRefresh: false,
        current: "official",
        sources: [
          {
            id: "official",
            name: "官方精选",
            auth: "none",
            hasToken: false,
            url: "https://example.invalid/catalog.json",
          },
        ],
      };
    if (cmd === "online_cache") return null;
    if (cmd === "online_refresh")
      return {
        catalog: db.refresh ? await db.refresh : catalog,
        ticket: 10,
        checkedAt: Date.now(),
      };
  });
  return db;
}

it("在线条目可直接使用、追加、离线恢复，保存常用组合时才一次性写入依赖", async () => {
  const entry = {
    id: "d95d52df-8c77-4669-b84f-17d413536576",
    name: "测试接口边界",
    category: "复核",
    author: "demo",
    description: "交付核对",
    version: 1,
    createdAt: "2026-12-18",
    updatedAt: "2026-12-18",
    body: "检查 {{检查范围}} 的接口",
  };
  const db = mockOnlineWorkspace({
    schemaVersion: 1,
    revision: "a",
    updatedAt: "2026-12-18",
    prompts: [entry],
    combinations: [],
  });
  const app = start();
  await screen.findByText("主提示词");
  fireEvent.click(button("提示词库"));
  fireEvent.click(screen.getByRole("tab", { name: "在线提示词库" }));
  await screen.findByText(entry.name);
  fireEvent.click(button("使用 · " + entry.name));
  expect(await screen.findByLabelText("检查范围")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("检查范围"), {
    target: { value: "订单" },
  });
  fireEvent.click(button("提示词库"));
  fireEvent.click(button("追加到组合 · " + entry.name));
  expect(db.revision).toBe(0);
  fireEvent.click(button("快捷组合"));
  expect(screen.getByText("已选 0")).toBeTruthy();
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.change(screen.getByLabelText("暂存名称"), {
    target: { value: "接口交付" },
  });
  fireEvent.click(button("暂存当前并新建空白草稿"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const draft = (await loadLibrary()).data;
  expect(draft.prompts).toHaveLength(17);
  expect(draft.workspaceDrafts[0].snapshots?.[0].body).toBe(entry.body);
  app.unmount();
  db.enabled = false;
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.click(button(/^接口交付/));
  await screen.findByLabelText("检查范围");
  expect((screen.getByLabelText("检查范围") as HTMLTextAreaElement).value).toBe(
    "订单",
  );
  fireEvent.click(button("保存为常用组合"));
  fireEvent.change(screen.getByPlaceholderText("组合名称"), {
    target: { value: "订单交付" },
  });
  const before = db.revision;
  fireEvent.click(button("保存"));
  const dialog = await screen.findByRole("dialog", { name: "保存组合和依赖" });
  expect(db.revision).toBe(before);
  fireEvent.click(within(dialog).getByRole("button", { name: "保存组合" }));
  await waitFor(() => expect(db.revision).toBe(before + 1));
  const saved = (await loadLibrary()).data;
  expect(saved.prompts).toHaveLength(18);
  expect(saved.combos.find((c) => c.name === "订单交付")?.ids).toEqual([
    saved.prompts.find((p) => p.online?.id === entry.id)?.id,
  ]);
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "online_refresh"),
  ).toHaveLength(1);
  expect(offline).not.toHaveBeenCalled();
}, 15000);

// 通过实际页面切换进入目录。检查本地筛选时先在本地页签设置，再走同一条在线路径。
async function openOnlineRow(name: string, filter = false) {
  start();
  fireEvent.change(await screen.findByLabelText("任务说明"), {
    target: { value: "保留测试工作台" },
  });
  fireEvent.click(button("提示词库"));
  if (filter) {
    fireEvent.change(
      screen.getByPlaceholderText("搜索提示词名称、分类或正文"),
      {
        target: { value: "隐藏新增的副本" },
      },
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: "提示词分类" })).getByRole(
        "button",
        { name: "收藏" },
      ),
    );
  }
  fireEvent.click(screen.getByRole("tab", { name: "在线提示词库" }));
  return within(await screen.findByRole("group", { name: name + "的操作" }));
}

// 列表添加才使用外部通知，模态详情中的操作在弹窗内验证。
async function viewSavedNotice(message: string) {
  const notice = await screen.findByText(message);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const view = within(notice.closest("li")!).getByRole("button", {
    name: "查看",
  });
  view.focus();
  expect(document.activeElement).toBe(view);
  fireEvent.click(view);
}

it("在线详情另存副本后，查看打开真实写入的本地 ID，保留收藏筛选和工作台", async () => {
  const entry = onlineExample.prompts[2];
  const initial = structuredClone(defaults);
  initial.prompts.push({
    id: "local-original",
    name: entry.name,
    category: "复核",
    body: "保留原版",
    star: false,
  });
  mockOnlineWorkspace(onlineExample, initial);
  await openOnlineRow(entry.name, true);
  fireEvent.click(
    within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
      entry.name,
    ),
  );
  const trial = screen.getByLabelText("检查范围");
  fireEvent.change(trial, { target: { value: "保存前试填" } });
  fireEvent.click(button("查看差异"));
  const diff = within(
    await screen.findByRole("dialog", { name: "查看提示词差异" }),
  );
  fireEvent.click(diff.getByRole("button", { name: "另存副本" }));
  const notice = await screen.findByText("已添加到本地提示词库");
  expect(notice.closest('[role="dialog"]')).toBeTruthy();
  const view = button("查看本地版本");
  view.focus();
  expect(document.activeElement).toBe(view);
  fireEvent.click(view);
  const copy = (await loadLibrary()).data.prompts.find(
    (p) => p.online?.id === entry.id,
  )!;
  expect(copy.name).toBe(entry.name + "（导入）");
  expect([entry.id, "local-original"]).not.toContain(copy.id);
  const editor = within(
    await screen.findByRole("dialog", { name: "编辑提示词" }),
  );
  expect((editor.getByLabelText("名称") as HTMLInputElement).value).toBe(
    copy.name,
  );
  const body = editor.getByLabelText("提示词正文") as HTMLTextAreaElement;
  expect(body.value).toBe(entry.body);
  fireEvent.change(body, { target: { value: "只改副本" } });
  fireEvent.click(editor.getByRole("button", { name: "保存提示词" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "编辑提示词" })).toBeNull(),
  );
  expect(screen.getByDisplayValue("保存前试填")).toBe(trial);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }),
  );
  // 保存本地副本并不表示试填内容已经使用，关闭时必须能返回现场。
  fireEvent.click(await screen.findByRole("button", { name: "继续填写" }));
  expect(screen.getByDisplayValue("保存前试填")).toBe(trial);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }),
  );
  fireEvent.click(button("放弃"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    screen
      .getByRole("tab", { name: "在线提示词库" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "本地提示词库" }));
  const { data } = await loadLibrary();
  expect(data.prompts.find((p) => p.id === copy.id)?.body).toBe("只改副本");
  expect(data.prompts.find((p) => p.id === "local-original")?.body).toBe(
    "保留原版",
  );
  expect(
    screen
      .getByRole("tab", { name: "本地提示词库" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getByDisplayValue("隐藏新增的副本")).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "提示词分类" }))
      .getByRole("button", { name: "收藏" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(button("快捷组合"));
  expect(screen.getByDisplayValue("保留测试工作台")).toBeTruthy();
}, 15000);

it("在线组合通知定位同名新组合，按目录顺序引用两个新 ID 和已复用的本地 ID", async () => {
  const [common, review, check] = onlineExample.prompts;
  const combo = onlineExample.combinations[0];
  const initial = structuredClone(defaults);
  initial.prompts.push({
    id: "local-standard",
    name: common.name,
    category: "规范",
    body: common.body,
    star: true,
  });
  initial.combos[0].name = combo.name;
  const db = mockOnlineWorkspace(onlineExample, initial);
  const row = await openOnlineRow(combo.name);
  fireEvent.click(
    row.getByRole("button", { name: "同名组合 · " + combo.name }),
  );
  const diff = within(
    await screen.findByRole("dialog", { name: "保存组合和依赖" }),
  );
  fireEvent.click(diff.getByRole("button", { name: "保存组合" }));
  await viewSavedNotice("已保存到常用组合");
  const { data } = await loadLibrary();
  expect(db.revision).toBe(1);
  expect(data.prompts).toHaveLength(initial.prompts.length + 2);
  const saved = data.combos.find((c) => c.online?.id === combo.id)!;
  expect(saved.name).toBe(combo.name + "（导入）");
  expect([combo.id, initial.combos[0].id]).not.toContain(saved.id);
  expect(saved.ids).toEqual([
    data.prompts.find((p) => p.online?.id === check.id)?.id,
    data.prompts.find((p) => p.online?.id === review.id)?.id,
    "local-standard",
  ]);
  const editor = within(
    await screen.findByRole("dialog", { name: "编辑组合" }),
  );
  expect((editor.getByLabelText("组合名称") as HTMLInputElement).value).toBe(
    saved.name,
  );
  const order = editor.getByLabelText("已选提示词顺序");
  expect(
    within(order)
      .getAllByText((text) =>
        [common.name, review.name, check.name].includes(text),
      )
      .map((el) => el.textContent),
  ).toEqual([check.name, review.name, common.name]);
  fireEvent.click(editor.getByRole("button", { name: "取消" }));
  fireEvent.click(button("快捷组合"));
  expect(screen.getByDisplayValue("保留测试工作台")).toBeTruthy();
}, 15000);

it("在线同名复用精确内容的导入副本，不重复写入或打开另一份同名记录", async () => {
  const entry = onlineExample.prompts[1];
  const initial = structuredClone(defaults);
  initial.prompts.push(
    {
      id: "local-original",
      name: entry.name,
      category: "复核",
      body: "内容不同",
      star: false,
    },
    {
      id: "local-copy",
      name: entry.name + "（导入）",
      category: "复核",
      body: entry.body,
      star: false,
    },
  );
  const db = mockOnlineWorkspace(onlineExample, initial);
  const row = await openOnlineRow(entry.name);
  fireEvent.click(
    row.getByRole("button", { name: "同名提示词 · " + entry.name }),
  );
  const editor = within(
    await screen.findByRole("dialog", { name: "编辑提示词" }),
  );
  expect((editor.getByLabelText("名称") as HTMLInputElement).value).toBe(
    entry.name + "（导入）",
  );
  expect(db.revision).toBe(0);
  expect(screen.queryByText("已添加到本地提示词库")).toBeNull();
}, 15000);

it("在线已关联提示词显式更新后，查看仍定位原 ID 并显示新正文", async () => {
  const initial = structuredClone(defaults);
  const old = parseCatalog(onlineExample).prompts[1];
  const local = {
    ...snapshot(old, "official"),
    id: "local-review",
    star: true,
  };
  initial.prompts.push(local);
  const next = structuredClone(onlineExample);
  next.revision = "team-demo-2";
  next.prompts[1].version++;
  next.prompts[1].body += "\n另附一条回归验证。";
  mockOnlineWorkspace(next, initial);
  const row = await openOnlineRow(old.name);
  fireEvent.click(row.getByRole("button", { name: "有更新 · " + old.name }));
  const diff = within(
    await screen.findByRole("dialog", { name: "查看提示词差异" }),
  );

  // jsdom 缺少滚动布局。只在下拉菜单通过键盘选项时替代滚动，保留真实的选择和提交路径。
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
  });
  try {
    const trigger = diff.getByRole("combobox", { name: "处理 " + old.name });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const option = await screen.findByRole("option", { name: "更新本地" });
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
    fireEvent.click(await diff.findByRole("button", { name: "确认更新" }));
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
  await viewSavedNotice("已更新本地提示词");
  const { data } = await loadLibrary();
  expect(data.prompts).toHaveLength(initial.prompts.length);
  expect(data.prompts.find((p) => p.id === local.id)).toMatchObject({
    body: next.prompts[1].body,
    star: true,
    online: { id: old.id, version: next.prompts[1].version },
  });
  const editor = within(
    await screen.findByRole("dialog", { name: "编辑提示词" }),
  );
  expect(
    (editor.getByLabelText("提示词正文") as HTMLTextAreaElement).value,
  ).toBe(next.prompts[1].body);
}, 15000);

it("在线添加写入失败时没有成功通知，可以重试，删除后旧按钮不能重开编辑器", async () => {
  const db = mockOnlineWorkspace();
  const entry = onlineExample.prompts[1];
  const row = await openOnlineRow(entry.name);
  db.failSave = true;
  fireEvent.click(
    row.getByRole("button", { name: "添加到本地提示词库 · " + entry.name }),
  );
  await screen.findByText(/保存失败/);
  expect(db.revision).toBe(0);
  expect(screen.queryByText("已添加到本地提示词库")).toBeNull();
  db.failSave = false;
  fireEvent.click(
    row.getByRole("button", { name: "添加到本地提示词库 · " + entry.name }),
  );
  const view = await pendingView();
  expect(db.revision).toBe(1);
  fireEvent.click(screen.getByRole("tab", { name: "本地提示词库" }));
  await chooseAction(entry.name + "的更多操作", "删除提示词");
  fireEvent.click(button("删除"));
  await screen.findByText("已删除提示词「" + entry.name + "」");
  await view();
  expect(await screen.findByText("该本地内容已移除")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(db.revision).toBe(2);
}, 15000);

// 保留退出动画前的原通知回调，模拟点击迟于删除或重置完成到达，验证回调自身也检查当前库。
async function pendingView() {
  const message = "已添加到本地提示词库";
  await screen.findByText(message);
  const notice = toast
    .getToasts()
    .find((t) => "title" in t && t.title === message);
  const action = notice && "action" in notice && notice.action;
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw Error("没有查看操作");
  return () =>
    act(async () => action.onClick({} as React.MouseEvent<HTMLButtonElement>));
}

it.each(["恢复默认设置", "恢复出厂设置"])(
  "在线添加后执行%s，迟到的查看操作失效",
  async (label) => {
    mockOnlineWorkspace();
    const entry = onlineExample.prompts[0];
    const row = await openOnlineRow(entry.name);
    fireEvent.click(
      row.getByRole("button", { name: "添加到本地提示词库 · " + entry.name }),
    );
    const view = await pendingView();
    fireEvent.click(button("设置"));
    fireEvent.click(button("数据"));
    fireEvent.click(button(label));
    fireEvent.click(button("确认" + label));
    await screen.findByRole("dialog", { name: "恢复完成" });
    fireEvent.click(button("完成"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = await loadLibrary();
    expect(saved.data.prompts.some((p) => p.online?.id === entry.id)).toBe(
      label === "恢复默认设置",
    );
    await view();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("该本地内容已移除")).toBeNull();
    expect(await loadLibrary()).toEqual(saved);
  },
  15000,
);

it("编辑草稿内的临时版本只创建独立副本，工作台切换到新 ID 并保留填写值", async () => {
  const temp = {
    id: "temp-" + crypto.randomUUID(),
    name: "测试原稿",
    star: false,
    category: "复核",
    body: "对照 {{检查范围}}",
    passive: true,
  };
  const draft = {
    id: crypto.randomUUID(),
    name: "临时条目",
    snapshots: [temp],
    ids: [temp.id],
    mode: "all",
    include: false,
    notesOn: true,
    lastFlow: "通用",
    values: { 检查范围: "测试模块" },
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, workspaceDrafts: [draft] }),
    }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.click(button(/^临时条目/));
  await screen.findByLabelText("检查范围");
  fireEvent.click(button("编辑"));
  const editor = await screen.findByRole("dialog", {
    name: "编辑并另存为本地提示词",
  });
  fireEvent.change(within(editor).getByLabelText("名称"), {
    target: { value: "独立条目" },
  });
  fireEvent.click(button("另存并使用"));
  await screen.findByRole("button", { name: "独立条目" });
  const saved = (await loadLibrary()).data;
  expect(saved.prompts).toHaveLength(18);
  expect(saved.prompts[0].id).not.toBe(temp.id);
  expect(saved.prompts[0].passive).toBe(true);
  // 切换草稿会从暂存列表取出当前项。重新暂存后只应保留新的本地 ID。
  expect(saved.workspaceDrafts).toHaveLength(0);
  expect((screen.getByLabelText("检查范围") as HTMLTextAreaElement).value).toBe(
    "测试模块",
  );
  fireEvent.click(button(/草稿 · 临时条目/));
  fireEvent.click(button("暂存当前并新建空白草稿"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const stored = (await loadLibrary()).data.workspaceDrafts[0];
  expect(stored.ids).toEqual([saved.prompts[0].id]);
  expect(stored.snapshots).toBeUndefined();
}, 15000);

it("本机草稿保存失败时保留工作台和暂存对话框", async () => {
  const data = { ...defaults, persistDrafts: true, workspaceDrafts: [] };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
  try {
    start();
    const notes = (await screen.findByLabelText(
      "任务说明",
    )) as HTMLTextAreaElement;
    fireEvent.change(notes, { target: { value: "不可丢失的草稿内容" } });
    fireEvent.click(button(/草稿 · 当前草稿/));
    fireEvent.change(screen.getByLabelText("暂存名称"), {
      target: { value: "需求 A" },
    });
    fireEvent.click(button("暂存当前并新建空白草稿"));
    await screen.findByText(/保存失败/);
    expect(notes.value).toBe("不可丢失的草稿内容");
    expect(screen.getByRole("dialog", { name: "工作台草稿" })).toBeTruthy();
  } finally {
    write.mockRestore();
  }
}, 15000);

it("草稿已满时仍能切换到现有草稿并暂存当前填写", async () => {
  const drafts = Array.from({ length: 8 }, (_, index) => ({
    id: crypto.randomUUID(),
    name: "容量草稿 " + (index + 1),
    updatedAt: index + 1,
    ids: ["general"],
    mode: "all" as const,
    include: false,
    notesOn: true,
    lastFlow: "通用" as const,
    values: { 补充需求: "恢复的草稿 " + (index + 1) },
    imported: {},
  }));
  const data = {
    ...defaults,
    persistDrafts: true,
    workspaceDrafts: drafts,
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  start();
  const notes = (await screen.findByLabelText(
    "任务说明",
  )) as HTMLTextAreaElement;
  fireEvent.change(notes, { target: { value: "切换前的工作台内容" } });
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.click(screen.getAllByRole("button", { name: /容量草稿 1/ })[0]);
  fireEvent.click(button("暂存并切换"));
  // 不同草稿各自重建界面，必须检查当前可见表单及实际持久化结果，不能读取上个任务已卸载的输入框。
  await waitFor(() =>
    expect(screen.getByLabelText("任务说明")).toHaveProperty(
      "value",
      "恢复的草稿 1",
    ),
  );
  const saved = (await loadLibrary()).data;
  expect(saved.savedWorkspace?.id).toBe(drafts[0].id);
  expect(saved.workspaceDrafts).toHaveLength(8);
  expect(
    saved.workspaceDrafts.some(
      (item) => item.values.补充需求 === "切换前的工作台内容",
    ),
  ).toBe(true);
  expect(await screen.findByText(/已切换到「容量草稿 1」草稿/)).toBeTruthy();
}, 15000);

it("跨账号恢复草稿时清除工单关联和手改的旧账号预览", async () => {
  const ticketLink = "https://old.invalid/task-view-7.html";
  const manualLink = "https://old.invalid/manual";
  const draft = {
    id: crypto.randomUUID(),
    name: "其他账号的草稿",
    updatedAt: 1,
    ids: ["general"],
    batch: {
      items: [
        {
          id: 7,
          title: "旧账号内部任务标题",
          link: ticketLink,
          status: "doing",
          priority: "1",
          project: "项目",
          product: "",
          execution: "",
          deadline: "",
          kind: "task" as const,
        },
      ],
      secondary: [],
    },
    mode: "all" as const,
    include: true,
    notesOn: true,
    lastFlow: "通用" as const,
    values: {
      禅道链接: ticketLink,
      补充需求: "仍可保留的手动说明",
    },
    override: {
      base: "原预览",
      text: "旧账号内部任务标题\n手工编辑后的预览",
      fromBatch: true,
    },
    imported: { 禅道链接: manualLink },
    zenServer: "https://old.invalid",
    zenAccount: "old-account",
  };
  const data = {
    ...defaults,
    persistDrafts: true,
    workspaceDrafts: [draft],
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  start();
  await screen.findByLabelText("任务说明");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.click(screen.getAllByRole("button", { name: /其他账号的草稿/ })[0]);
  await screen.findByText(/临时预览包含未核实的工单内容，已清除/);
  expect(screen.queryByLabelText("临时编辑预览")).toBeNull();
  expect(screen.queryByText("旧账号内部任务标题")).toBeNull();
  expect(screen.getByDisplayValue("仍可保留的手动说明")).toBeTruthy();
}, 15000);

it("空库从列表新建提示词沿用改名后的需求分类", async () => {
  const data = structuredClone(defaults);
  data.prompts = [];
  data.combos = [];
  data.shortcutIds = [];
  data.organization.categories.find((c) => c.id === "category:需求")!.name =
    "产品设计";
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  start();
  fireEvent.click(await screen.findByRole("button", { name: /^提示词库/ }));
  const empty = await screen.findByText("还没有提示词");
  fireEvent.click(within(empty).getByRole("button", { name: "新建提示词" }));
  expect(screen.getByRole("combobox", { name: "分类" }).textContent).toContain(
    "产品设计",
  );
  fireEvent.click(button("取消"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(within(empty).getByRole("button", { name: "新建提示词" }));
  fireEvent.click(button("自定义"));
  fireEvent.change(screen.getByLabelText("自定义分类"), {
    target: { value: "功能测试" },
  });
  fireEvent.click(button("取消"));
  fireEvent.click(button("继续编辑"));
  expect(screen.getByLabelText("自定义分类")).toHaveProperty(
    "value",
    "功能测试",
  );
});

it("创建自定义分类后可筛选、复用并从该分类新建提示词", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/^提示词库/));
  fireEvent.click(button("新建提示词"));
  fireEvent.change(screen.getByPlaceholderText("为提示词起个名字"), {
    target: { value: "调优记录" },
  });
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "调优测试" },
  });
  fireEvent.click(button("自定义"));
  const field = screen.getByLabelText("自定义分类");
  fireEvent.change(field, { target: { value: "全部" } });
  expect(button("保存提示词")).toHaveProperty("disabled", true);
  fireEvent.change(field, { target: { value: "  性能调优  " } });
  fireEvent.click(button("保存提示词"));
  await screen.findByText("调优记录");
  fireEvent.click(button("性能调优"));
  expect((await loadLibrary()).data.prompts[0].category).toBe("性能调优");
  fireEvent.click(button("新建提示词"));
  expect(screen.getByRole("combobox", { name: "分类" }).textContent).toContain(
    "性能调优",
  );
}, 15000);

it("未连接网络时新建、搜索、收藏、编辑、删除与剪贴板失败处理", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/^提示词库/));
  fireEvent.click(button("新建提示词"));
  fireEvent.change(screen.getByPlaceholderText("为提示词起个名字"), {
    target: { value: "本地示例" },
  });
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "输入 {{路径}}\n{{说明?}}" },
  });
  fireEvent.click(button("保存提示词"));
  await screen.findByText("本地示例");
  fireEvent.change(screen.getByPlaceholderText("搜索提示词名称、分类或正文"), {
    target: { value: "本地示例" },
  });
  fireEvent.click(button("收藏 · 本地示例"));
  await screen.findByRole("button", { name: "取消收藏 · 本地示例" });
  fireEvent.click(screen.getByText("本地示例"));
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "可独立复制" },
  });
  fireEvent.click(button("保存提示词"));
  await screen.findByText("可独立复制");
  writeText.mockRejectedValueOnce(Error("denied"));
  fireEvent.click(button(/复制原文/));
  await screen.findByText("复制失败，请手动选择正文");
  expect((await loadLibrary()).data.history).toHaveLength(0);
  fireEvent.click(button("关闭"));
  fireEvent.pointerDown(button("本地示例的更多操作"), {
    button: 0,
    ctrlKey: false,
  });
  if (!screen.queryByText("删除提示词"))
    fireEvent.keyDown(button("本地示例的更多操作"), { key: "Enter" });
  fireEvent.click(await screen.findByText("删除提示词"));
  fireEvent.click(button("删除"));
  await waitFor(() => expect(screen.queryByText("本地示例")).toBeNull());
  expect(offline).not.toHaveBeenCalled();
  expect(ipc).not.toHaveBeenCalled();
}, 15000);

const auth = {
  account: "test",
  password: "",
  allow_http: false,
  restore: true,
};
const config = { ...defaults.integration, server: "https://example.invalid" };

it("未配置服务器时即使选择记住账号和密码也不会尝试连接示例地址", () => {
  vi.mocked(isTauri).mockReturnValue(true);
  renderHook(() =>
    useZentao({ ...defaults.integration, remember: true }, vi.fn()),
  );
  expect(ipc).not.toHaveBeenCalled();
});
const page = { tasks: [], bugs: [], task_total: 0, bug_total: 0 };
it("账号切换忽略旧请求，页面复用不重复查询，超时保留缓存而过期隐藏旧列表", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const { result } = renderHook(() => useZentao(config, vi.fn()));
  ipc.mockResolvedValueOnce({ generation: 1, account: "a" });
  await act(() => result.current.login(auth));
  let complete!: (v: unknown) => void;
  ipc.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  let first!: Promise<void>;
  act(() => {
    first = result.current.load("enter");
    void result.current.load("refresh");
  });
  expect(ipc).toHaveBeenCalledTimes(2);
  ipc.mockResolvedValueOnce({ generation: 2, account: "b" });
  await act(() => result.current.login(auth));
  await act(async () => {
    complete(page);
    await first;
  });
  expect(result.current.session?.account).toBe("b");
  expect(result.current.data).toBeUndefined();
  ipc.mockResolvedValueOnce(page);
  await act(() => result.current.load("enter"));
  await act(() => result.current.load("enter"));
  expect(ipc).toHaveBeenCalledTimes(4);
  ipc.mockRejectedValueOnce("请求超时");
  await act(() => result.current.load("refresh"));
  expect(result.current.error).toContain("超时");
  // 临时离线保留已授权的缓存和分页。明确过期后不能继续显示旧内容。
  expect(result.current.data).toMatchObject(page);
  expect(result.current.data?.page).toBeGreaterThanOrEqual(1);
  expect(result.current.data?.time).toEqual(expect.any(Number));
  ipc.mockRejectedValueOnce("禅道登录已过期，请重新登录");
  await act(() => result.current.load("refresh"));
  expect(result.current.data).toBeUndefined();
  expect(result.current.restricted).toBe(true);
  expect(result.current.session?.account).toBe("b");
  expect(result.current.expired).toBe(true);
  ipc.mockRejectedValueOnce("登录失败");
  await expect(result.current.login(auth)).rejects.toBe("登录失败");
  ipc.mockResolvedValueOnce({ generation: 4, account: "a" });
  await act(() => result.current.login(auth));
  await act(() => result.current.logout());
  expect(result.current.session).toBeUndefined();
});

it("记住账号和密码时启动自动校验已保存令牌，覆盖 HTTPS 与已授权的 HTTP 站点", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockResolvedValueOnce({ generation: 3, account: "demo" });
  const https = {
    ...config,
    server: "https://zentao.example.invalid",
    remember: true,
  };
  const secure = renderHook(() => useZentao(https, vi.fn()));
  await waitFor(() =>
    expect(secure.result.current.session?.account).toBe("demo"),
  );
  expect(ipc).toHaveBeenCalledWith("zen_login", {
    input: {
      account: "",
      password: "",
      allow_http: false,
      restore: true,
      remember: true,
      server: "https://zentao.example.invalid",
    },
  });
  secure.unmount();

  ipc.mockClear();
  ipc.mockResolvedValueOnce({ generation: 4, account: "demo" });
  const http = { ...https, server: "http://zentao.example.invalid" };
  const insecure = renderHook(() => useZentao(http, vi.fn()));
  await waitFor(() =>
    expect(insecure.result.current.session?.account).toBe("demo"),
  );
  expect(ipc).toHaveBeenCalledWith("zen_login", {
    input: {
      account: "",
      password: "",
      allow_http: false,
      restore: true,
      remember: true,
      server: "http://zentao.example.invalid",
    },
  });
  insecure.unmount();
});

it("用户主动检查更新时区分空仓库、限流与新版本，抑制连击", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const { result } = renderHook(() => useUpdates());
  expect(ipc).not.toHaveBeenCalled();
  ipc.mockResolvedValueOnce(null);
  await act(async () => {
    await Promise.all([result.current.check(), result.current.check()]);
  });
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(result.current.release).toBeNull();
  ipc.mockRejectedValueOnce("GitHub 限制访问");
  await act(() => result.current.check());
  expect(result.current.error).toContain("限制");
  ipc.mockResolvedValueOnce({ newer: true, version: "2.0.0" });
  await act(() => result.current.check());
  expect(result.current.release?.newer).toBe(true);
});
it("桌面 IPC 隔离样例验证同号混选、两处入口、跨类型复制及退出隔离", async () => {
  const data = {
    ...defaults,
    remember: false,
    integration: { ...config, server: "https://example.invalid", rules: [] },
  };
  const issue = {
    id: 1,
    title: "任务样例",
    status: "待处理",
    priority: "1",
    project: "P",
    execution: "",
    product: "",
    deadline: "",
    link: "https://example.invalid/task-view-1.html",
  };
  const bug = {
    ...issue,
    title: "缺陷样例",
    link: "https://example.invalid/bug-view-1.html",
  };
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "load_library":
        return { revision: 1, content: JSON.stringify(data) };
      case "zen_login":
        return {
          generation: 1,
          name: "示例",
          account: "demo",
          server: data.integration.server,
        };
      case "zen_list":
        return { tasks: [issue], bugs: [bug], task_total: 1, bug_total: 1 };
      case "open_link":
      case "zen_logout":
        return;
      default:
        throw Error("意外调用");
    }
  });
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("我的禅道"));
  fireEvent.click(button("前往任务来源"));
  fireEvent.change(screen.getByLabelText("登录账号"), {
    target: { value: "demo" },
  });
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "样例" },
  });
  fireEvent.click(button("登录"));
  await screen.findByText(/已登录 ·/);
  fireEvent.click(button("我的禅道"));
  const row = await screen.findByRole("button", {
    name: /在浏览器打开任务 #1/,
  });
  expect(document.querySelector("[title]")).toBeNull();
  fireEvent.click(row);
  expect(ipc).toHaveBeenCalledWith("open_link", {
    target: "task",
    id: 1,
    generation: 1,
  });
  expect(ipc).not.toHaveBeenCalledWith("open_reference", expect.anything());
  expect(fireEvent.contextMenu(row)).toBe(false);
  fireEvent.click(await screen.findByRole("menuitem", { name: "选择此项" }));
  expect(
    (screen.getByLabelText(/^选择 #1 · (任务|Bug)$/) as HTMLInputElement)
      .checked,
  ).toBe(true);
  fireEvent.click(button("直接复制"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain(issue.link);
  fireEvent.click(button("套用场景"));
  fireEvent.click(button("从禅道选择"));
  fireEvent.click(button(/Bug · 1/));
  fireEvent.click(screen.getByLabelText(/^选择 #1 · (任务|Bug)$/));
  fireEvent.click(button("套用场景并分组预览"));
  expect(screen.getByText("【禅道任务】")).toBeTruthy();
  expect(screen.getByText("【禅道Bug】")).toBeTruthy();
  // 给任务组追加仅分析约束，验证风险合并和取消，再切到独立的 Bug 组核实提示不会串组。
  fireEvent.change(screen.getByPlaceholderText("搜索片段名称、分类或正文"), {
    target: { value: "仅分析，不修改代码" },
  });
  fireEvent.click(button("仅分析，不修改代码 Bug"));
  fireEvent.click(button(/复制提示词 Ctrl/));
  const risks = screen.getByRole("dialog", { name: "确认复制当前预览？" });
  expect(risks.textContent).toContain("同时包含仅分析和修改要求");
  expect(risks.textContent).toContain("同时复制任务和 Bug 两组内容");
  fireEvent.click(within(risks).getByRole("button", { name: "取消" }));
  expect(writeText).toHaveBeenCalledTimes(1);
  fireEvent.click(button("仅 Bug"));
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText.mock.calls[1][0]).toContain(bug.link);
  expect(writeText.mock.calls[1][0]).not.toContain(issue.link);
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "zen_list")).toHaveLength(1);
  fireEvent.click(button("设置"));
  fireEvent.click(button("任务来源"));
  fireEvent.click(button("退出登录"));
  await screen.findByText(/已退出并关闭账号和密码记忆/);
  fireEvent.click(button("返回"));
  expect(document.body.textContent).not.toContain("缺陷样例");
}, 15000);

it("仅关联工单只在当前预览末尾追加引用，不切换提示词或覆盖已填内容", async () => {
  const data = {
    ...defaults,
    remember: false,
    integration: { ...config, server: "https://example.invalid", rules: [] },
  };
  const issue = {
    id: 63379,
    title: "样例任务标题",
    status: "doing",
    priority: "1",
    project: "示例项目",
    execution: "",
    product: "",
    deadline: "",
    link: "https://example.invalid/task-view-63379.html",
  };
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (command) => {
    if (command === "load_library")
      return { revision: 1, content: JSON.stringify(data) };
    if (command === "zen_login")
      return {
        generation: 1,
        name: "示例",
        account: "demo",
        server: data.integration.server,
      };
    if (command === "zen_list")
      return { tasks: [issue], bugs: [], task_total: 1, bug_total: 0 };
    throw Error("意外调用");
  });
  start();
  const description = await screen.findByLabelText("任务说明");
  fireEvent.change(description, { target: { value: "保留原始需求" } });
  fireEvent.click(button("我的禅道"));
  fireEvent.click(button("前往任务来源"));
  fireEvent.change(screen.getByLabelText("登录账号"), {
    target: { value: "demo" },
  });
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "示例" },
  });
  fireEvent.click(button("登录"));
  await screen.findByText(/已登录 ·/);
  fireEvent.click(button("我的禅道"));
  fireEvent.click(await screen.findByRole("button", { name: /任务 · 1/ }));
  fireEvent.click(await screen.findByLabelText(/^选择 #63379 · (任务|Bug)$/));
  fireEvent.click(button("仅关联工单"));
  expect((screen.getByLabelText("任务说明") as HTMLTextAreaElement).value).toBe(
    "保留原始需求",
  );
  expect(screen.getByText(/关联工单 · 1/)).toBeTruthy();
  expect(document.body.textContent).toContain("1. 【#63379】样例任务标题");
  expect(document.body.textContent).toContain(issue.link);
  expect(document.body.textContent).toContain("保留原始需求");
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain("保留原始需求");
  const suffix = "1. 【#63379】样例任务标题\n" + issue.link;
  const base = compose(
    defaults.prompts.filter((p) => p.id === "general"),
    { 补充需求: "保留原始需求" },
    undefined,
    undefined,
    true,
  ).text;
  expect(writeText.mock.calls[0][0]).toBe(base + "\n\n" + suffix);
  expect(document.querySelector(".preview-tickets-block")?.textContent).toBe(
    suffix,
  );
  fireEvent.click(button("展开预览"));
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector(".preview-tickets-block")?.textContent).toBe(
    suffix,
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  fireEvent.click(button("我的禅道"));
  fireEvent.click(button("仅关联工单"));
  await screen.findByText("所选工单已关联，无需重复添加");
  fireEvent.click(button("快捷组合"));
  expect(button("关联工单 · 1")).toBeTruthy();
  fireEvent.click(button("Git 收尾"));
  expect(document.body.textContent).not.toContain(issue.link);
  fireEvent.click(button("需求开发"));
  expect(document.body.textContent).toContain(issue.link);
  fireEvent.click(button("编辑预览"));
  const editor = screen.getByLabelText("临时编辑预览");
  expect(editor).toHaveProperty("value", base);
  fireEvent.change(editor, { target: { value: "手改后保留" } });
  expect(
    document.querySelector(".ticket-tail .preview-tickets-block")?.textContent,
  ).toBe(suffix);
  fireEvent.click(button("展开预览"));
  const expanded = screen.getByRole("dialog");
  expect(expanded.querySelector(".preview-text")?.textContent).toBe(
    "手改后保留\n\n" + suffix,
  );
  expect(expanded.querySelector(".preview-primary-block")).toBeNull();
  expect(expanded.querySelector(".preview-tickets-block")?.textContent).toBe(
    suffix,
  );
  const tickets = "复制本段 · 关联工单 · 1";
  fireEvent.click(within(expanded).getByRole("button", { name: tickets }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(suffix));
  await waitFor(() =>
    expect(
      within(expanded)
        .getByRole("button", { name: tickets })
        .matches(":disabled"),
    ).toBe(false),
  );
  fireEvent.click(within(expanded).getByRole("button", { name: "关闭" }));
  fireEvent.click(button(tickets));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  expect(writeText).toHaveBeenLastCalledWith(suffix);
  await waitFor(() => expect(button(tickets).matches(":disabled")).toBe(false));
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() =>
    expect(writeText).toHaveBeenLastCalledWith("手改后保留\n\n" + suffix),
  );
  fireEvent.click(button("移除全部关联"));
  fireEvent.click(button("确认移除"));
  expect(editor).toHaveProperty("value", "手改后保留");
  expect(document.body.textContent).not.toContain(issue.link);
  fireEvent.click(button("我的禅道"));
  expect(screen.queryByText("仅链接")).toBeNull();
  // 显式解除会同步取消交集。只有再次主动勾选，才允许把它带回只读尾部。
  expect(screen.getByLabelText(/^选择 #63379 · (任务|Bug)$/)).toHaveProperty(
    "checked",
    false,
  );
  expect(screen.queryByRole("button", { name: "仅关联工单" })).toBeNull();
  fireEvent.click(screen.getByLabelText(/^选择 #63379 · (任务|Bug)$/));
  fireEvent.click(button("仅关联工单"));
  expect(screen.getByLabelText("临时编辑预览")).toHaveProperty(
    "value",
    "手改后保留",
  );
  expect(
    screen.getByRole("group", { name: "随正文复制的关联工单" }).textContent,
  ).toContain(suffix);
}, 15000);

it("主目录和设置共用折叠偏好，连续切换不清草稿，编辑与弹窗中快捷键不抢焦点", async () => {
  const app = start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "临时描述" } });
  notes.focus();
  fireEvent.keyDown(notes, { ctrlKey: true, key: "\\" });
  fireEvent.click(button("收起侧栏"));
  expect(button("展开侧栏").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button("设置"));
  fireEvent.click(button("关于"));
  expect(button("关于").getAttribute("aria-current")).toBe("page");
  fireEvent.click(button("展开侧栏"));
  fireEvent.click(button("收起侧栏"));
  fireEvent.click(button("返回"));
  expect((screen.getByLabelText("任务说明") as HTMLTextAreaElement).value).toBe(
    "临时描述",
  );
  app.unmount();
  start();
  await screen.findByRole("button", { name: "展开侧栏" });
  fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
  fireEvent.click(button("新建常用组合"));
  fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
  fireEvent.click(button("取消"));
  expect(button("收起侧栏")).toBeTruthy();
}, 15000);

it("侧栏加号从空组合开始，支持排序和取消确认，工作台保存带入原选择", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("新建常用组合"));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("已选 0 项")).toBeTruthy();
  fireEvent.change(dialog.getByLabelText("组合名称"), {
    target: { value: "组合测试" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "通用问题修复 Bug" }));
  fireEvent.click(
    dialog.getByRole("button", { name: "范围控制与代码复用 规范" }),
  );
  const sortable = dialog.getByRole("button", {
    name: "排序 范围控制与代码复用",
  });
  await keyboardMoveUp(sortable);
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(document.activeElement).toBe(button("继续编辑"));
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.click(button("继续编辑"));
  fireEvent.click(button("保存"));
  await screen.findByText("组合测试");
  expect((await loadLibrary()).data.combos[0].ids).toEqual([
    "scope",
    "generalFix",
  ]);
  fireEvent.click(button("保存为常用组合"));
  expect(screen.getByText("已选 1 项")).toBeTruthy();
  expect(within(screen.getByRole("dialog")).getByText("主项")).toBeTruthy();
}, 15000);

it("分段控件复用同一滑块，左右键切换阶段，重复激活不清空编辑区", async () => {
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "仅切换场景" } });
  const group = screen.getByRole("group", { name: "使用阶段" });
  const thumb = group.firstElementChild;
  fireEvent.click(button("小改动"));
  fireEvent.keyDown(button("小改动"), { key: "ArrowRight" });
  expect(button("仅分析").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(button("仅分析"), { key: "Home" });
  fireEvent.click(button("需求开发"));
  expect(button("需求开发").getAttribute("aria-pressed")).toBe("true");
  expect(group.firstElementChild).toBe(thumb);
  expect((screen.getByLabelText("任务说明") as HTMLTextAreaElement).value).toBe(
    "仅切换场景",
  );
});

it("插入本地引用只批量检查一次，点击定位，文件删除后复制前需确认且保留路径", async () => {
  const path = "C:\\测试\\需求 $&.png";
  vi.mocked(isTauri).mockReturnValue(true);
  let exists = true;
  ipc.mockImplementation(async (command) => {
    switch (command) {
      case "load_library":
        return {
          revision: 0,
          content: JSON.stringify({ ...defaults, remember: false }),
        };
      case "check_references":
        return [exists ? "file" : "missing"];
      case "choose_materials":
        return [{ path, kind: "file" }];
      case "open_reference":
        return;
      default:
        throw Error("未知命令");
    }
  });
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("移除"));
  const picker = button("选择本地资料");
  expect(picker.closest(".field-heading")?.textContent).toContain("任务说明");
  expect(picker.querySelector("svg")).toBeNull();
  fireEvent.click(picker);
  expect(ipc).toHaveBeenCalledWith("choose_materials", {
    multiple: true,
    kind: undefined,
  });
  // 初始按钮还带“尚未检查”。等待实际批量检查完成，再在引用区验证状态和定位操作。
  await waitFor(
    () =>
      expect(ipc).toHaveBeenCalledWith("check_references", { paths: [path] }),
    { timeout: 4000 },
  );
  const list = screen
    .getByText("本地引用 · 1")
    .closest(".file-list") as HTMLElement;
  const file = await within(list).findByRole("button", { name: "需求 $&.png" });
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "check_references")).toEqual([
    ["check_references", { paths: [path] }],
  ]);
  fireEvent.click(file);
  expect(ipc).toHaveBeenCalledWith("open_reference", { path, direct: false });
  exists = false;
  fireEvent.focus(window);
  expect(
    (await screen.findByText(/有 1 处本地引用不可用/)).closest(".preview-head"),
  ).toBeTruthy();
  fireEvent.click(button(/复制提示词 Ctrl/));
  await screen.findByText("部分文件引用需要检查");
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(button("仍然复制"));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("【" + path + "】"),
  );
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(offline).not.toHaveBeenCalled();
}, 15000);
it("原生菜单被抑制，输入框菜单按选区粘贴，弹层 Esc 先清除筛选", async () => {
  start();
  const input = (await screen.findByLabelText(
    "任务说明",
  )) as HTMLTextAreaElement;
  expect(fireEvent.contextMenu(screen.getByText("主提示词"))).toBe(false);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.change(input, { target: { value: "前原文后" } });
  input.focus();
  input.setSelectionRange(1, 3);
  Object.defineProperty(navigator.clipboard, "readText", {
    value: vi.fn().mockResolvedValue("新内容"),
  });
  expect(fireEvent.contextMenu(input)).toBe(false);
  fireEvent.click(await screen.findByRole("menuitem", { name: /粘贴/ }));
  await waitFor(() => expect(input.value).toBe("前新内容后"));
  expect(
    screen.getByText("前新内容后", {
      selector: ".preview-text .preview-source",
    }),
  ).toBeTruthy();
  fireEvent.click(button("新建常用组合"));
  const search = screen.getByPlaceholderText(
    "搜索并添加提示词",
  ) as HTMLInputElement;
  search.focus();
  fireEvent.change(search, { target: { value: "临时" } });
  fireEvent.keyDown(search, { key: "Escape" });
  expect(search.value).toBe("");
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.querySelector("[title]")).toBeNull();
}, 15000);

/**
 * 使用两次独立的按下与释放，覆盖窗口事件处理而非直接调用搜索回调。
 * @param target 键盘事件接收者，工作台输入框同样参与前台手势。
 * @param start 单调时钟毫秒值。每次手势持续 120ms，便于精确验证连续双击的 500ms 冷却。
 */
function doubleShiftSearch(target: Window | HTMLElement, start = 1000) {
  const clock = vi.spyOn(performance, "now");
  try {
    const key = { key: "Shift", code: "ShiftLeft", location: 1 };
    for (const offset of [0, 90]) {
      clock.mockReturnValue(start + offset);
      fireEvent.keyDown(target, { ...key, shiftKey: true });
      clock.mockReturnValue(start + offset + 30);
      fireEvent.keyUp(target, key);
    }
  } finally {
    clock.mockRestore();
  }
}

it("双击 Shift 打开统一搜索，单条快捷复制记录来源且不修改工作台", async () => {
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "当前任务说明" } });
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  expect(screen.queryByRole("dialog", { name: "统一搜索" })).toBeNull();
  doubleShiftSearch(window);

  const dialog = within(
    await screen.findByRole("dialog", { name: "统一搜索" }),
  );
  fireEvent.change(
    dialog.getByPlaceholderText("搜索提示词、组合或快捷追问，支持多个关键词"),
    { target: { value: "列出本轮改动" } },
  );
  fireEvent.click(
    within(dialog.getByRole("group", { name: /列出本轮改动/ })).getByRole(
      "button",
      { name: "复制「列出本轮改动」" },
    ),
  );
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      defaults.prompts.find((p) => p.id === "changes")!.body,
    ),
  );
  expect((notes as HTMLTextAreaElement).value).toBe("当前任务说明");
  expect((await loadLibrary()).data.history[0].sourceId).toBe("changes");

  doubleShiftSearch(window, 1250);
  expect(screen.queryByRole("dialog", { name: "统一搜索" })).toBeNull();
  doubleShiftSearch(window, 1620);
  const recent = within(
    await screen.findByRole("dialog", { name: "统一搜索" }),
  );
  expect(recent.getByRole("group", { name: /列出本轮改动/ })).toBeTruthy();
}, 15000);

it("统一搜索按 Esc 先清空关键词，再关闭搜索浮层", async () => {
  start();
  await screen.findByLabelText("任务说明");
  doubleShiftSearch(window);
  const dialog = within(
    await screen.findByRole("dialog", { name: "统一搜索" }),
  );
  const search = dialog.getByPlaceholderText(
    "搜索提示词、组合或快捷追问，支持多个关键词",
  ) as HTMLInputElement;
  fireEvent.change(search, { target: { value: "项目开发约束" } });

  fireEvent.keyDown(search, { key: "Escape" });
  expect(search.value).toBe("");
  expect(screen.getByRole("dialog", { name: "统一搜索" })).toBeTruthy();

  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "统一搜索" })).toBeNull(),
  );
}, 15000);

it("关闭桌面监听仍可双击 Shift，但不打断中文组词、连接页、未保存的规则或确认弹窗", async () => {
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({
        ...defaults,
        globalSearch: { enabled: false },
      }),
    }),
  );
  start();
  const notes = await screen.findByLabelText("任务说明");
  const search = () => screen.queryByRole("dialog", { name: "统一搜索" });
  notes.focus();
  fireEvent.compositionStart(notes);
  doubleShiftSearch(notes);
  expect(search()).toBeNull();
  fireEvent.compositionEnd(notes);
  fireEvent.click(button("设置"));
  fireEvent.click(button("任务来源"));
  doubleShiftSearch(window, 2000);
  expect(search()).toBeNull();
  fireEvent.click(button("项目规则"));
  fireEvent.click(button("新增"));
  fireEvent.change(screen.getByLabelText("推荐工作区"), {
    target: { value: "草稿保留" },
  });
  fireEvent.click(button("通用"));
  doubleShiftSearch(window, 3000);
  expect(search()).toBeNull();
  fireEvent.click(button("返回"));
  expect(screen.getByRole("dialog", { name: "设置尚未保存" })).toBeTruthy();
  doubleShiftSearch(window, 4000);
  expect(search()).toBeNull();
  fireEvent.click(button("继续编辑"));
  expect(screen.getByDisplayValue("草稿保留")).toBeTruthy();
  fireEvent.click(button("返回"));
  fireEvent.click(button("放弃并返回"));
  doubleShiftSearch(window, 5000);
  expect(await screen.findByRole("dialog", { name: "统一搜索" })).toBeTruthy();
  expect(listenDesktop).not.toHaveBeenCalled();
});

/** 无新增项时仍能在同一菜单看到原因，但不会调用空追加或离开当前任务。 */
async function checkRepeatedAppend() {
  fireEvent.keyDown(button("项目开发约束的更多操作"), { key: "Enter" });
  const item = await screen.findByRole("menuitem", { name: "已在工作台" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(item, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

it("追加组合约束保留主提示词和输入，按 ID 去重", async () => {
  seedV010();
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保留这段工作台描述" } });
  doubleShiftSearch(window);
  const search = within(
    await screen.findByRole("dialog", { name: "统一搜索" }),
  );
  fireEvent.change(
    search.getByPlaceholderText("搜索提示词、组合或快捷追问，支持多个关键词"),
    { target: { value: "项目开发约束" } },
  );
  const result = within(search.getByRole("group", { name: /项目开发约束/ }));
  fireEvent.click(
    result.getByRole("button", { name: "追加 3 项 · 项目开发约束" }),
  );
  expect(button("通用需求开发")).toBeTruthy();
  expect(screen.getByText("已选 3")).toBeTruthy();
  expect((screen.getByLabelText("任务说明") as HTMLTextAreaElement).value).toBe(
    "保留这段工作台描述",
  );
  expect(screen.getAllByText("平台与流程引擎规范")).toHaveLength(1);
  expect(
    within(screen.getByRole("group", { name: "待选片段" })).queryByText(
      "平台与流程引擎规范",
    ),
  ).toBeNull();

  await checkRepeatedAppend();
  expect(screen.getByText("已选 3")).toBeTruthy();

  doubleShiftSearch(window, 2000);
  const nextSearch = within(
    await screen.findByRole("dialog", { name: "统一搜索" }),
  );
  fireEvent.change(
    nextSearch.getByPlaceholderText(
      "搜索提示词、组合或快捷追问，支持多个关键词",
    ),
    { target: { value: "项目开发约束" } },
  );
  const selected = within(
    nextSearch.getByRole("group", { name: /项目开发约束/ }),
  ).getByRole("button", { name: "已选 · 项目开发约束" });
  expect(selected).toHaveProperty("disabled", true);
  fireEvent.click(selected);
  expect(screen.getByRole("dialog", { name: "统一搜索" })).toBeTruthy();
  expect(screen.getByText("已选 3")).toBeTruthy();
}, 15000);

it("一键清空附加片段仅移除约束并保留工作台输入", async () => {
  seedV010();
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保留的说明和文件路径" } });
  await chooseAction("项目开发约束的更多操作", "追加到当前组合 · 3 项");
  expect(screen.getByText("已选 3")).toBeTruthy();
  fireEvent.click(button("清空附加片段"));
  expect(screen.getByText("已选 0")).toBeTruthy();
  expect((notes as HTMLTextAreaElement).value).toBe("保留的说明和文件路径");
  expect(
    document.querySelector(".preview-text [data-prompt-id=platform]"),
  ).toBeNull();
  expect(
    screen.queryByText("平台与流程引擎规范", {
      selector: ".preview-text .preview-source",
    }),
  ).toBeNull();
}, 15000);

it("将说明选项和片段搜索、清空动作按功能分组，并稳定处理空选与搜索状态", async () => {
  seedV010();
  start();
  await screen.findByLabelText("任务说明");
  fireEvent.click(button("Git 收尾"));
  const referenceLabel = screen.getByText("本次引用说明").closest("label");
  expect(referenceLabel).toBeTruthy();
  expect(referenceLabel?.querySelector("input[type=checkbox]")).toBeTruthy();
  expect(
    screen.queryByText("收尾时默认省略原说明，勾选后可继续编辑。"),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "任务说明会添加到哪里" }),
  ).toBeTruthy();
  expect(
    referenceLabel?.querySelector("input")?.getAttribute("aria-describedby"),
  ).toBeNull();
  fireEvent.click(
    referenceLabel!.querySelector("input[type=checkbox]") as HTMLInputElement,
  );
  const notes = await screen.findByLabelText("任务说明");

  const actions = screen.getByRole("group", { name: "附加片段操作" });
  const filter = screen.getByPlaceholderText(
    "搜索片段名称、分类或正文",
  ) as HTMLInputElement;
  expect(
    within(actions).queryByRole("button", { name: "清空附加片段" }),
  ).toBeNull();
  filter.focus();
  fireEvent.change(filter, { target: { value: "完全不存在的片段" } });
  expect(
    screen
      .getByText("没有匹配片段，试试其他关键词或清空搜索")
      .closest('[role="status"]'),
  ).toBeTruthy();
  fireEvent.keyDown(filter, { key: "Escape" });
  expect(filter.value).toBe("");
  fireEvent.keyDown(filter, { key: "Escape" });
  expect(screen.getByPlaceholderText("搜索片段名称、分类或正文")).toBe(filter);
  expect(document.activeElement).toBe(filter);

  fireEvent.change(notes, { target: { value: "继续保留工作台说明" } });
  await chooseAction("项目开发约束的更多操作", "追加到当前组合 · 3 项");
  expect(screen.getByText("已选 3")).toBeTruthy();
  expect(
    within(actions).getByRole("button", { name: "清空附加片段" }),
  ).toBeTruthy();
  expect(filter.isConnected).toBe(true);

  await checkRepeatedAppend();
  expect(screen.getByText("已选 3")).toBeTruthy();
  fireEvent.click(
    within(actions).getByRole("button", { name: "清空附加片段" }),
  );
  expect(screen.getByText("已选 0")).toBeTruthy();
  expect((notes as HTMLTextAreaElement).value).toBe("继续保留工作台说明");
  expect(
    within(actions).queryByRole("button", { name: "清空附加片段" }),
  ).toBeNull();
  expect(document.activeElement).toBe(filter);
}, 15000);

it("片段搜索支持输入法、连续回车、移除回填、收藏与最近使用", async () => {
  seedV010();
  start();
  const input = (await screen.findByPlaceholderText(
    "搜索片段名称、分类或正文",
  )) as HTMLInputElement;
  const list = within(screen.getByRole("group", { name: "待选片段" }));
  fireEvent.click(button("收藏「代码与性能优化」"));
  await screen.findByRole("button", { name: "取消收藏「代码与性能优化」" });
  expect(
    (await loadLibrary()).data.prompts.find((p) => p.id === "optimize")?.star,
  ).toBe(true);
  fireEvent.click(button("收藏"));
  expect(
    list.queryByRole("button", { name: "AGENTS.md 开发规范 规范" }),
  ).toBeNull();
  fireEvent.click(button("全部"));
  input.focus();
  fireEvent.change(input, { target: { value: "性能优化" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  expect(screen.getByText("已选 0")).toBeTruthy();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("性能优化");
  expect(document.activeElement).toBe(input);
  expect(
    list.queryByRole("button", { name: "代码与性能优化 需求" }),
  ).toBeNull();
  fireEvent.change(input, { target: { value: "页面样式" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByText("已选 2")).toBeTruthy();
  expect(
    [...document.querySelectorAll(".preview-jump")].map((n) => n.textContent),
  ).toEqual(["代码与性能优化", "页面样式、布局与交互调整"]);
  fireEvent.keyDown(input, { key: "Escape" });
  for (let count = 1; count <= 2; count++) {
    fireEvent.click(button(/复制提示词 Ctrl/));
    await waitFor(() =>
      expect(button(/复制提示词 Ctrl/).hasAttribute("disabled")).toBe(false),
    );
  }
  const saved = (await loadLibrary()).data.history;
  expect(saved).toHaveLength(1);
  expect(saved[0].copies).toBe(2);
  expect(saved[0].promptIds).toEqual(["general", "optimize", "style"]);
  fireEvent.click(button("清空附加片段"));
  fireEvent.click(button("最近"));
  expect(
    list.getByRole("button", { name: "代码与性能优化 需求" }),
  ).toBeTruthy();
  expect(
    list.getByRole("button", { name: "页面样式、布局与交互调整 需求" }),
  ).toBeTruthy();
  expect(
    list.queryByRole("button", { name: "新需求开发与验证 需求" }),
  ).toBeNull();
}, 15000);

it("工作台输入时双击 Shift 可追加单条，重复项禁用，普通复制和输入不受影响", async () => {
  seedV010();
  start();
  const notes = (await screen.findByLabelText(
    "任务说明",
  )) as HTMLTextAreaElement;
  fireEvent.change(notes, { target: { value: "不应覆盖" } });
  const open = async (start: number) => {
    notes.focus();
    doubleShiftSearch(notes, start);
    const dialog = within(
      await screen.findByRole("dialog", { name: "统一搜索" }),
    );
    const input = dialog.getByPlaceholderText(
      "搜索提示词、组合或快捷追问，支持多个关键词",
    );
    fireEvent.change(input, { target: { value: "代码与性能优化" } });
    return { dialog, input };
  };
  const { input } = await open(1000);
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(screen.getByText("已选 1")).toBeTruthy();
  expect(button("通用需求开发")).toBeTruthy();
  expect(notes.value).toBe("不应覆盖");
  expect(writeText).not.toHaveBeenCalled();
  const next = await open(2000);
  const item = within(
    next.dialog.getByRole("group", { name: /代码与性能优化/ }),
  );
  expect(
    item
      .getByRole("button", { name: "已选 · 代码与性能优化" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.keyDown(next.input, { key: "Enter", shiftKey: true });
  expect(screen.getByRole("dialog", { name: "统一搜索" })).toBeTruthy();
  expect(writeText).not.toHaveBeenCalled();
}, 15000);

it("创建组合副本保留原组合及有序引用", async () => {
  seedV010();
  start();
  await screen.findByText("主提示词");
  await chooseAction("项目开发约束的更多操作", "创建组合副本");
  const name = screen.getByLabelText("组合名称") as HTMLInputElement;
  expect(name.value).toBe("项目开发约束（副本）");
  fireEvent.click(button("保存"));
  await screen.findAllByText("已保存组合");
  const { data } = await loadLibrary();
  const original = data.combos.find((item) => item.id === "projectRules");
  const copy = data.combos.find((item) => item.name === name.value);
  expect(copy?.id).not.toBe(original?.id);
  expect(copy?.ids).toEqual(original?.ids);
}, 15000);

it("撤销提示词删除时只恢复未被用户另行更改的工作台引用", async () => {
  const deleteMessage = "已删除提示词「通用需求开发」";
  const clickLatestUndo = () => {
    const notice = screen
      .getAllByText(deleteMessage)
      .find((item) => item.closest('[data-front="true"]'))
      ?.closest("li");
    if (!notice) throw new Error("找不到最新的提示词删除通知");
    fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  };
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保留的工作台输入" } });
  fireEvent.click(button("提示词库"));
  await chooseAction("通用需求开发的更多操作", "删除提示词");
  fireEvent.click(button("删除"));
  await screen.findByText(deleteMessage);
  const noticesBeforeUndo = screen.queryAllByText(deleteMessage).length;
  clickLatestUndo();
  await screen.findByText("已撤销删除并恢复提示词引用");
  await waitFor(() =>
    expect(screen.queryAllByText(deleteMessage)).toHaveLength(
      noticesBeforeUndo - 1,
    ),
  );
  fireEvent.click(button("快捷组合"));
  expect(button("通用需求开发")).toBeTruthy();
  expect((screen.getByLabelText("任务说明") as HTMLTextAreaElement).value).toBe(
    "保留的工作台输入",
  );

  fireEvent.click(button("提示词库"));
  await chooseAction("通用需求开发的更多操作", "删除提示词");
  fireEvent.click(button("删除"));
  await screen.findByText(deleteMessage);
  fireEvent.click(button("快捷组合"));
  fireEvent.click(await screen.findByRole("button", { name: "问题修复" }));
  expect(button("通用问题修复")).toBeTruthy();
  clickLatestUndo();
  await screen.findByText("已恢复库中提示词，当前组合保持不变");
  expect(button("通用问题修复")).toBeTruthy();
}, 15000);

/** 用键盘激活 Radix 触发器，覆盖收起时的快捷菜单及条目操作。 */
it("出厂恢复后旧通知的撤销操作不能把已删除的旧版内容写回新库", async () => {
  seedV010();
  start();
  fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
  await chooseAction("代码与性能优化的更多操作", "删除提示词");
  fireEvent.click(button("删除"));
  const title = "已删除提示词「代码与性能优化」";
  await screen.findByText(title);
  // 直接保留退出动画开始前的回调，模拟原通知在新工作台挂载后才收到点击。
  const notice = toast
    .getToasts()
    .find((t) => "title" in t && t.title === title);
  const action = notice && "action" in notice && notice.action;
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw Error("没有可撤销的操作");
  fireEvent.click(button("设置"));
  fireEvent.click(button("数据"));
  fireEvent.click(button("恢复出厂设置"));
  fireEvent.click(button("确认恢复出厂设置"));
  await screen.findByRole("dialog", { name: "恢复完成" });
  const saved = await loadLibrary();
  await act(async () =>
    action.onClick({} as React.MouseEvent<HTMLButtonElement>),
  );
  expect(await loadLibrary()).toEqual(saved);
  expect(saved.data).toEqual(defaults);
}, 10000);

async function chooseAction(trigger: string, label: string) {
  fireEvent.keyDown(button(trigger), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
}
it("编辑时右键另存选区不能替换当前草稿或跳过引用确认", async () => {
  start();
  await screen.findByText("主提示词");
  await chooseAction("快捷追问「列出本轮改动」的更多操作", "编辑提示词");
  const dialog = await screen.findByRole("dialog", { name: "编辑提示词" });
  const body = within(dialog).getByLabelText(
    "提示词正文",
  ) as HTMLTextAreaElement;
  const draft = "本条追问还有未保存的修改";
  fireEvent.change(body, { target: { value: draft } });
  for (const label of ["保存为提示词", "保存为快捷追问"]) {
    body.focus();
    body.setSelectionRange(0, 4);
    fireEvent.contextMenu(body);
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.getByRole("dialog", { name: "编辑提示词" })).toBe(dialog);
    expect(body.value).toBe(draft);
  }
  fireEvent.click(button("保存提示词"));
  await screen.findByRole("dialog", { name: "提示词被引用，如何保存？" });
  expect(
    (await loadLibrary()).data.prompts.find((p) => p.id === "changes")?.body,
  ).not.toBe(draft);
});
it("快捷追问可以新建、修改、直接复制、移出和从库里重新添加，重启后保持设置", async () => {
  seedV010();
  const app = start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保持工作台不变" } });
  fireEvent.click(button("新建快捷追问"));
  const edit = within(screen.getByRole("dialog"));
  expect(
    (edit.getByLabelText("显示在快捷追问") as HTMLInputElement).checked,
  ).toBe(true);
  fireEvent.change(edit.getByLabelText("名称"), {
    target: { value: "自定义追问" },
  });
  fireEvent.change(edit.getByLabelText("提示词正文"), {
    target: { value: "复查边界并说明。" },
  });
  fireEvent.click(button("保存快捷追问"));
  const saved = await screen.findByRole("button", { name: "自定义追问" });
  expect(button("需求开发").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(saved);
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("复查边界并说明。"),
  );
  await chooseAction("快捷追问「自定义追问」的更多操作", "编辑提示词");
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: "重命名追问" },
  });
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "检查交互说明" },
  });
  fireEvent.click(button("保存提示词"));
  await screen.findByRole("dialog", { name: "提示词被引用，如何保存？" });
  fireEvent.click(button("保存并更新引用"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await screen.findByRole("button", { name: "重命名追问" });
  expect((notes as HTMLTextAreaElement).value).toBe("保持工作台不变");
  await chooseAction("快捷追问「重命名追问」的更多操作", "移出快捷追问");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "重命名追问" })).toBeNull(),
  );
  fireEvent.click(button("提示词库"));
  fireEvent.change(screen.getByPlaceholderText("搜索提示词名称、分类或正文"), {
    target: { value: "重命名追问" },
  });
  await chooseAction("重命名追问的更多操作", "加入快捷追问");
  await screen.findByRole("button", { name: "重命名追问" });
  fireEvent.click(
    within(screen.getByRole("group", { name: "提示词分类" })).getByRole(
      "button",
      { name: "快捷追问" },
    ),
  );
  expect(screen.getByText("1 条")).toBeTruthy();
  app.unmount();
  start();
  fireEvent.click(await screen.findByRole("button", { name: "重命名追问" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenLastCalledWith("检查交互说明"),
  );
  const { data } = await loadLibrary();
  expect(data.history.map((h) => h.text)).toEqual([
    "检查交互说明",
    "复查边界并说明。",
  ]);
  expect(data.shortcutIds).toHaveLength(5);
  expect(ipc).not.toHaveBeenCalled();
  expect(offline).not.toHaveBeenCalled();
}, 30000);

it("管理追问可添加、排序、取消、保存空列表，收起模式仍可管理", async () => {
  seedV010();
  const app = start();
  await screen.findByText("主提示词");
  fireEvent.click(button("管理快捷追问"));
  let dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "通用问题修复 Bug" }));
  const sortable = dialog.getByRole("button", {
    name: "排序 通用问题修复",
  });
  await keyboardMoveUp(sortable);
  fireEvent.click(button("取消"));
  fireEvent.click(button("继续编辑"));
  fireEvent.click(button("保存"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((await loadLibrary()).data.shortcutIds).toEqual([
    "changes",
    "remaining",
    "files",
    "generalFix",
    "message",
  ]);
  fireEvent.click(button("管理快捷追问"));
  dialog = within(screen.getByRole("dialog"));
  for (const action of dialog.getAllByRole("button", {
    name: /^移出快捷追问 · /,
  }))
    fireEvent.click(action);
  fireEvent.click(button("保存"));
  await screen.findByRole("button", { name: "从提示词库添加" });
  fireEvent.click(button("收起侧栏"));
  app.unmount();
  start();
  await screen.findByRole("button", { name: "快捷追问" });
  await chooseAction("快捷追问", "管理快捷追问");
  expect(screen.getByText("已选 0 项")).toBeTruthy();
  fireEvent.click(button("取消"));
  await chooseAction("快捷追问", "新建快捷追问");
  expect(screen.getByRole("dialog", { name: "新建快捷追问" })).toBeTruthy();
  expect((await loadLibrary()).data.prompts.length).toBe(legacy.prompts.length);
}, 20000);

it("追问填写、预览、取消与重试只操作独立草稿，不把工作台说明复制进去", async () => {
  const data = {
    ...defaults,
    shortcutIds: ["custom"],
    prompts: [
      ...defaults.prompts,
      {
        id: "custom",
        name: "追问变量",
        body: "核实 {{模块}}\n参考：{{说明?}}\n{{补充需求}}",
        category: "复核",
        star: false,
      },
    ],
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 2, content: JSON.stringify(data) }),
  );
  start();
  const notes = (await screen.findByLabelText(
    "任务说明",
  )) as HTMLTextAreaElement;
  fireEvent.change(notes, { target: { value: "原有需求" } });
  fireEvent.click(button("编辑预览"));
  const preview = screen.getByLabelText("临时编辑预览") as HTMLTextAreaElement;
  fireEvent.change(preview, { target: { value: "保留原临时预览" } });
  fireEvent.click(button("追问变量"));
  const dialog = within(screen.getByRole("dialog"));
  const field = dialog.getByLabelText("模块");
  fireEvent.click(button("复制追问"));
  expect(document.activeElement).toBe(field);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "{{说明}} $&" } });
  fireEvent.change(dialog.getByPlaceholderText("仅用于本次追问"), {
    target: { value: "新的附加要求" },
  });
  fireEvent.click(button("取消"));
  fireEvent.click(button("继续填写"));
  writeText.mockRejectedValueOnce(Error("denied"));
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await screen.findByText("复制失败，请手动选择正文");
  expect((await loadLibrary()).data.history).toHaveLength(0);
  const text = "核实 {{说明}} $&\n任务说明：\n新的附加要求";
  expect(writeText).toHaveBeenCalledWith(text);
  fireEvent.click(button("复制"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writeText).toHaveBeenCalledTimes(2);
  expect((await loadLibrary()).data.history[0].text).toBe(text);
  expect(notes.value).toBe("原有需求");
  expect(preview.value).toBe("保留原临时预览");
  fireEvent.click(button("追问变量"));
  expect((screen.getByLabelText("模块") as HTMLTextAreaElement).value).toBe("");
  expect(ipc).not.toHaveBeenCalled();
}, 15000);
/** 从空规则列表新增一条有效规则，确保保存时能进入资料字段校验。 */
function addDemoMaterial() {
  expect(screen.queryByRole("button", { name: "添加资料" })).toBeNull();
  fireEvent.click(button("新增"));
  fireEvent.change(screen.getByLabelText("匹配内容"), {
    target: { value: "Demo系统" },
  });
  fireEvent.change(screen.getByLabelText("推荐工作区"), {
    target: { value: "demo" },
  });
  fireEvent.click(button("添加资料"));
}

it("站点和规则跨设置页保留，退出时确认放弃且不写入草稿地址", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("设置"));
  fireEvent.click(button("任务来源"));
  expect(
    screen
      .getByRole("switch", { name: "启用禅道集成" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  const address = (await screen.findByLabelText(
    "服务器地址",
  )) as HTMLInputElement;
  expect(address.value).toBe("");
  expect(address.placeholder).toBe("http://127.0.0.1:83");
  fireEvent.change(address, { target: { value: "https://site.invalid/a" } });
  fireEvent.click(button("项目规则"));
  fireEvent.click(button("新增"));
  fireEvent.click(button("返回"));
  expect(screen.getByText("设置尚未保存")).toBeTruthy();
  fireEvent.click(button("继续编辑"));
  expect((screen.getByLabelText("服务器地址") as HTMLInputElement).value).toBe(
    "https://site.invalid/a",
  );
  fireEvent.click(button("返回"));
  fireEvent.click(button("放弃并返回"));
  expect((await loadLibrary()).data.integration.server).toBe(
    defaults.integration.server,
  );
  expect(ipc).not.toHaveBeenCalled();
  expect(offline).not.toHaveBeenCalled();
}, 15000);

it("历史复制重试保留可编辑字段，关闭记录后追问不写历史，清空后重启不恢复", async () => {
  const app = start();
  const input = await screen.findByLabelText("任务说明");
  fireEvent.change(input, { target: { value: "原描述" } });
  writeText.mockRejectedValueOnce(Error("denied"));
  fireEvent.click(button(/复制提示词 Ctrl/));
  await screen.findByText("复制失败，请手动选择正文");
  fireEvent.click(button("复制"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((await loadLibrary()).data.history[0].draft?.values).toEqual({
    补充需求: "原描述",
  });
  fireEvent.click(button("设置"));
  fireEvent.click(button("数据"));
  fireEvent.click(screen.getByRole("switch", { name: "保留复制历史" }));
  await waitFor(() =>
    expect(
      screen
        .getByRole("switch", { name: "保留复制历史" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  fireEvent.click(button("返回"));
  fireEvent.click(button("列出本轮改动"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  fireEvent.click(button("复制历史"));
  expect((await loadLibrary()).data.history).toHaveLength(1);
  fireEvent.click(button("清空历史"));
  fireEvent.click(button("清空"));
  await screen.findByText("已关闭历史记录");
  app.unmount();
  start();
  await screen.findByText("主提示词");
  expect((await loadLibrary()).data.history).toHaveLength(0);
  expect(offline).not.toHaveBeenCalled();
}, 15000);
it("从快捷追问分类创建时默认加入，取消侧栏显示不改变收藏，删除后保留复制原文", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("提示词库"));
  fireEvent.click(button("快捷追问"));
  fireEvent.click(
    within(screen.getByRole("main")).getByRole("button", {
      name: "新建快捷追问",
    }),
  );
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("名称"), {
    target: { value: "仅此追问" },
  });
  fireEvent.change(dialog.getByLabelText("提示词正文"), {
    target: { value: "  内容原样保留\n" },
  });
  fireEvent.click(dialog.getByRole("checkbox", { name: "收藏" }));
  fireEvent.click(dialog.getByRole("button", { name: "保存快捷追问" }));
  fireEvent.click(await screen.findByRole("button", { name: "仅此追问" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("  内容原样保留\n"),
  );
  const item = (await loadLibrary()).data.prompts[0];
  expect(item.star).toBe(true);
  await chooseAction("仅此追问的更多操作", "编辑");
  fireEvent.click(screen.getByRole("checkbox", { name: "显示在快捷追问" }));
  fireEvent.click(button("保存提示词"));
  expect(
    screen.queryByRole("dialog", { name: "提示词被引用，如何保存？" }),
  ).toBeNull();
  await waitFor(async () =>
    expect((await loadLibrary()).data.shortcutIds).not.toContain(item.id),
  );
  expect(
    (await loadLibrary()).data.previousPrompts.some(
      (e) => e.prompt.id === item.id,
    ),
  ).toBe(false);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(
    within(screen.getByRole("group", { name: "提示词分类" })).getByRole(
      "button",
      { name: "收藏" },
    ),
  );
  await chooseAction("仅此追问的更多操作", "加入快捷追问");
  await screen.findByRole("button", { name: "仅此追问" });
  await chooseAction("仅此追问的更多操作", "删除提示词");
  expect(screen.getByText(/同时移出快捷追问/)).toBeTruthy();
  fireEvent.click(button("删除"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const { data } = await loadLibrary();
  expect(data.shortcutIds).not.toContain(item.id);
  expect(data.history[0].text).toBe(item.body);
  expect(data.prompts.some((p) => p.id === item.id)).toBe(false);
}, 20000);

/** 隔离的桌面传输桩，验证从顶部入口到最终剪贴板的实际组件链路。 */
it("顶部总数独立于已加载和搜索，跨页选择、单条复制、追问、收尾和新草稿互不污染", async () => {
  const server = "https://example.invalid";
  const data = {
    ...defaults,
    remember: false,
    integration: { ...config, server, rules: [] },
    prompts: [
      ...defaults.prompts,
      {
        id: "follow",
        name: "追问工单",
        body: "核实 {{禅道链接}}\n对象：{{对象}}\n{{补充需求}}",
        category: "复核",
        star: false,
      },
    ],
    shortcutIds: ["follow"],
  };
  const issue = (id: number) => ({
    id,
    title: "合成编号" + id,
    status: "doing",
    priority: "1",
    project: "P",
    execution: "",
    product: "",
    deadline: "",
    link: server + "/task-view-" + id + ".html",
  });
  const lists: number[] = [];
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "load_library")
      return { revision: 1, content: JSON.stringify(data) };
    if (cmd === "zen_login")
      return { generation: 1, name: "示例", account: "demo", server };
    if (cmd === "zen_list") {
      const next = (args as { page: number }).page;
      lists.push(next);
      return {
        ...page,
        task_total: 3,
        tasks: next === 1 ? [issue(3), issue(2)] : [issue(1)],
      };
    }
    if (cmd === "zen_logout") return;
    throw Error("意外调用");
  });
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "仅原草稿" } });
  fireEvent.click(button(/任务待处理 未知/));
  fireEvent.click(button("前往任务来源"));
  fireEvent.change(screen.getByLabelText("登录账号"), {
    target: { value: "demo" },
  });
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "样例" },
  });
  fireEvent.click(button("登录"));
  await screen.findByText(/已登录 ·/);
  fireEvent.click(button("返回"));
  const top = () => button(/任务待处理 3/);
  fireEvent.click(top());
  expect(button("Bug · 0")).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/^选择 #2 · (任务|Bug)$/));
  fireEvent.click(button("加载下一页"));
  await screen.findByLabelText(/^选择 #1 · (任务|Bug)$/);
  fireEvent.change(screen.getByPlaceholderText("搜索编号或标题"), {
    target: { value: "#1" },
  });
  fireEvent.click(button("Bug · 0"));
  expect(screen.getByText("暂无待处理Bug")).toBeTruthy();
  fireEvent.click(button("任务 · 3"));
  expect(screen.getByDisplayValue("#1")).toBeTruthy();
  fireEvent.click(button("复制任务 #1 提示词"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain(issue(1).link);
  expect(writeText.mock.calls[0][0]).not.toMatch(/仅原草稿|task-view-2/);
  fireEvent.click(screen.getByLabelText(/^选择 #1 · (任务|Bug)$/));
  fireEvent.click(button(/管理已选 2 条/));
  fireEvent.change(screen.getByLabelText("任务 #2 单项说明"), {
    target: { value: "单项二" },
  });
  fireEvent.change(screen.getByPlaceholderText("本批补充说明（选填）"), {
    target: { value: "共同要求" },
  });
  fireEvent.click(button("独立预览"));
  fireEvent.click(button("复制预览 · 2 条"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  const copied = writeText.mock.calls[1][0];
  expect(copied).toContain("单项二");
  expect(copied).toContain("共同要求");
  expect(copied).not.toContain("仅原草稿");
  expect(copied.indexOf(issue(2).link)).toBeLessThan(
    copied.indexOf(issue(1).link),
  );
  fireEvent.click(button("返回选择"));
  expect(screen.getByDisplayValue("仅原草稿")).toBeTruthy();
  fireEvent.click(button("关闭禅道选择"));
  fireEvent.click(top());
  fireEvent.click(button("套用场景并预览"));
  expect(button("关联工单 · 2")).toBeTruthy();
  fireEvent.click(button(/管理已选 2 条/));
  fireEvent.click(button("清空选择"));
  fireEvent.click(button("确认移除"));
  fireEvent.click(button("关闭禅道选择"));
  expect(button("关联工单 · 2")).toBeTruthy();
  fireEvent.click(button("追问工单"));
  const ticketFollowup = within(screen.getByRole("dialog"));
  expect(ticketFollowup.getByLabelText("任务链接")).toHaveProperty("value", "");
  fireEvent.click(button("引用当前工单"));
  fireEvent.click(button(/复制追问/));
  expect(writeText).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByLabelText("对象"), {
    target: { value: "边界" },
  });
  fireEvent.click(button(/复制追问/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  expect(writeText.mock.calls[2][0]).toContain(issue(1).link);
  expect(writeText.mock.calls[2][0]).not.toMatch(/共同要求|单项二|仅原草稿/);
  fireEvent.click(button("Git 收尾"));
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(4));
  expect(writeText.mock.calls[3][0]).not.toMatch(
    /task-view-|共同要求|仅原草稿|单项二/,
  );
  fireEvent.click(button("全面复核"));
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(5));
  expect(writeText.mock.calls[4][0]).toContain("单项二");
  expect(writeText.mock.calls[4][0]).toContain("仅原草稿");
  fireEvent.click(button("清空输入"));
  fireEvent.click(button("清空"));
  expect(button("关联工单 · 2")).toBeTruthy();
  fireEvent.click(button("新建草稿"));
  fireEvent.click(button("放弃并新建"));
  expect(screen.queryByText(/关联工单 ·/)).toBeNull();
  expect(screen.getByLabelText("任务说明")).toHaveProperty("value", "");
  expect(lists).toEqual([1, 2]);
}, 30000);

it("历史写入失败时剪贴板仍成功，不写成功记录且不自动重复复制", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (cmd) => {
    if (cmd === "online_settings")
      return {
        enabled: false,
        current: "official",
        autoRefresh: false,
        sources: [],
      };
    if (cmd === "load_library")
      return { revision: 1, content: JSON.stringify(defaults) };
    throw "无法写入";
  });
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/复制提示词 Ctrl/));
  const feedback = await screen.findByText(/已复制，未记入历史。无法写入/);
  expect(feedback.closest('[role="status"]')).toBe(
    button("补记历史").parentElement,
  );
  expect(button("补记历史")).toHaveProperty("disabled", false);
  expect(toast.getToasts()).not.toContainEqual(
    expect.objectContaining({ title: expect.stringContaining("历史保存失败") }),
  );
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("复制失败，请手动选择正文")).toBeNull();
  fireEvent.click(button("复制历史"));
  expect(screen.getByText(/复制成功的提示词会保留/)).toBeTruthy();
});

it("跨页刷新合并请求，账号过期后隔离远端结果并保留本机选择和备注", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(isTauri).mockReturnValue(true);
    const detach = vi.fn();
    const { result } = renderHook(() => useZentao(config, detach));
    const task = {
      id: 1,
      title: "第二页",
      kind: "task" as const,
      status: "doing",
      link: "https://example.invalid/task-view-1.html",
      product: "",
      project: "",
      execution: "",
      deadline: "",
      priority: "",
    };
    const first = {
      ...page,
      task_total: 2,
      tasks: [
        { ...task, id: 2, link: "https://example.invalid/task-view-2.html" },
      ],
    };
    ipc
      .mockResolvedValueOnce({ generation: 1, account: "demo" })
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ ...first, tasks: [task] });
    await act(() => result.current.login(auth));
    await act(() => result.current.load("enter"));
    await act(() => result.current.load("more"));
    const selected = { ...task, note: "保留单项说明" };
    act(() => result.current.setSelected([selected]));
    // 相同数据重验沿用原对象，和新建一个显式含 warning: undefined 的副本不同。
    // 断言实际状态及身份，防止成功刷新导致编辑框重挂或权限失效时覆盖本地说明。
    const expectKept = () => {
      expect(result.current.selected).toHaveLength(1);
      expect(result.current.selected[0]).toBe(selected);
      expect(result.current.selected[0].note).toBe("保留单项说明");
      expect(result.current.selected[0].warning).toBeUndefined();
    };
    ipc.mockResolvedValueOnce({ ...first, tasks: [...first.tasks, task] });
    await act(async () => vi.advanceTimersByTimeAsync(120001));
    expect(ipc).toHaveBeenCalledTimes(4);
    expect(ipc).toHaveBeenLastCalledWith("zen_list", {
      generation: 1,
      page: 1,
      pages: 2,
    });
    expectKept();
    // 手动刷新和自动核实共用一次范围请求，第二页的备注不能凭空变成待加载。
    ipc.mockResolvedValueOnce({ ...first, tasks: [...first.tasks, task] });
    await act(() => result.current.load("refresh"));
    expect(ipc).toHaveBeenCalledTimes(5);
    expect(ipc).toHaveBeenLastCalledWith("zen_list", {
      generation: 1,
      page: 1,
      pages: 2,
    });
    expectKept();
    ipc.mockRejectedValueOnce("禅道登录已过期，请重新登录");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => vi.advanceTimersByTimeAsync(120001));
    expect(result.current.session?.account).toBe("demo");
    expectKept();
    expect(result.current.expired).toBe(true);
    expect(result.current.error).toContain("登录已过期");
    expect(result.current.data).toBeUndefined();
    expect(result.current.restricted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("缓存到期自动重验且请求失败只提示一次，保留可用旧列表等待显式重试", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(isTauri).mockReturnValue(true);
    const { result } = renderHook(() =>
      useZentao({ ...config, cache: true }, vi.fn()),
    );
    ipc.mockResolvedValueOnce({ generation: 1, account: "demo" });
    await act(() => result.current.login(auth));
    ipc.mockResolvedValueOnce(page);
    await act(() => result.current.load("enter"));
    ipc.mockResolvedValueOnce(page);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120001);
    });
    expect(ipc).toHaveBeenCalledTimes(3);
    expect(result.current.expired).toBe(false);
    expect(result.current.error).toBe("");
    expect(result.current.busy).toBe(false);

    // 自动刷新成功不应自己启动下一轮轮询，下一次活动重新启用过期重验。
    await act(async () => vi.advanceTimersByTimeAsync(120001));
    expect(ipc).toHaveBeenCalledTimes(3);
    ipc.mockRejectedValueOnce("网络暂不可用");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120001);
    });
    expect(ipc).toHaveBeenCalledTimes(4);
    expect(result.current.data).toBeDefined();
    expect(result.current.error).toContain("网络暂不可用");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(ipc).toHaveBeenCalledTimes(4);
    ipc.mockResolvedValueOnce(page);
    await act(() => result.current.load("refresh"));
    expect(ipc).toHaveBeenCalledTimes(5);
    expect(result.current.error).toBe("");
    ipc.mockRejectedValueOnce("账号没有查看权限");
    await act(async () => vi.advanceTimersByTimeAsync(120001));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toContain("权限");
    await act(() => result.current.load("enter"));
    expect(ipc).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

it("工作台单条及临时组合分享经导入还原当前拖拽顺序，排除输入、临时编辑和历史", async () => {
  seedV010();
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "仅本机保留的信息" } });
  await chooseAction("分享", "复制工作台分享内容");
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  const readShare = (index: number) => {
    const text = writeText.mock.calls[index][0];
    expect(text).not.toMatch(/仅本机保留的信息|手工调整预览/);
    const pack = parsePackage(text);
    if (pack.type !== "share") throw Error("分享类型错误");
    return importPlan(
      { ...defaults, prompts: [], combos: [], shortcutIds: [] },
      pack,
    ).next;
  };
  const single = readShare(0);
  expect(single.prompts.map((p) => p.name)).toEqual(["通用需求开发"]);
  expect(single.combos).toHaveLength(0);
  fireEvent.click(button("范围控制与代码复用 规范"));
  expect(button("排序 范围控制与代码复用").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("使用 Codex 内置浏览器 规范"));
  await keyboardMoveUp(button("排序 使用 Codex 内置浏览器"));
  expect(
    await screen.findByText("使用 Codex 内置浏览器已放在组内第 1 项。"),
  ).toBeTruthy();
  const body = document.querySelector(".preview-text")!.textContent;
  fireEvent.click(button("编辑预览"));
  fireEvent.change(screen.getByLabelText("临时编辑预览"), {
    target: { value: "手工调整预览" },
  });
  await chooseAction("分享", "复制工作台分享内容");
  fireEvent.change(await screen.findByLabelText("分享名称"), {
    target: { value: "临时有序组合" },
  });
  fireEvent.click(button("复制分享内容"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  const imported = readShare(1);
  const selected = imported.combos[0].ids.map((id) =>
    imported.prompts.find((p) => p.id === id)!,
  );
  expect(selected.map((p) => p.name)).toEqual([
    "通用需求开发",
    "使用 Codex 内置浏览器",
    "范围控制与代码复用",
  ]);
  expect(compose(selected, { 补充需求: "仅本机保留的信息" }).text).toBe(body);
  expect((await loadLibrary()).data.combos.map((c) => c.name)).not.toContain(
    "临时有序组合",
  );
}, 15000);

it("未改动的组合直接切换，新增片段取消后保留，恢复原状和成功保存后再次直接切换", async () => {
  seedV010();
  start();
  await screen.findByLabelText("任务说明");
  for (const name of [
    "项目开发约束",
    "需求复核与提交消息",
    "提交前检查",
    "提交前检查",
    "项目开发约束",
  ]) {
    fireEvent.click(button(name));
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  fireEvent.click(button("使用 Codex 内置浏览器 规范"));
  const before = document.querySelector(".preview-text")!.textContent;
  fireEvent.click(button("提交前检查"));
  expect(screen.getByText("替换工作台提示词？")).toBeTruthy();
  fireEvent.click(button("取消"));
  expect(document.querySelector(".preview-text")!.textContent).toBe(before);
  fireEvent.click(
    within(
      button("排序 使用 Codex 内置浏览器").closest(".sort-row") as HTMLElement,
    ).getByRole("button", { name: "移除片段 · 使用 Codex 内置浏览器" }),
  );
  fireEvent.click(button("提交前检查"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("使用 Codex 内置浏览器 规范"));
  // Git 收尾默认收起说明，勾选后使用重新挂载的输入框验证快捷键。
  fireEvent.click(screen.getByRole("checkbox", { name: "本次引用说明" }));
  const notes = screen.getByLabelText("任务说明");
  fireEvent.keyDown(notes, { ctrlKey: true, key: "s", repeat: true });
  fireEvent.keyDown(notes, { ctrlKey: true, key: "s", isComposing: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fireEvent.keyDown(notes, { ctrlKey: true, key: "s" })).toBe(false);
  const input = await screen.findByLabelText("组合名称");
  fireEvent.keyDown(input, { ctrlKey: true, key: "s" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  fireEvent.change(input, { target: { value: "保存后切换" } });
  fireEvent.click(button("保存"));
  await screen.findByText("保存后切换");
  fireEvent.click(button("项目开发约束"));
  expect(screen.queryByRole("dialog")).toBeNull();
}, 15000);

it("手动移除最后一个提示词仍保护未保存选择，取消后保持空列表", async () => {
  seedV010();
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("移除"));
  fireEvent.click(button("项目开发约束"));
  expect(screen.getByText("替换工作台提示词？")).toBeTruthy();
  fireEvent.click(button("取消"));
  expect(button("自由输入 · 可选提示词")).toBeTruthy();
  fireEvent.click(button("项目开发约束"));
  fireEvent.click(button("使用此组合"));
  expect(button("上游项目依赖与项目归属")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["草稿", "历史"])(
  "恢复没有提示词的%s后切换组合不误报选择修改，适用说明完整保留",
  async (source) => {
    const draft = {
      id: crypto.randomUUID(),
      name: "自由输入草稿",
      updatedAt: 1,
      ids: [],
      mode: "all" as const,
      include: false,
      notesOn: true,
      lastFlow: "通用" as const,
      values: { 补充需求: "保留自由输入的说明" },
      imported: {},
    };
    const data = {
      ...legacy,
      workspaceDrafts: source === "草稿" ? [draft] : [],
      history:
        source === "历史"
          ? [{ id: draft.id, name: draft.name, time: 1, text: "历史", draft }]
          : [],
    };
    localStorage.setItem(
      "agent-tips.library.v1",
      JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
    );
    start();
    await screen.findByText("主提示词");
    if (source === "草稿") {
      fireEvent.click(button(/草稿 · 当前草稿/));
      fireEvent.click(
        screen.getAllByRole("button", { name: /自由输入草稿/ })[0],
      );
      await screen.findByText(/已切换到「自由输入草稿」草稿/);
    } else {
      fireEvent.click(button("复制历史"));
      fireEvent.click(button(/^继续编辑 · 按模板重新生成/));
    }
    expect(button("自由输入 · 可选提示词")).toBeTruthy();
    fireEvent.click(button("项目开发约束"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (screen.getByLabelText("任务说明") as HTMLTextAreaElement).value,
    ).toBe(draft.values.补充需求);
  },
);

it("来源区块按模板归属分组，主模板变量不变成附加片段且片段内说明不拆块", () => {
  const prompt = defaults.prompts.find((p) => p.id === "general")!;
  const result = compose(
    [
      { ...prompt, id: "main", body: "主模板 {{变量}} 尾" },
      {
        ...prompt,
        id: "extra",
        body: "片段 {{变量}}\n说明：{{补充需求}}\n结束",
      },
      { ...prompt, id: "variable-only", body: "{{变量}}" },
    ],
    { 变量: "相同变量内容", 补充需求: "片段中的说明" },
  );
  render(
    <TooltipProvider>
      <Preview text={result.text} segments={result.segments} />
    </TooltipProvider>,
  );
  const blocks = document.querySelectorAll(".preview-extra-block");
  const primary = document.querySelector(".preview-primary-block");
  expect(primary?.getAttribute("data-prompt-id")).toBe("main");
  expect(primary?.getAttribute("role")).toBe("group");
  expect(primary?.getAttribute("aria-label")).toBe(
    primary?.getAttribute("data-source-label"),
  );
  expect(primary?.textContent).toBe("主模板 相同变量内容 尾");
  expect(
    [...blocks].map((block) => (block as HTMLElement).dataset.promptId),
  ).toEqual(["extra", "variable-only"]);
  expect(blocks[0].textContent).toBe(
    "片段 相同变量内容\n任务说明：\n片段中的说明\n结束",
  );
  expect(blocks[1].textContent).toBe("相同变量内容");
  // 标签和底色仅来自展示属性，加入分组容器后正文仍须逐字符保持生成结果。
  expect(document.querySelector(".preview-text")?.textContent).toBe(
    result.text,
  );
  // 来源标题仅为 CSS 展示内容，跨块全选时也只复制精确的原始正文。
  const preview = document.querySelector(".preview-text")!;
  const range = document.createRange();
  range.selectNodeContents(preview);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const copied: string[] = [];
  fireEvent.copy(preview, {
    clipboardData: {
      setData: (type: string, value: string) => copied.push(type, value),
    },
  });
  expect(copied).toEqual(["text/plain", result.text]);
  selection.removeAllRanges();
});

/** 用交错的任务和 Bug 验证同号工单、连续编号及重复正文不干扰来源边界。 */
const linkedTickets: Ticket[] = (["task", "bug", "task"] as const).map(
  (kind, i) => ({
    kind,
    id: i === 2 ? 8 : 7,
    title: "相同标题",
    status: kind === "task" ? "doing" : "active",
    priority: "1",
    project: "示例",
    product: "",
    execution: "",
    deadline: "",
    link:
      "https://example.invalid/" +
      kind +
      "-view-" +
      (i === 2 ? 8 : 7) +
      ".html",
    note: i === 1 ? "多行说明\n  保留缩进" : "",
  }),
);

it("独立说明与追加工单按完整来源分块，连续编号与左侧顺序一致，选区不带小标题", () => {
  const copyBlock = vi.fn();
  const input = compose([], { 补充需求: "相同标题\n  正文" });
  const result = appendTicketReferences(
    input.text,
    input.segments,
    linkedTickets,
  );
  render(
    <TooltipProvider>
      <TicketList
        items={linkedTickets}
        unifiedOrder
        generation={1}
        disabled={false}
        change={vi.fn()}
      />
      <Preview
        text={result.text}
        segments={result.segments}
        copyBlock={copyBlock}
      />
    </TooltipProvider>,
  );
  const handles = screen.getAllByRole("button", { name: /^排序 / });
  expect(handles.map((h) => h.getAttribute("aria-label"))).toEqual([
    "排序 任务 #7",
    "排序 Bug #7",
    "排序 任务 #8",
  ]);
  expect(handles.every((h) => !h.hasAttribute("disabled"))).toBe(true);
  const preview = document.querySelector<HTMLElement>(".preview-text")!;
  expect(
    within(preview).getByRole("group", { name: "任务说明预览" }).textContent,
  ).toBe(input.text);
  expect(preview.querySelector(".preview-input-block")?.textContent).toBe(
    input.text,
  );
  expect(preview.querySelectorAll(".preview-tickets-block")).toHaveLength(1);
  const block = preview.querySelector(".preview-tickets-block")!;
  expect(block.getAttribute("data-source-label")).toBe("关联工单 · 3");
  expect(block.getAttribute("data-prompt-id")).toBeNull();
  expect(block.getAttribute("data-extra-index")).toBeNull();
  expect(block.textContent).toBe(result.tail.text);
  // 同名任务和 Bug 保持顺序，工单组从零计算范围，不带相邻说明或伪造的模板归属。
  fireEvent.click(button("复制本段 · 任务说明预览"));
  fireEvent.click(button("复制本段 · 关联工单 · 3"));
  expect(copyBlock.mock.calls[0][0]).toMatchObject({
    text: input.text,
    promptId: undefined,
  });
  expect(copyBlock.mock.calls[1][0]).toMatchObject({
    ...result.tail,
    promptId: undefined,
  });
  expect(block.textContent).toContain(
    "单项说明：多行说明\n  保留缩进\n\n3. 【#8】",
  );
  expect(preview.textContent).toBe(result.text);
  expect(baseCss).toMatch(
    /\.preview-tickets-block\s*\{[^}]*--source-background:\s*var\(--source-tickets\)/s,
  );
  expect(baseCss).toMatch(
    /\.preview-source-block\s*\{[^}]*background:\s*var\(--source-background\)/s,
  );
  const range = document.createRange();
  range.selectNodeContents(preview);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const setData = vi.fn();
  fireEvent.copy(preview, { clipboardData: { setData } });
  expect(setData).toHaveBeenCalledWith("text/plain", result.text);
  selection.removeAllRanges();
});

it("批量套用无链接变量的模板时，正文已有标题的工单组不重复显示标题", () => {
  const result = renderBatch(
    [{ ...defaults.prompts[0], body: "正文" }],
    { 补充需求: "说明" },
    { items: [linkedTickets[0]], secondary: [] },
    defaults.prompts,
    "all",
  );
  render(
    <TooltipProvider>
      <Preview text={result.text} segments={result.segments} />
    </TooltipProvider>,
  );
  const block = document.querySelector(".preview-tickets-block")!;
  expect(block.hasAttribute("data-source-label")).toBe(false);
  expect(block.textContent).toBe(
    "禅道任务：\n1. 【#7】相同标题\n" + linkedTickets[0].link,
  );
  expect(
    document
      .querySelector(".preview-input-block")
      ?.hasAttribute("data-source-label"),
  ).toBe(false);
  expect(document.querySelector(".preview-text")?.textContent).toBe(
    result.text,
  );
});

it("模板末尾空行仅在后续有正文时保留行盒，工单与多行变量仍共享整块底色", () => {
  const prompt = defaults.prompts[0];
  const ticket = "工单标题\nhttps://example.invalid/task-view-1.html";
  const result = compose(
    [
      { ...prompt, id: "main", body: "主模板\n{{禅道链接}}\n" },
      { ...prompt, id: "extra", body: "{{变量}}\n\n" },
      { ...prompt, id: "last", body: "尾正文\n" },
    ],
    { 变量: "重复正文\n  缩进", 禅道链接: ticket },
    ticket,
    [{ start: 0, end: ticket.length, kind: "ticket-title", label: "工单" }],
  );
  render(
    <TooltipProvider>
      <Preview text={result.text} segments={result.segments} />
    </TooltipProvider>,
  );
  const blocks = [...document.querySelectorAll(".preview-source-block")];
  expect(blocks).toHaveLength(3);
  expect(blocks[0].querySelector(".source-ticket-title")?.textContent).toBe(
    ticket,
  );
  expect(blocks[1].querySelector(".source-variable")?.textContent).toBe(
    "重复正文\n  缩进",
  );
  // 空行由零宽展示盒保留，最后一个模板不增加末尾行，也不向可复制正文添加任何字符。
  expect(
    blocks.map((block) => block.hasAttribute("data-trailing-break")),
  ).toEqual([true, true, false]);
  expect(document.querySelector(".preview-text")?.textContent).toBe(
    result.text,
  );
});

it("主窗口关闭权限完整，持续输入只注册一次监听，取消关闭后仍保护草稿", async () => {
  const main = desktopConfig.app.security.capabilities.find(
    (entry) => entry.identifier === "main",
  );
  expect(main?.windows).toEqual(["main"]);
  expect(main?.permissions).toEqual(
    expect.arrayContaining([
      "core:window:allow-close",
      "core:window:allow-destroy",
    ]),
  );
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (cmd) => {
    if (cmd === "online_settings")
      return {
        enabled: false,
        current: "official",
        autoRefresh: false,
        sources: [],
      };
    if (cmd === "load_library")
      return { revision: 1, content: JSON.stringify(defaults) };
  });
  const unlisten = vi.fn();
  const listen = vi
    .fn<windowApi.Window["onCloseRequested"]>()
    .mockResolvedValue(unlisten);
  const close = vi.fn().mockResolvedValue(undefined);
  const getWindow = vi.mocked(windowApi.getCurrentWindow).mockReturnValue({
    onCloseRequested: listen,
    close,
  } as unknown as windowApi.Window);
  try {
    const app = start();
    const notes = await screen.findByLabelText("任务说明");
    const request = async () => {
      const event = new windowApi.CloseRequestedEvent({
        event: "tauri://close-requested",
        id: 1,
        payload: null,
      });
      await act(async () => {
        await listen.mock.calls[0][0](event);
      });
      return event.isPreventDefault();
    };
    expect(await request()).toBe(false);
    for (const value of ["输", "输入", "输入补充内容"])
      fireEvent.change(notes, { target: { value } });
    // 托盘退出时管理窗口可能仍然打开。只显示一次草稿确认，取消后返回原窗口。
    fireEvent.click(button("管理流程"));
    expect(await request()).toBe(true);
    expect(ipc).toHaveBeenCalledWith("desktop_reveal_close");
    expect(await request()).toBe(true);
    expect(screen.getAllByText("工作台草稿尚未保存")).toHaveLength(1);
    // 只从最上层可操作的对话框确认，避免命中背景页面或下一层的同名按钮。
    const dialogButton = (name: string, title = "工作台草稿尚未保存") =>
      within(screen.getByRole("dialog", { name: title })).getByRole("button", {
        name,
      });
    const cancelClose = dialogButton("取消关闭");
    expect(document.activeElement).toBe(cancelClose);
    fireEvent.click(cancelClose);
    expect(button("新增流程")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(button(/草稿 · 当前草稿/));
    fireEvent.change(screen.getByLabelText("暂存名称"), {
      target: { value: "未提交名称" },
    });
    expect(await request()).toBe(true);
    expect(await request()).toBe(true);
    expect(screen.getAllByText("放弃未保存的修改？")).toHaveLength(1);
    fireEvent.click(dialogButton("放弃修改并继续", "放弃未保存的修改？"));
    fireEvent.click(dialogButton("取消关闭"));
    expect(screen.getByDisplayValue("未提交名称")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("暂存名称"), {
      target: { value: "当前草稿" },
    });
    expect((notes as HTMLTextAreaElement).value).toBe("输入补充内容");
    expect(await request()).toBe(true);
    fireEvent.click(dialogButton("放弃并关闭"));
    expect(close).toHaveBeenCalledTimes(1);
    expect(await request()).toBe(false);
    expect(listen).toHaveBeenCalledTimes(1);
    app.unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  } finally {
    getWindow.mockRestore();
  }
});

it("只保留应用内双击 Shift，不再安装桌面全局快捷键", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (cmd) => {
    if (cmd === "online_settings")
      return {
        enabled: false,
        current: "official",
        autoRefresh: false,
        sources: [],
      };
    if (cmd === "load_library")
      return {
        revision: 1,
        content: JSON.stringify({
          ...defaults,
          globalSearch: { enabled: false },
        }),
      };
    if (cmd === "save_library") return 2;
  });
  start();
  await screen.findByLabelText("任务说明");
  expect(ipc).not.toHaveBeenCalledWith("set_double_shift", expect.anything());
  doubleShiftSearch(window);
  expect(await screen.findByRole("dialog", { name: "统一搜索" })).toBeTruthy();
});
it("HTTP 首次登录需要风险授权，记忆账号密码后不会因表单操作重复登录", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const data = {
    ...defaults,
    integration: {
      ...defaults.integration,
      enabled: true,
      server: "http://example.invalid",
      remember: false,
    },
  };
  ipc.mockImplementation(async (cmd) => {
    if (cmd === "online_settings")
      return {
        enabled: false,
        current: "official",
        autoRefresh: false,
        sources: [],
      };
    if (cmd === "load_library")
      return { revision: 1, content: JSON.stringify(data) };
    if (cmd === "save_library") return 2;
    if (cmd === "zen_login") throw "认证失败样例";
  });
  start();
  await screen.findByText("主提示词");
  const attempts = () => ipc.mock.calls.filter(([cmd]) => cmd === "zen_login");
  fireEvent.click(button("设置"));
  fireEvent.click(button("任务来源"));
  const risk = screen.getByRole("checkbox", {
    name: /我了解 HTTP/,
  }) as HTMLInputElement;
  expect(risk.closest("label")?.textContent).toContain(
    "若同时启用账号和密码记忆",
  );
  expect(risk.checked).toBe(false);
  fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));
  fireEvent.change(screen.getByLabelText("登录账号"), {
    target: { value: "demo" },
  });
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "样例" },
  });
  fireEvent.click(button("登录"));
  expect(attempts()).toHaveLength(0);
  fireEvent.click(risk);
  fireEvent.click(button("登录"));
  await waitFor(() => expect(attempts()).toHaveLength(1));
  expect(risk.checked).toBe(true);
  expect(attempts()[0][1]).toMatchObject({
    input: {
      allow_http: true,
      allow_http_restore: true,
      restore: false,
      remember: true,
    },
  });
  fireEvent.change(screen.getByLabelText("登录账号"), {
    target: { value: "another" },
  });
  // 账号输入不会擅自清除用户已确认的 HTTP 风险，提交登录时仍按当前账号绑定授权。
  expect(risk.checked).toBe(true);
  await waitFor(() =>
    expect(
      screen.getByLabelText("登录账号").closest("fieldset")?.disabled,
    ).toBe(false),
  );
  fireEvent.change(screen.getByLabelText("服务器地址"), {
    target: { value: "https://example.invalid" },
  });
  expect(screen.queryByRole("checkbox", { name: /我了解 HTTP/ })).toBeNull();
  const cache = screen.getByRole("switch", { name: "复用待办列表" });
  expect(cache.matches(":disabled")).toBe(false);
  fireEvent.click(cache);
  await waitFor(() => expect(cache.getAttribute("aria-checked")).toBe("false"));
  const saved = ipc.mock.calls.find(([cmd]) => cmd === "save_library");
  expect(
    JSON.parse((saved?.[1] as { content: string }).content).integration,
  ).toMatchObject({ server: data.integration.server, cache: false });
  expect(screen.getByDisplayValue("https://example.invalid")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("服务器地址"), {
    target: { value: "http://other.invalid" },
  });
  const next = screen.getByRole("checkbox", {
    name: /我了解 HTTP/,
  }) as HTMLInputElement;
  expect(next.checked).toBe(false);
  expect(
    cache.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(next);
  fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));
  await waitFor(() =>
    expect(screen.getByLabelText("登录账号").matches(":disabled")).toBe(false),
  );
  expect(next.checked).toBe(true);
  expect(attempts()).toHaveLength(1);
}, 15000);

// jsdom 校验组件实际使用的 CSS 级联和伸缩约束。像素边界与长文本裁切另由生产页面复核。
it("库与分享横排搜索保留相邻操作空间，设置说明遵守卡片和字号规范", async () => {
  const sheet = document.createElement("style");
  sheet.textContent = [
    baseCss,
    settingsCss,
    zenCss,
    controlsCss,
    desktopCss,
  ].join("\n");
  document.head.append(sheet);
  try {
    start();
    await screen.findByText("主提示词");
    fireEvent.click(button("提示词库"));
    const checkToolbar = (placeholder: string, action: HTMLElement) => {
      const input = screen.getByPlaceholderText(placeholder);
      const search = input.closest(".search")!;
      const toolbar = search.closest(".search-toolbar")!;
      expect(toolbar.contains(action)).toBe(true);
      expect(getComputedStyle(toolbar).display).toBe("flex");
      expect(getComputedStyle(search).flexShrink).toBe("1");
      expect(getComputedStyle(search).flexBasis).toBe("0%");
      expect(parseFloat(getComputedStyle(input).minWidth)).toBe(0);
    };
    const group = screen.getByRole("group", { name: "提示词导入导出" });
    expect(group.contains(button("导入"))).toBe(true);
    expect(group.contains(button("导出提示词及组合"))).toBe(true);
    checkToolbar("搜索提示词名称、分类或正文", group);
    fireEvent.click(button("导出提示词及组合"));
    checkToolbar(
      "搜索分享内容",
      await screen.findByRole("combobox", { name: "分享分类" }),
    );
    fireEvent.click(button("取消"));
    fireEvent.click(button("设置"));
    fireEvent.click(button("数据"));
    const note = document.querySelector(".settings-card > .setting-note")!;
    const root = getComputedStyle(document.documentElement);
    expect(root.getPropertyValue("--panel-gap").trim()).toBe("8px");
    expect(root.getPropertyValue("--panel-inset").trim()).toBe("12px");
    // jsdom 返回未展开的 var 表达式，分别核对组件引用和紧凑模式下的实际字号。
    expect(getComputedStyle(note).fontSize).toBe("var(--fs-caption)");
    expect(root.getPropertyValue("--fs-caption").trim()).toBe("12px");
    expect(getComputedStyle(note).lineHeight).toBe("18px");
  } finally {
    sheet.remove();
  }
}, 15000);

it("设置数据的四张卡片使用统一操作行、说明行和危险操作，项目资料失败定位到具体缺失项", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("设置"));
  fireEvent.click(button("数据"));
  const cards = document.querySelectorAll(".settings-content > .settings-card");
  expect(cards).toHaveLength(4);
  for (const name of [
    "导入分享",
    "选择并导出",
    "创建本地备份",
    "从备份恢复",
    "清空历史",
  ]) {
    expect(
      button(name).closest(".settings-card > .setting-row"),
    ).not.toBeNull();
  }
  expect(
    cards[2].querySelector(":scope > .setting-note")?.textContent,
  ).toContain("最多保留");
  expect(cards[2].querySelector(".text-xs")).toBeNull();
  expect(button("清空历史").classList.contains("danger")).toBe(true);
  fireEvent.click(button("项目规则"));
  addDemoMaterial();
  const name = screen.getByLabelText("资料名称");
  expect(name.getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(button("保存规则"));
  expect(document.activeElement).toBe(name);
  expect(name.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(name, { target: { value: "测试资料" } });
  expect(name.getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(button("保存规则"));
  expect(document.activeElement).toBe(screen.getByLabelText("对应变量"));
}, 15000);

it("附加片段以独立分组底色呈现，默认偏好开启且项目资料支持本地选择入口", async () => {
  seedV010();
  const sheet = document.createElement("style");
  sheet.textContent = [baseCss, settingsCss, controlsCss].join("\n");
  document.head.append(sheet);
  try {
    start();
    await screen.findByText("主提示词");
    fireEvent.click(button("代码与性能优化 需求"));
    fireEvent.click(button("页面样式、布局与交互调整 需求"));
    const blocks = document.querySelectorAll<HTMLElement>(
      ".preview-extra-block",
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0].dataset.promptId).not.toBe(blocks[1].dataset.promptId);
    expect(blocks[0].dataset.extraIndex).toBe("0");
    expect(blocks[1].dataset.extraIndex).toBe("1");
    expect(blocks[0].dataset.sourceLabel).toMatch(/附加片段 1/);
    expect(blocks[1].dataset.sourceLabel).toMatch(/附加片段 2/);
    const blockStyle = getComputedStyle(blocks[0]);
    expect(blockStyle.paddingLeft).toBe("8px");
    expect(blockStyle.paddingRight).toBe("8px");
    expect(blockStyle.margin).toBe("0px");
    expect(blockStyle.display).toBe("inline-block");
    expect(blockStyle.verticalAlign).toBe("top");
    expect(
      document.querySelector(".preview-source.preview-highlight"),
    ).toBeNull();
    // jsdom 不会计算 CSS 自定义属性的最终颜色。验证两个整块组件分别映射到不同的主题色变量，
    // 具体颜色和主题对比度通过生产构建的浏览器渲染验收。
    expect(baseCss).toMatch(
      /\.preview-extra-block\s*\{[^}]*--source-background:\s*var\(--source-extra-1\)/s,
    );
    expect(baseCss).toMatch(
      /\.preview-extra-block\[data-extra-index="1"\]\s*\{[^}]*--source-background:\s*var\(--source-extra-2\)/s,
    );
    expect(baseCss).toMatch(
      /\.preview-primary-block\s*\{[^}]*--source-background:\s*var\(--source-primary\)/s,
    );
    expect(baseCss).not.toMatch(/border-inline-start:\s*3px solid/);
    expect(baseCss).not.toMatch(
      /\.source-(?:input|variable|ticket-title|ticket-note|ticket-link|ticket-heading)\s*\{[^}]*background:/s,
    );
    expect(baseCss).toMatch(
      /\.preview-source-block\s*\{[^}]*margin:\s*0;\s*padding:\s*8px;/s,
    );
    // 标题可换行且不写入正文节点，避免全选、复制或历史记录混入来源名称。
    expect(baseCss).toMatch(
      /\.preview-source-block::before\s*\{[^}]*content:\s*attr\(data-source-label\)/s,
    );

    const parsed = (await loadLibrary()).data;
    expect(parsed.persistDrafts).toBe(true);
    expect(parsed.globalSearch.enabled).toBe(true);

    fireEvent.click(button("设置"));
    fireEvent.click(button("项目规则"));
    const pickersBefore = screen.queryAllByRole("button", {
      name: "选择本地资料",
    }).length;
    addDemoMaterial();
    const pickersAfter = screen.getAllByRole("button", {
      name: "选择本地资料",
    });
    expect(pickersAfter).toHaveLength(pickersBefore + 1);
    const pick = pickersAfter.at(-1)!;
    expect(pick.classList.contains("btn")).toBe(true);
    expect(pick.classList.contains("mini")).toBe(false);
    expect(pick.closest(".field-heading")?.textContent).toContain(
      "资料路径或链接",
    );
    expect(pick.querySelector("svg")).toBeNull();
  } finally {
    sheet.remove();
  }
}, 15000);

it("未填写时标记必填但不标错，点击复制后聚焦，修正字段后立即解除", async () => {
  start();
  await screen.findByText("主提示词");
  expect(screen.queryByText(/待填写 ·/)).toBeNull();
  fireEvent.click(button("按说明文档开发 文档"));
  const path = screen.getByLabelText("说明文档路径");
  const field = within(path.closest<HTMLElement>(".group-field")!);
  expect(
    field
      .getByRole("button", { name: "选择本地资料" })
      .classList.contains("mini"),
  ).toBe(true);
  // 关闭时只保留读屏说明，用户打开问号后才显示正文。
  expect(
    field.getByText("此字段只接受文件").classList.contains("sr-only"),
  ).toBe(true);
  const help = field.getByRole("button", { name: "说明文档路径可填写什么" });
  fireEvent.click(help);
  expect((await screen.findByRole("tooltip")).textContent).toContain(
    "此字段只接受文件",
  );
  fireEvent.click(help);
  expect(path.getAttribute("aria-required")).toBe("true");
  expect(path.getAttribute("aria-invalid")).toBe("false");
  expect(
    path.closest(".group-field")?.querySelector(".required-mark"),
  ).toBeTruthy();
  fireEvent.click(button(/复制提示词 Ctrl/));
  expect(document.activeElement).toBe(path);
  expect(path.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(path, { target: { value: "文档.md" } });
  expect(path.getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(button("清空附加片段"));
  expect(screen.queryByLabelText("说明文档路径")).toBeNull();
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).not.toContain("文档.md");
}, 15000);

it("重新生成和清空输入可以撤销，编辑之后的旧通知不能覆盖新内容", async () => {
  start();
  const notes = (await screen.findByLabelText(
    "任务说明",
  )) as HTMLTextAreaElement;
  const undo = async (message: string) => {
    const notice = (await screen.findByText(message)).closest("li")!;
    fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
    // 撤销回调立即执行，通知退场后才从列表卸载。等真实节点移除，避免在 jsdom 销毁后更新状态。
    await waitFor(() => expect(notice.isConnected).toBe(false));
  };
  fireEvent.change(notes, { target: { value: "最初填写" } });
  fireEvent.click(button("编辑预览"));
  fireEvent.change(screen.getByLabelText("临时编辑预览"), {
    target: { value: "仅手改" },
  });
  fireEvent.change(notes, { target: { value: "修改来源" } });
  fireEvent.click(button("重新生成"));
  await undo("已重新生成预览");
  expect(
    (screen.getByLabelText("临时编辑预览") as HTMLTextAreaElement).value,
  ).toBe("仅手改");
  fireEvent.click(button("清空输入"));
  fireEvent.click(button("清空"));
  expect(notes.value).toBe("");
  fireEvent.change(notes, { target: { value: "新内容" } });
  await undo("已清空输入");
  expect(notes.value).toBe("新内容");
  expect(screen.queryByLabelText("临时编辑预览")).toBeNull();
}, 15000);

it("升级后保留旧版规范原文、编辑和删除状态", async () => {
  const load = async (body?: string) => {
    const data = {
      ...legacy,
      prompts: legacy.prompts
        .filter((p) => p.id !== "style" || body !== undefined)
        .map((p) => (p.id === "style" ? { ...p, body } : p)),
    };
    localStorage.setItem(
      "agent-tips.library.v1",
      JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
    );
    return (await loadLibrary()).data.prompts.find((p) => p.id === "style")
      ?.body;
  };
  const old =
    "先查看已有页面、公共组件和样式规范，按提供的截图及说明调整。核对缩放、宽窄窗口、长文本、明暗主题、焦点、加载及异常状态。保持无关业务和页面不变，实际运行并说明验证范围。";
  expect(await load(old)).toBe(old);
  expect(await load(old + "我的补充")).toBe(old + "我的补充");
  expect(await load()).toBeUndefined();
});

it.each([true, false])(
  "连续保存更新同一工作台，异常退出仅恢复允许落盘的最后版本（本机保存 %s）",
  async (persistDrafts) => {
    localStorage.setItem(
      "agent-tips.library.v1",
      JSON.stringify({
        revision: 1,
        content: JSON.stringify({ ...defaults, persistDrafts }),
      }),
    );
    const app = start();
    const notes = await screen.findByLabelText("任务说明");
    let id;
    for (const value of ["第一版", "最后保存"]) {
      fireEvent.change(notes, { target: { value } });
      fireEvent.click(button(/草稿 · /));
      fireEvent.change(screen.getByLabelText("暂存名称"), {
        target: { value: "我的任务" },
      });
      fireEvent.click(button("保存当前草稿"));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect((notes as HTMLTextAreaElement).value).toBe(value);
      const db = (await loadLibrary()).data;
      expect(db.workspaceDrafts).toHaveLength(0);
      if (persistDrafts) {
        id ??= db.savedWorkspace?.id;
        expect(id).toBeTruthy();
        expect(db.savedWorkspace).toMatchObject({
          id,
          name: "我的任务",
          values: { 补充需求: value },
        });
      } else expect(db.savedWorkspace).toBeUndefined();
    }
    fireEvent.change(notes, { target: { value: "未保存输入" } });
    app.unmount();
    start();
    const next = await screen.findByLabelText("任务说明");
    fireEvent.click(button(/草稿 · 当前草稿/));
    if (!persistDrafts) {
      expect(screen.queryByText("我的任务")).toBeNull();
      return;
    }
    fireEvent.click(button(/^我的任务/));
    // 切换工作任务时重新建立独立的搜索、选区和编辑上下文，必须核对用户现在看到的输入框。
    await waitFor(() =>
      expect(
        (screen.getByLabelText("任务说明") as HTMLTextAreaElement).value,
      ).toBe("最后保存"),
    );
    expect(next.isConnected).toBe(false);
    expect(screen.queryByDisplayValue("未保存输入")).toBeNull();
    fireEvent.click(button("新建草稿"));
    expect(button(/草稿 · 新任务/)).toBeTruthy();
    expect((await loadLibrary()).data.savedWorkspace?.id).toBe(id);
  },
  15000,
);

it("缺失主模板只取回手填内容，保留原始保存点和未套用片段", async () => {
  const draft = {
    id: crypto.randomUUID(),
    name: "部分恢复样例",
    ids: ["missing", "general"],
    updatedAt: 1,
    mode: "all",
    include: false,
    notesOn: true,
    lastFlow: "通用",
    values: { 孤立变量: "手填正文" },
    imported: {},
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, workspaceDrafts: [draft] }),
    }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.click(button(/^部分恢复样例/));
  fireEvent.click(button("恢复可用内容"));
  await screen.findByText(/未套用片段/);
  expect(screen.getByDisplayValue("手填正文")).toBeTruthy();
  fireEvent.click(button("继续编辑"));
  expect((await loadLibrary()).data.savedWorkspace?.ids).toEqual(draft.ids);
  expect(screen.getByText("已选 0")).toBeTruthy();
});

it("历史跨字段搜索、单条撤销保留标识和时间，纯文本继续编辑不解析路径和变量", async () => {
  const h = {
    id: "stable-history",
    name: "混合样例",
    time: 23,
    text: "原始 {{保留}} API 说明 C:/example/test.txt",
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, remember: true, history: [h] }),
    }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("复制历史"));
  fireEvent.change(screen.getByPlaceholderText("搜索提示词、禅道编号或正文"), {
    target: { value: "  api   原始 " },
  });
  fireEvent.click(button(/^删除记录 · 混合样例/));
  const notice = (await screen.findByText("已删除记录")).closest("li")!;
  fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  await waitFor(() => expect(notice.isConnected).toBe(false));
  await waitFor(async () =>
    expect((await loadLibrary()).data.history).toEqual([h]),
  );
  fireEvent.click(button(/^作为纯文本继续编辑 · 混合样例/));
  expect(screen.getByText(h.text)).toBeTruthy();
  expect(screen.queryByLabelText("保留")).toBeNull();
  expect((await loadLibrary()).data.history).toEqual([h]);
});

it("清空历史后，退场通知中的旧撤销回调不能恢复已清除的记录", async () => {
  const history = ["甲", "乙"].map((text, time) => ({
    id: crypto.randomUUID(),
    name: text,
    text,
    time,
  }));
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, remember: true, history }),
    }),
  );
  start();
  fireEvent.click(await screen.findByRole("button", { name: "复制历史" }));
  fireEvent.click(screen.getAllByRole("button", { name: /^删除记录 · / })[0]);
  await screen.findByText("已删除记录");
  // 捕获实际操作，模拟通知退出动画中迟到的点击。检查数据库版本也未被写入。
  const notice = toast
    .getToasts()
    .find((t) => "title" in t && t.title === "已删除记录");
  const action = notice && "action" in notice && notice.action;
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw Error("没有可撤销的历史记录");
  expect((await loadLibrary()).data.history).toHaveLength(1);
  fireEvent.click(button("清空历史"));
  fireEvent.click(button("清空"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const cleared = await loadLibrary();
  expect(cleared.data.history).toEqual([]);
  await act(async () =>
    action.onClick({} as React.MouseEvent<HTMLButtonElement>),
  );
  expect(await loadLibrary()).toEqual(cleared);
});

it("启动检查发现新版后两种侧栏都可直达关于，返回后 Ctrl + 逗号仍打开通用设置", async () => {
  // 沿用工作台的内存数据与隔离 IPC。让真实启动计时器触发检查，不主动调用检查函数。
  mockOnlineWorkspace();
  const workspace = ipc.getMockImplementation()!;
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "check_update")
      return {
        version: "1.2.3",
        tag: "v1.2.3",
        newer: true,
        notes: "- 改进窗口显示",
        published: "2026-12-18T00:00:00Z",
      };
    if (cmd === "auto_launch") return "off";
    if (cmd === "tray_preference") return false;
    return workspace(cmd, args);
  });
  start();
  await screen.findByText("主提示词");
  const settings = "设置，有新版本可下载";
  const about = "关于，有新版本可下载";
  await screen.findByRole("button", { name: settings }, { timeout: 4000 });
  for (const collapsed of [false, true]) {
    if (collapsed) fireEvent.click(button("收起侧栏"));
    expect(button(collapsed ? "展开侧栏" : "收起侧栏")).toBeTruthy();
    const entry = button(settings);
    expect(entry.querySelector(".new-dot")).toBeTruthy();
    fireEvent.click(entry);
    expect(button(about).getAttribute("aria-current")).toBe("page");
    expect(button(about).querySelector(".new-dot")).toBeTruthy();
    expect(button("下载 v1.2.3")).toBeTruthy();
    fireEvent.click(button("返回"));
  }
  fireEvent.keyDown(window, { key: ",", code: "Comma", ctrlKey: true });
  expect(button("通用").getAttribute("aria-current")).toBe("page");
  // 等待当前页实际完成两项原生偏好的读取，避免卸载时仍有未确认的状态回执。
  await waitFor(() => {
    for (const name of ["开机自动启动", "关闭到系统托盘"])
      expect(screen.getByRole("switch", { name }).matches(":disabled")).toBe(
        false,
      );
  });
  expect(button(about).querySelector(".new-dot")).toBeTruthy();
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "check_update")).toHaveLength(
    1,
  );
  expect(offline).not.toHaveBeenCalled();
}, 10000);

it("恢复到已关闭的在线库时回到工作台，不请求目录，不写入搜索正文", async () => {
  const db = mockOnlineWorkspace();
  db.enabled = false;
  changeInterface({ resume: true });
  rememberPage("提示词库", true);
  const app = start();
  try {
    await screen.findByText("主提示词");
    expect(localStorage.getItem("agent-tips.last-page")).toBe("快捷组合");
    expect(ipc.mock.calls.some(([cmd]) => cmd === "online_refresh")).toBe(
      false,
    );
    fireEvent.click(button("复制历史"));
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const field = document.activeElement;
    expect(field?.closest('[role="search"]')).toBeTruthy();
    fireEvent.change(field!, { target: { value: "仅本次查询" } });
    fireEvent.click(button("设置"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByDisplayValue("仅本次查询")).toBeTruthy();
    expect(localStorage.getItem("agent-tips.last-page")).toBe("复制历史");
    expect(localStorage.getItem("agent-tips.interface")).not.toContain(
      "仅本次查询",
    );
  } finally {
    app.unmount();
    await resetInterface();
  }
});

it("管理组合的搜索框优先于工作台，清空和退出分层，点击完成后不带入旧筛选", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("管理常用组合"));
  const field = await screen.findByPlaceholderText("搜索常用组合");
  fireEvent.keyDown(window, { key: "f", ctrlKey: true });
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "没有该组合的筛选" } });
  expect(screen.getByText("没有匹配的常用组合")).toBeTruthy();
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect((field as HTMLInputElement).value).toBe("");
  fireEvent.change(field, { target: { value: "再试一次" } });
  fireEvent.click(button("完成"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("管理常用组合"));
  expect(
    (await screen.findByPlaceholderText<HTMLInputElement>("搜索常用组合"))
      .value,
  ).toBe("");
});

/** 保留其他桌面桩，只把原生剪贴板的结果留到切页或关闭弹窗后再返回。 */
function pauseNativeCopy() {
  const previous = ipc.getMockImplementation()!;
  let complete!: (v: boolean) => void;
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "write_clipboard_text")
      return new Promise<boolean>((resolve) => {
        complete = resolve;
      });
    return previous(cmd, args);
  });
  return async (success: boolean) => {
    expect(complete).toBeTypeOf("function");
    await act(async () => complete(success));
  };
}

it("原生复制返回前离开当前页面，失效操作不通过 Web API 重试或弹出旧正文", async () => {
  mockOnlineWorkspace();
  const finish = pauseNativeCopy();
  start();
  await screen.findByText("主提示词");
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "仅供本次测试的内容" },
  });
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() =>
    expect(ipc).toHaveBeenCalledWith("write_clipboard_text", expect.anything()),
  );
  fireEvent.click(button("复制历史"));
  await finish(false);
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.queryByText("复制失败，请手动选择正文")).toBeNull();
  expect(ipc.mock.calls.some(([cmd]) => cmd === "save_library")).toBe(false);
});

it.each([false, true])(
  "直接分享后进入设置再返回，旧原生写入结果 %s 不会触发降级、预览或成功提示",
  async (success) => {
    mockOnlineWorkspace(onlineExample, legacy);
    const finish = pauseNativeCopy();
    writeText.mockRejectedValueOnce(Error("模拟浏览器权限失败"));
    start();
    await screen.findByText("主提示词");
    await chooseAction("分享", "复制工作台分享内容");
    fireEvent.click(button("设置"));
    fireEvent.click(button("返回"));
    await finish(success);
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    // 通知队列同步入列，DOM 由下一帧绘制。直接检查队列才能捕获这次过期反馈。
    expect(toast.getToasts()).not.toContainEqual(
      expect.objectContaining({ title: "已复制可导入的分享内容" }),
    );
  },
);

it.each([false, true])(
  "关闭恢复完成弹窗后，复制备份位置的旧原生写入结果 %s 不再重试或显示反馈",
  async (success) => {
    mockOnlineWorkspace();
    const finish = pauseNativeCopy();
    start();
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    fireEvent.click(button("数据"));
    fireEvent.click(button("恢复默认设置"));
    fireEvent.click(button("确认恢复默认设置"));
    await screen.findByRole("dialog", { name: "恢复完成" });
    fireEvent.click(button("复制备份位置"));
    expect(ipc).toHaveBeenCalledWith("write_clipboard_text", {
      text: "测试备份",
    });
    fireEvent.click(button("完成"));
    await finish(success);
    expect(writeText).not.toHaveBeenCalled();
    expect(toast.getToasts()).not.toContainEqual(
      expect.objectContaining({
        title: expect.stringMatching(
          /已复制备份位置|无法复制，请手动选择备份位置/,
        ),
      }),
    );
  },
);

it("冷启动恢复到无缓存在线页时不联网，焦点不视为主动操作，点击刷新只请求一次", async () => {
  mockOnlineWorkspace();
  changeInterface({ resume: true });
  rememberPage("提示词库", true);
  const app = start();
  try {
    await screen.findByText("点击右上角的刷新按钮获取当前目录。");
    fireEvent.focus(window);
    const requests = () =>
      ipc.mock.calls.filter(([cmd]) => cmd === "online_refresh");
    expect(requests()).toHaveLength(0);
    fireEvent.click(button("刷新当前来源"));
    await waitFor(() => expect(requests()).toHaveLength(1));
  } finally {
    app.unmount();
    await resetInterface();
  }
});

/** 使用合成的禅道与在线库结果，和正式工作台组件组合，禁止接触桌面端与真实用户数据。 */
async function openTicketWorkspace(initial = defaults) {
  const entry = {
    id: "d95d52df-8c77-4669-b84f-17d413536576",
    name: "在线收尾核对",
    category: "复核",
    role: "commit",
    author: "demo",
    description: "复核",
    version: 1,
    createdAt: "2026-12-18",
    updatedAt: "2026-12-18",
    body: "准备最终提交说明",
  };
  mockOnlineWorkspace(
    {
      schemaVersion: 1,
      revision: "a",
      updatedAt: "2026-12-18",
      prompts: [entry],
      combinations: [],
    },
    {
      ...initial,
      remember: false,
      integration: {
        ...config,
        enabled: true,
        remember: true,
        rules: initial.integration.rules,
      },
    },
  );
  const previous = ipc.getMockImplementation()!;
  const shape = {
    busy: false,
    fail: false,
    denied: false,
    firstTitle: "样例条目 1",
    firstProject: "示例",
    two: true,
    run: null as null | (() => void),
  };
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "zen_login")
      return {
        generation: 1,
        name: "示例",
        account: "demo",
        server: config.server,
      };
    if (cmd === "zen_list") {
      if (shape.busy)
        await new Promise<void>((resolve) => {
          shape.run = resolve;
        });
      if (shape.denied) throw "账号没有查看权限";
      if (shape.fail) throw "待办刷新未完成";
      const tasks = (shape.two ? [1, 2] : [2]).map((id) => ({
        id,
        title: id === 1 ? shape.firstTitle : "样例条目 2",
        status: "doing",
        priority: "1",
        project: id === 1 ? shape.firstProject : "示例",
        execution: "",
        product: "",
        deadline: "",
        link: config.server + "/task-view-" + id + ".html",
      }));
      return {
        tasks,
        bugs: [
          { ...tasks[0], id: 1, link: config.server + "/bug-view-1.html" },
        ],
        task_total: tasks.length,
        bug_total: 1,
        time: Date.now(),
        page: 1,
      };
    }
    return previous(cmd, args);
  });
  start();
  await screen.findByLabelText("任务说明");
  fireEvent.click(button("我的禅道"));
  fireEvent.click(await screen.findByRole("button", { name: /任务 · 2/ }));
  fireEvent.click(await screen.findByLabelText(/^选择 #1 · (任务|Bug)$/));
  return shape;
}

it("工作台解除只取消本次交集，失败后仍可移除，同号 Bug 和未关联选择不会被清掉", async () => {
  const response = await openTicketWorkspace();
  fireEvent.click(screen.getByLabelText(/^选择 #2 · (任务|Bug)$/));
  fireEvent.click(button("仅关联工单"));
  fireEvent.click(button("我的禅道"));
  fireEvent.click(button("Bug · 1"));
  fireEvent.click(screen.getByLabelText(/^选择 #1 · (任务|Bug)$/));
  fireEvent.click(button(/已选 3 · 排序/));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "仅面板修改" },
  });
  fireEvent.change(screen.getByLabelText("本批补充说明"), {
    target: { value: "保留本批" },
  });
  fireEvent.click(button("快捷组合"));
  fireEvent.click(button("关联工单 · 2"));
  response.fail = true;
  fireEvent.click(button("刷新任务和 Bug"));
  await screen.findByRole("button", { name: "列表未更新，前往核实" });
  fireEvent.click(button(/移除此关联工单.*任务 #1/));
  expect(screen.getByRole("dialog").textContent).toContain("面板");
  fireEvent.click(button("取消"));
  expect(button(/管理已选 3 条/)).toBeTruthy();
  fireEvent.click(button(/移除此关联工单.*任务 #1/));
  fireEvent.click(button("确认移除"));
  expect(button("关联工单 · 1")).toBeTruthy();
  expect(button(/管理已选 2 条/)).toBeTruthy();
  expect(document.querySelector(".preview-text")?.textContent).not.toContain(
    "task-view-1",
  );
  response.fail = false;
  fireEvent.click(button("刷新任务和 Bug"));
  await waitFor(() =>
    expect(button("刷新任务和 Bug")).toHaveProperty("disabled", false),
  );
  fireEvent.click(button("我的禅道"));
  expect(screen.getByLabelText(/^选择 #1 · (任务|Bug)$/)).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.click(button("任务 · 2"));
  expect(screen.getByLabelText(/^选择 #1 · (任务|Bug)$/)).toHaveProperty(
    "checked",
    false,
  );
  expect(screen.getByDisplayValue("保留本批")).toBeTruthy();
  fireEvent.click(button("仅关联工单"));
  expect(document.querySelector(".preview-text")?.textContent).not.toContain(
    "task-view-1",
  );
  fireEvent.click(button("移除全部关联"));
  expect(screen.getByRole("dialog").textContent).toContain("本批");
  fireEvent.click(button("确认移除"));
  expect(screen.queryByRole("button", { name: /管理已选/ })).toBeNull();
  expect(pendingEditors()).toEqual([]);
}, 15000);

it("面板说明独立保护，单行只复制本条，关联不带本批，退出和新建可取消", async () => {
  await openTicketWorkspace();
  fireEvent.click(button(/已选 1 · 排序/));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "只给第一项" },
  });
  fireEvent.change(screen.getByLabelText("本批补充说明"), {
    target: { value: "本批要求" },
  });
  expect(pendingEditors().join()).toMatch(/单项.*本批/);
  fireEvent.click(button("复制任务 #1 提示词"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain("只给第一项");
  expect(writeText.mock.calls[0][0]).not.toContain("本批要求");
  fireEvent.click(button("直接复制"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText.mock.calls[1][0]).toContain("本批要求");
  fireEvent.click(button("仅关联工单"));
  expect(pendingEditors().join()).toContain("本批");
  expect(pendingEditors().join()).not.toContain("单项");
  fireEvent.click(button("新建草稿"));
  expect(screen.getByRole("dialog").textContent).toContain("本批");
  fireEvent.click(button("取消"));
  fireEvent.click(button("我的禅道"));
  expect(screen.getByDisplayValue("本批要求")).toBeTruthy();
  fireEvent.click(button("套用场景"));
  expect(pendingEditors()).toEqual([]);
  fireEvent.click(button("编辑预览"));
  const editor = screen.getByLabelText("临时编辑预览") as HTMLTextAreaElement;
  const changed = editor.value + "保留手改";
  fireEvent.change(editor, { target: { value: changed } });
  fireEvent.click(button("移除全部关联"));
  expect(screen.getByRole("dialog").textContent).toContain("手改正文");
  fireEvent.click(button("确认移除"));
  expect(editor.value).toBe(changed);
  expect(editor.value).toContain("task-view-1");
}, 15000);

it("工单刷新在原处保护未提交备注，迟到请求不复活解除的工单", async () => {
  const response = await openTicketWorkspace();
  fireEvent.click(screen.getByLabelText(/^选择 #2 · (任务|Bug)$/));
  fireEvent.click(button("仅关联工单"));
  fireEvent.click(button("关联工单 · 2"));
  const field = screen.getByLabelText(
    "任务 #1 单项说明",
  ) as HTMLTextAreaElement;
  field.focus();
  response.busy = true;
  const refresh = button("刷新任务和 Bug");
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "zen_list")).toHaveLength(2);
  expect(document.activeElement).toBe(field);
  expect(field.disabled).toBe(false);
  expect(screen.queryByText("正在自动核实工单…")).toBeNull();
  fireEvent.change(field, { target: { value: "等待中的新说明" } });
  fireEvent.click(button(/移除此关联工单.*任务 #2/));
  await act(async () => response.run!());
  expect(button("关联工单 · 1")).toBeTruthy();
  expect(field.value).toBe("等待中的新说明");
  expect(document.querySelector(".preview-text")?.textContent).not.toContain(
    "task-view-2",
  );
}, 15000);

it("在线收尾主项与本地阶段都只暂停关联和说明，返回开发时仍可引用", async () => {
  await openTicketWorkspace();
  fireEvent.click(button("仅关联工单"));
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "保留说明" },
  });
  const shown = () =>
    document
      .querySelector(".preview-text")
      ?.textContent?.includes("task-view-1") ?? false;
  expect(shown()).toBe(true);
  fireEvent.click(button("Git 收尾"));
  expect(shown()).toBe(false);
  fireEvent.click(button("需求开发"));
  expect(shown()).toBe(true);
  fireEvent.click(button("提示词库"));
  fireEvent.click(screen.getByRole("tab", { name: "在线提示词库" }));
  await screen.findByText("在线收尾核对");
  fireEvent.click(button(/^使用/));
  if (screen.queryByRole("button", { name: "确认使用" }))
    fireEvent.click(button("确认使用"));
  await waitFor(() =>
    expect(document.querySelector(".preview-text")?.textContent).toContain(
      "准备最终提交说明",
    ),
  );
  expect(shown()).toBe(false);
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("准备最终提交说明"),
  );
  fireEvent.click(button("需求开发"));
  expect(shown()).toBe(true);
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    "保留说明",
  );
  expect(offline).not.toHaveBeenCalled();
}, 15000);

it("面板独立备注在切换身份前合入退出保护，取消不提交也不清除", async () => {
  await openTicketWorkspace();
  fireEvent.click(button(/已选 1 · 排序/));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "保留面板输入" },
  });
  fireEvent.click(button("设置"));
  fireEvent.click(button("任务来源"));
  fireEvent.click(button("退出登录"));
  expect(screen.getByRole("dialog").textContent).toContain("单项说明");
  fireEvent.click(button("取消"));
  expect(ipc.mock.calls.some(([cmd]) => cmd === "zen_sign_out")).toBe(false);
  fireEvent.click(button("返回"));
  expect(screen.getByDisplayValue("保留面板输入")).toBeTruthy();
});

it("删除主项再追加片段，撤销只还原当前仍使用的临时引用", async () => {
  start();
  fireEvent.change(await screen.findByLabelText("任务说明"), {
    target: { value: "继续编写" },
  });
  fireEvent.click(button("提示词库"));
  await chooseAction("通用需求开发的更多操作", "删除提示词");
  fireEvent.click(button("删除"));
  const notice = (
    await screen.findByText("已删除提示词「通用需求开发」")
  ).closest("li")!;
  fireEvent.click(button("快捷组合"));
  fireEvent.click(button("范围控制与代码复用 规范"));
  const text = document.querySelector(".preview-text")?.textContent;
  expect(text).toContain("继续编写");
  fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  await screen.findByText("已撤销删除并恢复提示词引用");
  expect(button("通用需求开发")).toBeTruthy();
  expect(screen.getByText("已选 1")).toBeTruthy();
  expect(document.querySelector(".preview-text")?.textContent).toBe(text);
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain("继续编写");
}, 15000);

it("本地库再次使用单项可撤销，第二次替换后的新填写使旧撤销失效", async () => {
  start();
  await screen.findByLabelText("任务说明");
  fireEvent.click(button("范围控制与代码复用 规范"));
  const replace = async () => {
    fireEvent.click(button("提示词库"));
    fireEvent.click(button(/仅用这条，替换当前组.*通用需求开发/));
    const notice = (await screen.findByText(/已移除 1 个附加片段/)).closest(
      "li",
    )!;
    expect(screen.getByText("已选 0")).toBeTruthy();
    return async () => {
      fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
      await waitFor(() => expect(notice.isConnected).toBe(false));
    };
  };
  await (
    await replace()
  )();
  expect(screen.getByText("已选 1")).toBeTruthy();
  const undo = await replace();
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "最新要求" },
  });
  await undo();
  expect(screen.getByText("已选 0")).toBeTruthy();
  expect(screen.getByDisplayValue("最新要求")).toBeTruthy();
}, 15000);

it.each(["file", "missing", "denied", "failed"])(
  "等待路径核实期间变更预览，%s 结果不能提交旧正文或弹出旧确认",
  async (state) => {
    mockOnlineWorkspace();
    const previous = ipc.getMockImplementation()!;
    let resolve!: (v: string[]) => void;
    const pending = new Promise<string[]>((accept) => {
      resolve = accept;
    });
    ipc.mockImplementation(async (cmd, args) => {
      if (cmd === "check_references") {
        const answer = await pending;
        if (state === "failed") throw "无法核实";
        return answer;
      }
      return previous(cmd, args);
    });
    start();
    const notes = await screen.findByLabelText("任务说明");
    fireEvent.change(notes, { target: { value: "D:\\模拟\\原始.txt" } });
    fireEvent.click(button(/复制提示词 Ctrl/));
    expect(ipc.mock.calls.some(([cmd]) => cmd === "check_references")).toBe(
      true,
    );
    fireEvent.change(notes, { target: { value: "新的预览" } });
    await act(async () => resolve([state]));
    await screen.findByText(/预览已变化，请重新复制/);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect(ipc.mock.calls.some(([cmd]) => cmd === "write_clipboard_text")).toBe(
      false,
    );
    fireEvent.click(button(/复制提示词 Ctrl/));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("新的预览");
  },
);

it("只进入预览编辑再原样复制，历史仍可按同一主项和填写恢复，手改后不猜来源", async () => {
  mockOnlineWorkspace(onlineExample, { ...defaults, remember: true });
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保留可重建填写" } });
  const copyOnce = async (count: number) => {
    fireEvent.click(button(/复制提示词 Ctrl/));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(count));
    const saved = await loadLibrary();
    return saved.data.history;
  };
  const original = await copyOnce(1);
  fireEvent.click(button("编辑预览"));
  const repeated = await copyOnce(2);
  expect(repeated).toHaveLength(1);
  expect(repeated[0].copies).toBe(2);
  expect(repeated[0].draft).toEqual(original[0].draft);
  expect(repeated[0].draft?.ids).toEqual(["general"]);
  fireEvent.change(screen.getByLabelText("临时编辑预览"), {
    target: { value: "用户另行输入" },
  });
  const changed = await copyOnce(3);
  expect(changed[0].draft).toBeUndefined();
  expect(changed[0].text).toBe("用户另行输入");
});

it("独立追问写入后新输入不关闭，成功记录只对应上一版，不重放", async () => {
  const prompt = {
    id: "custom-follow",
    name: "核实异步追问",
    body: "请核对 {{核实对象}}",
    category: "复核",
    star: false,
  };
  mockOnlineWorkspace(onlineExample, {
    ...defaults,
    remember: true,
    prompts: [...defaults.prompts, prompt],
    shortcutIds: [prompt.id],
  });
  const finish = pauseNativeCopy();
  start();
  fireEvent.click(await screen.findByRole("button", { name: prompt.name }));
  const field = screen.getByLabelText("核实对象");
  fireEvent.change(field, { target: { value: "先复制这一版" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, shiftKey: true });
  expect(ipc.mock.calls.some(([cmd]) => cmd === "write_clipboard_text")).toBe(
    false,
  );
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(ipc).toHaveBeenCalledWith("write_clipboard_text", {
    text: "请核对 先复制这一版",
  });
  fireEvent.change(field, { target: { value: "新输入继续改" } });
  await finish(true);
  expect(await screen.findByDisplayValue("新输入继续改")).toBeTruthy();
  expect(pendingEditors().join()).toContain("追问");
  expect((await loadLibrary()).data.history[0].text).toBe(
    "请核对 先复制这一版",
  );
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "write_clipboard_text"),
  ).toHaveLength(1);
  expect(writeText).not.toHaveBeenCalled();
});

it("单条场景写入剪贴板后再修改，复制完成保留新说明", async () => {
  await openTicketWorkspace();
  const finish = pauseNativeCopy();
  fireEvent.click(screen.getAllByRole("button", { name: /选择使用场景/ })[0]);
  const field = screen.getByLabelText("本条补充说明");
  fireEvent.change(field, { target: { value: "上一版说明" } });
  expect(
    button("复制本条").matches(":disabled"),
    screen.getByRole("dialog").textContent ?? "",
  ).toBe(false);
  fireEvent.click(button("复制本条"));
  await waitFor(() =>
    expect(ipc).toHaveBeenCalledWith("write_clipboard_text", expect.anything()),
  );
  fireEvent.change(field, { target: { value: "新版本说明" } });
  await finish(true);
  expect(screen.getByDisplayValue("新版本说明")).toBeTruthy();
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "write_clipboard_text"),
  ).toHaveLength(1);
  expect(writeText).not.toHaveBeenCalled();
});

it("项目资料按最终保存变量名识别路径冲突，修正为同值后保存不会留下假草稿", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("设置"));
  fireEvent.click(button("项目规则"));
  addDemoMaterial();
  fireEvent.click(button("添加资料"));
  const fields = screen.getAllByLabelText("对应变量");
  for (const [index, name] of ["甲资料", "乙资料"].entries()) {
    fireEvent.change(screen.getAllByLabelText("资料名称")[index], {
      target: { value: name },
    });
    fireEvent.change(fields[index], {
      target: { value: index ? "  资料  " : "资料" },
    });
    fireEvent.change(screen.getAllByLabelText("资料路径或链接")[index], {
      target: { value: "D:\\示例\\" + name },
    });
  }
  fireEvent.click(button("保存规则"));
  expect(document.activeElement).toBe(fields[0]);
  expect(screen.getByRole("alert").textContent).toMatch(/甲资料.*乙资料/);
  expect((await loadLibrary()).data.integration.rules).toHaveLength(0);
  fireEvent.change(screen.getAllByLabelText("资料路径或链接")[1], {
    target: { value: "D:\\示例\\甲资料" },
  });
  fireEvent.click(button("保存规则"));
  await waitFor(async () =>
    expect(
      (await loadLibrary()).data.integration.rules[0]?.materials.map(
        (m) => m.variable,
      ),
    ).toEqual(["资料", "资料"]),
  );
  await waitFor(() =>
    expect(screen.getAllByLabelText("对应变量")[1]).toHaveProperty(
      "value",
      "资料",
    ),
  );
  fireEvent.click(button("返回"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([true, false])(
  "工单项目资料映射，歧义为 %s 时不擅自替换路径，手填优先",
  async (conflict) => {
    const data = structuredClone(defaults);
    const main = data.prompts.find((p) => p.id === "develop")!;
    main.body += "\n{{资料}}";
    const rule = {
      enabled: true,
      match: "示例",
      name: "工作区",
      exact: true,
      task: "",
      bug: "",
      materials: ["甲", "乙"].map((name) => ({
        id: crypto.randomUUID(),
        name,
        variable: name === "甲" ? "资料" : " 资料 ",
        value: "D:\\样例\\" + (conflict ? name : "甲"),
      })),
    };
    data.integration.rules = [
      rule,
      {
        ...rule,
        match: "不同项目",
        materials: [
          {
            id: crypto.randomUUID(),
            name: "别处",
            variable: "资料",
            value: "D:\\其他",
          },
        ],
      },
    ];
    await openTicketWorkspace(data);
    fireEvent.click(button("仅关联工单"));
    // 仅关联不触发项目推荐，只有套用模板才可能出现主动填入按钮。
    expect(screen.queryByRole("button", { name: /^填入「/ })).toBeNull();
    fireEvent.click(button("我的禅道"));
    fireEvent.click(button(/^套用场景(并预览)?$/));
    const field = screen.getByLabelText("资料");
    expect(field).toHaveProperty("value", "");
    if (conflict) {
      expect(screen.queryByRole("button", { name: /^填入「/ })).toBeNull();
      expect(screen.getByText(/同名变量.*项目规则/)).toBeTruthy();
    } else {
      fireEvent.change(field, { target: { value: "   " } });
      fireEvent.click(button("填入「甲」"));
      expect(field).toHaveProperty("value", "D:\\样例\\甲");
    }
    fireEvent.change(field, { target: { value: "我填的路径" } });
    expect(screen.queryByRole("button", { name: /^填入「/ })).toBeNull();
    expect(document.querySelector(".preview-text")?.textContent).toContain(
      "我填的路径",
    );
  },
);

it("新增空资料规则保存后直接返回，不因属性顺序错误拦截", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("设置"));
  fireEvent.click(button("项目规则"));
  fireEvent.click(button("新增"));
  fireEvent.change(screen.getByLabelText("匹配内容"), {
    target: { value: "甲" },
  });
  fireEvent.change(screen.getByLabelText("推荐工作区"), {
    target: { value: "乙" },
  });
  fireEvent.click(button("保存规则"));
  await screen.findByText("已保存规则");
  fireEvent.click(button("返回"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((await loadLibrary()).data.integration.rules[0]).toMatchObject({
    name: "乙",
    match: "甲",
    materials: [],
  });
});

it("在线重复使用相同模板时，保留原值前确认冲突，同值无损无需确认", async () => {
  const entry = onlineExample.prompts[2];
  mockOnlineWorkspace();
  await openOnlineRow(entry.name);
  const open = () =>
    fireEvent.click(
      within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
        entry.name,
      ),
    );
  open();
  fireEvent.change(screen.getByLabelText("检查范围"), {
    target: { value: "工作台原值" },
  });
  fireEvent.click(button("使用"));
  expect(screen.getByLabelText("检查范围")).toHaveProperty(
    "value",
    "工作台原值",
  );
  fireEvent.click(button("提示词库"));
  open();
  const trial = screen.getByLabelText("检查范围");
  fireEvent.change(trial, { target: { value: "不同试填" } });
  fireEvent.click(button("使用"));
  expect(
    screen.getByRole("dialog", { name: "使用所选提示词？" }).textContent,
  ).toMatch(/保留工作台.*检查范围/);
  fireEvent.click(button("取消"));
  expect(screen.getByLabelText("检查范围")).toHaveProperty("value", "不同试填");
  fireEvent.click(button("使用"));
  fireEvent.click(button("确认使用"));
  expect(screen.getByLabelText("检查范围")).toHaveProperty(
    "value",
    "工作台原值",
  );
  fireEvent.click(button("提示词库"));
  open();
  fireEvent.change(screen.getByLabelText("检查范围"), {
    target: { value: "工作台原值" },
  });
  fireEvent.click(button("使用"));
  expect(screen.queryByRole("dialog")).toBeNull();
}, 15000);

/** 在线试填遇到有效的特殊字符和空白填写时，与同批的真实冲突分别处理。 */
it("在线试填带入只读取工作台实际填写的自定义变量，与正文生成保持一致", async () => {
  const entry = {
    ...onlineExample.prompts[2],
    body: "核对 {{构造函数.用途}} 和 {{输出 / 标识}}",
  };
  mockOnlineWorkspace({ ...onlineExample, prompts: [entry], combinations: [] });
  await openOnlineRow(entry.name);
  const open = () =>
    fireEvent.click(
      within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
        entry.name,
      ),
    );
  open();
  const change = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  change("构造函数.用途", "创建订单");
  change("输出 / 标识", "显示订单编号");
  fireEvent.click(button("使用"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    "核对 创建订单 和 显示订单编号",
  );
  change("输出 / 标识", "  ");
  fireEvent.click(button("提示词库"));
  open();
  change("构造函数.用途", "另一个用途");
  change("输出 / 标识", "显示商品名称");
  fireEvent.click(button("使用"));
  const dialog = screen.getByRole("dialog", { name: "使用所选提示词？" });
  expect(dialog.textContent).toContain(
    "保留工作台原值，不带入不同的试填 · 构造函数.用途",
  );
  expect(dialog.textContent).toContain("将带入试填 · 输出 / 标识");
  fireEvent.click(button("确认使用"));
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    "核对 创建订单 和 显示商品名称",
  );
});

it("在线成员取消后，使用与追加说明试填损失，取消可继续，未选字段不进入工作台", async () => {
  const combo = onlineExample.combinations[0];
  mockOnlineWorkspace();
  await openOnlineRow(combo.name);
  fireEvent.click(
    within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
      combo.name,
    ),
  );
  fireEvent.change(screen.getByLabelText("检查范围"), {
    target: { value: "临时私有字段" },
  });
  const check = screen.getAllByRole("checkbox")[1];
  fireEvent.click(check);
  for (const action of ["使用所选", "追加所选"]) {
    fireEvent.click(button(action));
    expect(screen.getByText(/未选.*检查范围/)).toBeTruthy();
    fireEvent.click(button("取消"));
    expect(check).toHaveProperty("checked", false);
  }
  fireEvent.click(check);
  expect(screen.getByLabelText("检查范围")).toHaveProperty(
    "value",
    "临时私有字段",
  );
  fireEvent.click(check);
  fireEvent.click(button("追加所选"));
  fireEvent.click(button("确认追加"));
  expect(screen.queryByLabelText("检查范围")).toBeNull();
  expect(document.querySelector(".preview-text")?.textContent).not.toContain(
    "临时私有字段",
  );
}, 15000);

it("在线仅分析与修改要求混合时，按钮与 Ctrl+Enter 都先确认结果，取消不写入", async () => {
  const combo = onlineExample.combinations[0];
  const prompts = onlineExample.prompts.map((item, i) => ({
    ...item,
    role: i === 0 ? "general" : "analysis",
  }));
  mockOnlineWorkspace({ ...onlineExample, prompts });
  await openOnlineRow(combo.name);
  fireEvent.click(
    within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
      combo.name,
    ),
  );
  const field = screen.getByLabelText("检查范围");
  expect(field.getAttribute("aria-invalid")).toBe("false");
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(field, { target: { value: "核对内容" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, shiftKey: true });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, repeat: true });
  expect(
    screen.queryByRole("dialog", { name: "确认复制当前预览？" }),
  ).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(button("复制结果"));
  expect(
    screen.getByRole("dialog", { name: "确认复制当前预览？" }),
  ).toBeTruthy();
  fireEvent.click(button("取消"));
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  fireEvent.click(button("复制预览"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain("核对内容");
}, 15000);

it("完整预览和快捷键定位同一资料类型错误，纠正后按原文复制一次", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("按说明文档开发 文档"));
  const input = screen.getByLabelText("说明文档路径");
  expect(document.querySelector(".preview-head")?.textContent).toContain(
    "缺少说明文档路径",
  );
  fireEvent.change(input, { target: { value: "https://docs.invalid/设计" } });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  fireEvent.click(button("展开预览"));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "完整预览" })).getByRole(
      "button",
      { name: "复制提示词" },
    ),
  );
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "docs/需求.md" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain("docs/需求.md");
});

it("资料在最终检查时变成文件夹，专用字段不给直接写入或按原文绕过", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  ipc.mockImplementation(async (cmd) => {
    if (cmd === "load_library")
      return {
        revision: 0,
        content: JSON.stringify({ ...defaults, remember: false }),
      };
    if (cmd === "check_references") return ["folder"];
    throw Error("未模拟的命令");
  });
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("按说明文档开发 文档"));
  const input = screen.getByLabelText("说明文档路径");
  fireEvent.change(input, { target: { value: "D:/合成/文件夹" } });
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.queryByText("仍然复制")).toBeNull();
  expect(
    await within(input.closest<HTMLElement>(".group-field")!).findByText(
      "请选择文件",
    ),
  ).toBeTruthy();
});
it("临时预览只有空白，普通和展开复制均不可用，快捷键也不写剪贴板", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("移除"));
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "已有内容" },
  });
  fireEvent.click(button("编辑预览"));
  const edit = screen.getByLabelText("临时编辑预览");
  fireEvent.change(edit, { target: { value: " \n　 " } });
  expect(button(/复制提示词 Ctrl/)).toHaveProperty("disabled", true);
  fireEvent.keyDown(edit, { key: "Enter", ctrlKey: true });
  fireEvent.click(button("展开预览"));
  expect(
    within(await screen.findByRole("dialog", { name: "完整预览" })).getByRole(
      "button",
      { name: "复制提示词" },
    ),
  ).toHaveProperty("disabled", true);
  expect(writeText).not.toHaveBeenCalled();
});

/** 同名、同时间的合成草稿，独立保存点不占八个暂存位。 */
function draftSession(count: number, checkpoint: boolean) {
  const record = (i: number) => ({
    id: crypto.randomUUID(),
    name: "新任务",
    updatedAt: 1000,
    ids: [defaults.prompts[i % defaults.prompts.length].id],
    mode: "all",
    include: false,
    notesOn: true,
    lastFlow: "通用",
    values: { 补充需求: "未公开内容" + i },
    imported: {},
  });
  const data = {
    ...defaults,
    persistDrafts: true,
    workspaceDrafts: Array.from({ length: count }, (_, i) => record(i)),
    savedWorkspace: checkpoint ? record(20) : undefined,
  };
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
}
it.each([
  [0, false],
  [7, false],
  [8, false],
  [7, true],
  [8, true],
] as const)(
  "暂存 %i 份、独立保存点 %s，原地保存与新建需分别判断实际空位",
  async (count, checkpoint) => {
    draftSession(count, checkpoint);
    start();
    fireEvent.change(await screen.findByLabelText("任务说明"), {
      target: { value: "新输入" },
    });
    fireEvent.click(button(/草稿 · 当前草稿/));
    expect(button("保存当前草稿")).toHaveProperty(
      "disabled",
      count + Number(checkpoint) > 8,
    );
    expect(button("暂存当前并新建空白草稿")).toHaveProperty(
      "disabled",
      count + Number(checkpoint) >= 8,
    );
    if (count + Number(checkpoint) >= 8)
      expect(screen.getByRole("dialog").textContent).toContain("暂存区已满");
    if (count + Number(checkpoint) > 8)
      expect(document.querySelector(".draft-row button")).toHaveProperty(
        "disabled",
        true,
      );
    expect((await loadLibrary()).data.workspaceDrafts).toHaveLength(count);
  },
);
it("只改空草稿名称后切换同名草稿，不承诺暂存，删除与切换使用同一真实目标", async () => {
  draftSession(3, false);
  const targetId = (await loadLibrary()).data.workspaceDrafts[1].id;
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.change(screen.getByLabelText("暂存名称"), {
    target: { value: "还没开始" },
  });
  const row = document.querySelectorAll<HTMLElement>(".draft-row")[1];
  expect(row.textContent).toContain(defaults.prompts[1].name);
  expect(row.textContent).not.toContain("未公开内容");
  fireEvent.click(
    within(row).getByRole("button", { name: /删除草稿.*第 2 份/ }),
  );
  expect(
    screen.getByRole("dialog", { name: "删除暂存草稿？" }).textContent,
  ).toContain("第 2 份");
  fireEvent.click(button("取消"));
  fireEvent.click(within(row).getByRole("button", { name: /^新任务/ }));
  expect(screen.queryByText("暂存并切换")).toBeNull();
  expect(
    screen.getByRole("dialog", { name: "切换工作台草稿？" }).textContent,
  ).toContain("第 2 份");
  fireEvent.click(button("放弃名称并切换"));
  await waitFor(() =>
    expect(screen.getByLabelText("任务说明")).toHaveProperty(
      "value",
      "未公开内容1",
    ),
  );
  const { data } = await loadLibrary();
  expect(data.workspaceDrafts).toHaveLength(2);
  expect(data.savedWorkspace?.id).toBe(targetId);
});
it("没有可清输入时不弹窗，隐藏变量只报告数量，立即撤销可取回原值", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("清空输入"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("按说明文档开发 文档"));
  fireEvent.change(screen.getByLabelText("说明文档路径"), {
    target: { value: "私有/示例.md" },
  });
  fireEvent.click(button("清空附加片段"));
  fireEvent.click(button("清空输入"));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("1 个当前未显示的填写项");
  expect(dialog.textContent).not.toContain("私有");
  expect(document.activeElement).toBe(button("取消"));
  fireEvent.click(button("清空"));
  const notice = (await screen.findByText("已清空输入")).closest("li")!;
  fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  fireEvent.click(button("按说明文档开发 文档"));
  expect(screen.getByLabelText("说明文档路径")).toHaveProperty(
    "value",
    "私有/示例.md",
  );
});

it("复制成功但写库失败可在原处仅补记历史，输入变化后不能补写旧版", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const saves: string[] = [];
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "load_library")
      return {
        revision: 1,
        content: JSON.stringify({ ...defaults, remember: true }),
      };
    if (cmd === "save_library") {
      saves.push((args as { content: string }).content);
      if (saves.length !== 2) throw "磁盘已满";
      return 2;
    }
    throw "未模拟的命令";
  });
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "只写入一次" } });
  fireEvent.click(button(/复制提示词 Ctrl/));
  const retry = await screen.findByRole("button", { name: "补记历史" });
  expect(document.querySelector(".copy-foot")?.textContent).toContain(
    "已复制，未记入历史",
  );
  fireEvent.click(retry);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "补记历史" })).toBeNull(),
  );
  expect(JSON.parse(saves[1]).history).toEqual(JSON.parse(saves[0]).history);
  expect(writeText.mock.calls.length).toBe(1);
  fireEvent.change(notes, { target: { value: "第二版" } });
  fireEvent.click(button(/复制提示词 Ctrl/));
  await screen.findByRole("button", { name: "补记历史" });
  fireEvent.change(notes, { target: { value: "第三版" } });
  expect(screen.queryByRole("button", { name: "补记历史" })).toBeNull();
  expect(saves).toHaveLength(3);
  expect(writeText.mock.calls.length).toBe(2);
}, 15000);

it.each([true, false])(
  "慢收藏成功为 %s 时即时拦截重复操作，稍后禁用互斥按钮且仍可筛选",
  async (success) => {
    vi.mocked(isTauri).mockReturnValue(true);
    let finish!: (revision: number) => void;
    let fail!: (message: string) => void;
    const saved = new Promise<number>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    ipc.mockImplementation(async (cmd) => {
      if (cmd === "load_library")
        return { revision: 1, content: JSON.stringify(defaults) };
      if (cmd === "save_library") return saved;
      throw "未模拟的命令";
    });
    start();
    await screen.findByText("主提示词");
    fireEvent.click(button(/^提示词库/));
    const records = document.querySelectorAll<HTMLElement>(
      ".library-records .record",
    );
    const star = within(records[0]).getByRole("button", { name: /收藏/ });
    const second = within(records[1]).getByRole("button", { name: /收藏/ });
    const copy = within(records[1]).getByRole("button", { name: /复制原文/ });
    fireEvent.click(star);
    expect(second).toHaveProperty("disabled", false);
    fireEvent.click(star);
    fireEvent.click(second);
    fireEvent.click(copy);
    expect(await screen.findByText(/上一项操作尚未完成/)).toBeTruthy();
    await waitFor(() => expect(second).toHaveProperty("disabled", true));
    expect(copy).toHaveProperty("disabled", true);
    expect(
      document.querySelector(".library-records .sort-handle"),
    ).toHaveProperty("disabled", true);
    expect(
      ipc.mock.calls.filter(([cmd]) => cmd === "save_library"),
    ).toHaveLength(1);
    expect(writeText).not.toHaveBeenCalled();
    const search = screen.getByPlaceholderText("搜索提示词名称、分类或正文");
    fireEvent.change(search, { target: { value: "使用期间仍可检索" } });
    await act(async () => (success ? finish(2) : fail("磁盘已满")));
    expect(search).toHaveProperty("value", "使用期间仍可检索");
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() =>
      expect(
        document.querySelector(".library-records .record button[aria-pressed]"),
      ).toHaveProperty("disabled", false),
    );
    if (!success) expect(await screen.findByText(/保存失败/)).toBeTruthy();
  },
  15000,
);

/** 浏览器先改变滚动量，再通知 React。两步之间可能插入复制回执、打开详情等父层重绘。 */
it("历史原文重绘不抢回刚滚动的位置，返回才恢复，改词才归零", async () => {
  const history = [
    { id: crypto.randomUUID(), name: "复核", time: 1, text: "合同" },
  ];
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, remember: true, history }),
    }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("复制历史"));
  const list = () => document.querySelector<HTMLElement>(".history-records")!;
  list().scrollTop = 40;
  fireEvent.scroll(list());
  // 不派发第二次 scroll，确保复现重绘与浏览器派发事件的先后顺序。
  list().scrollTop = 180;
  fireEvent.click(button(/^查看历史原文 · 复核/));
  expect(list().scrollTop).toBe(180);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }),
  );
  fireEvent.scroll(list());
  fireEvent.click(button("快捷组合"));
  fireEvent.click(button("复制历史"));
  expect(list().scrollTop).toBe(180);
  fireEvent.change(screen.getByPlaceholderText("搜索提示词、禅道编号或正文"), {
    target: { value: "合同" },
  });
  expect(list().scrollTop).toBe(0);
  expect(button(/^查看历史原文 · 复核/)).toBeTruthy();
});

/** 原记录移到首位时，浏览器可能按列表上方的另一行调整滚动量。用户自己滚动必须优先。 */
it.each([false, true])(
  "鼠标重拷保留相邻行，等待期间主动滚动为 %s",
  async (manual) => {
    const history = ["一", "二", "三"].map((text) => ({
      id: crypto.randomUUID(),
      name: "复核",
      time: 1,
      text,
    }));
    localStorage.setItem(
      "agent-tips.library.v1",
      JSON.stringify({
        revision: 1,
        content: JSON.stringify({ ...defaults, remember: true, history }),
      }),
    );
    start();
    await screen.findByText("主提示词");
    fireEvent.click(button("复制历史"));
    const list = document.querySelector<HTMLElement>(".history-records")!;
    const entries = list.querySelectorAll<HTMLElement>("[data-row-id]");
    const copy = within(entries[1]).getByRole("button", {
      name: /^复制当时原文/,
    });
    // jsdom 没有排版。原邻项在内容中的起点保持不变，视觉位置随滚动量移动。
    vi.spyOn(entries[2], "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 360 - list.scrollTop, 400, 60),
    );
    list.scrollTop = 180;
    fireEvent.scroll(list);
    copy.focus();
    fireEvent.click(copy, { detail: 1 });
    if (manual) fireEvent.wheel(list, { deltaY: 60 });
    list.scrollTop = 240;
    await waitFor(() => expect(entries[1].isConnected).toBe(false));
    expect(writeText).toHaveBeenCalledWith("二");
    expect(entries[2].isConnected).toBe(true);
    expect(list.scrollTop).toBe(manual ? 240 : 180);
  },
);

it("键盘复制相似历史后跟随本次新记录，删除后交还相邻的安全入口", async () => {
  const history = ["第一", "第二", "第三"].map((end) => ({
    id: crypto.randomUUID(),
    name: "同名任务",
    time: 1000,
    text: "相同开头".repeat(50) + end,
  }));
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, remember: true, history }),
    }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("复制历史"));
  const copies = screen.getAllByRole("button", {
    name: /^复制当时原文 · 同名任务/,
  });
  expect(new Set(copies.map((n) => n.getAttribute("aria-label"))).size).toBe(3);
  copies[1].focus();
  fireEvent.click(copies[1]);
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: /^复制当时原文/ })[0]).toBe(
      document.activeElement,
    ),
  );
  expect(writeText).toHaveBeenCalledWith(history[1].text);
  const remove = screen.getAllByRole("button", {
    name: /^删除记录 · 同名任务/,
  })[0];
  remove.focus();
  fireEvent.click(remove);
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(
      /^查看历史原文 · 同名任务/,
    ),
  );
  expect((await loadLibrary()).data.history.map((h) => h.id)).toEqual([
    history[0].id,
    history[2].id,
  ]);
});
it("按键收藏跨分组后焦点仍在原条目，再次操作不会落到同一坐标的其他记录", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("提示词库"));
  const row = Array.from(
    document.querySelectorAll<HTMLElement>(".library-records .record"),
  ).find((r) => r.querySelector("[aria-pressed=false]"))!;
  const star = within(row).getByRole("button", { name: /^收藏 · / });
  const name = star.getAttribute("aria-label")!.slice("收藏 · ".length);
  star.focus();
  fireEvent.click(star);
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "取消收藏 · " + name,
    ),
  );
  fireEvent.click(document.activeElement!);
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "收藏 · " + name,
    ),
  );
}, 15000);

/** 组合管理本身在模态层，不能从遮罩下点击工作台通知来恢复删除。 */
it.each([false, true])(
  "删除唯一组合后在可操作层只撤销一次，关闭管理窗 %s",
  async (closeManager) => {
    start();
    fireEvent.click(
      await screen.findByRole("button", { name: "管理常用组合" }),
    );
    const manager = screen.getByRole("dialog", { name: "管理常用组合" });
    fireEvent.click(within(manager).getByRole("button", { name: /删除组合/ }));
    const confirmation = screen.getByRole("dialog", {
      name: "删除「提交前检查」？",
    });
    expect(document.activeElement).toBe(
      within(confirmation).getByRole("button", { name: "取消" }),
    );
    expect(
      within(confirmation).queryByRole("button", { name: "关闭" }),
    ).toBeNull();
    const remove = within(confirmation).getByRole("button", { name: "删除" });
    expect(remove.classList.contains("danger")).toBe(true);
    fireEvent.click(remove);
    await within(manager).findByText("还没有常用组合");
    const deleted = await loadLibrary();
    expect(deleted.data.combos).toEqual([]);
    const inside = await within(manager).findByRole("button", { name: /撤销/ });
    if (closeManager)
      fireEvent.click(within(manager).getByRole("button", { name: "完成" }));
    const undo = closeManager
      ? await screen.findByRole("button", { name: "撤销" })
      : inside;
    undo.focus();
    fireEvent.click(undo);
    fireEvent.click(undo);
    await waitFor(async () =>
      expect((await loadLibrary()).data.combos).toEqual(defaults.combos),
    );
    expect((await loadLibrary()).revision).toEqual(deleted.revision + 1);
    expect(screen.queryByRole("dialog", { name: "新建组合" })).toBeNull();
    if (!closeManager) {
      await waitFor(() =>
        expect(manager.contains(document.activeElement)).toBe(true),
      );
      expect(
        within(manager).queryByRole("button", { name: /撤销/ }),
      ).toBeNull();
    }
  },
);
it("组合菜单分隔危险操作，安全取消后不执行删除", async () => {
  start();
  fireEvent.keyDown(
    await screen.findByRole("button", { name: "提交前检查的更多操作" }),
    { key: "Enter" },
  );
  const remove = await screen.findByRole("menuitem", { name: "删除组合" });
  expect(remove.previousElementSibling?.getAttribute("role")).toBe("separator");
  expect(remove.classList.contains("danger")).toBe(true);
  expect(
    screen
      .getByRole("menuitem", { name: /用当前选择更新此组合/ })
      .classList.contains("danger"),
  ).toBe(false);
  fireEvent.click(remove);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((await loadLibrary()).data.combos).toEqual(defaults.combos);
});
it("完整预览只有本层标准复制键有效，标题焦点也复制一次", async () => {
  start();
  fireEvent.change(await screen.findByLabelText("任务说明"), {
    target: { value: "不要吞掉标题按键" },
  });
  fireEvent.click(button("展开预览"));
  const current = screen.getByRole("heading", { name: "完整预览" });
  expect(document.activeElement).toBe(current);
  for (const extra of [
    { altKey: true },
    { shiftKey: true },
    { metaKey: true },
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
  ]) {
    fireEvent.keyDown(current, { key: "Enter", ctrlKey: true, ...extra });
  }
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.keyDown(current, { key: "Enter", ctrlKey: true });
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("不要吞掉标题按键"),
    ),
  );
});

it("切页续用片段筛选和编辑选区，新建草稿或切换阶段不带上次界面", async () => {
  start();
  const find = () =>
    screen.getByPlaceholderText<HTMLInputElement>("搜索片段名称、分类或正文");
  await screen.findByLabelText("任务说明");
  fireEvent.click(button("收藏"));
  fireEvent.change(find(), { target: { value: "Bug" } });
  fireEvent.click(button("编辑预览"));
  const text = screen.getByLabelText<HTMLTextAreaElement>("临时编辑预览");
  expect(document.activeElement).toBe(text);
  fireEvent.change(text, { target: { value: "第一段\n第二段\n第三段" } });
  text.setSelectionRange(4, 7, "backward");
  text.scrollTop = 38;
  const panel = document.querySelector<HTMLElement>(".builder")!;
  panel.scrollTop = 123;
  fireEvent.click(button("复制历史"));
  const back = button("快捷组合");
  act(() => back.focus());
  fireEvent.click(back);
  expect(find().value).toBe("Bug");
  expect(button("收藏").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".builder")?.scrollTop).toBe(123);
  const restored = screen.getByLabelText<HTMLTextAreaElement>("临时编辑预览");
  expect([
    restored.selectionStart,
    restored.selectionEnd,
    restored.selectionDirection,
    restored.scrollTop,
  ]).toEqual([4, 7, "backward", 38]);
  expect(document.activeElement).toBe(back);
  fireEvent.click(button("小改动"));
  expect(find().value).toBe("");
  expect(button("全部").getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(find(), { target: { value: "片段" } });
  fireEvent.click(button("新建草稿"));
  fireEvent.click(button("放弃并新建"));
  expect(find().value).toBe("");
  fireEvent.change(find(), { target: { value: "空白任务" } });
  fireEvent.click(button("新建草稿"));
  expect(find().value).toBe("");
});

it("主项查询先显示当前候选，组词与长按不能选择，关闭再开复位", async () => {
  start();
  await screen.findByLabelText("任务说明");
  const open = () => fireEvent.click(document.querySelector(".field.picker")!);
  open();
  const search = () =>
    screen.getByPlaceholderText<HTMLInputElement>("搜索名称、分类或正文");
  const list = within(screen.getByRole("dialog", { name: "选择主提示词" }));
  fireEvent.change(search(), { target: { value: "按说明文档开发" } });
  expect(list.getByRole("status").textContent).toMatch(/1.*按说明文档开发/);
  expect(
    list
      .getByRole("button", { name: "按说明文档开发 文档" })
      .classList.contains("active"),
  ).toBe(true);
  for (const extra of [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { shiftKey: true },
    { ctrlKey: true },
  ]) {
    fireEvent.keyDown(search(), { key: "Enter", ...extra });
    expect(screen.getByRole("dialog", { name: "选择主提示词" })).toBeTruthy();
  }
  fireEvent.keyDown(search(), { key: "Escape" });
  expect(search().value).toBe("");
  fireEvent.keyDown(search(), { key: "ArrowUp" });
  expect(list.getByRole("status").textContent).toContain(
    "第 " + defaults.prompts.length + " 项",
  );
  fireEvent.change(search(), { target: { value: "从来没有这一项" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(list.getByText("没有匹配的提示词")).toBeTruthy();
  fireEvent.change(search(), { target: { value: "按说明文档开发" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "选择主提示词" })).toBeNull();
  expect(document.querySelector(".field.picker")?.textContent).toContain(
    "按说明文档开发",
  );
  open();
  expect(search().value).toBe("");
});

it("同文附加项按 ID 定位，开始编辑时落在已定位段，不修改正文", async () => {
  const list = [1, 2].map((i) => ({
    id: "same-" + i,
    name: "相同内容" + i,
    body: "完全相同的约束",
    category: "规范",
    star: false,
  }));
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({
        ...defaults,
        prompts: [...defaults.prompts, ...list],
      }),
    }),
  );
  start();
  await screen.findByLabelText("任务说明");
  for (const p of list) fireEvent.click(button(p.name + " 规范"));
  const text = document.querySelector(".preview-text")!.textContent!;
  const target = document.querySelector(
    ".preview-source-block[data-prompt-id='same-2']",
  )!;
  fireEvent.click(button("相同内容2"), { detail: 0 });
  expect(target.classList.contains("preview-highlight")).toBe(true);
  expect(document.activeElement).toBe(target);
  fireEvent.click(button("编辑预览"));
  const area = screen.getByLabelText<HTMLTextAreaElement>("临时编辑预览");
  expect(area.value).toBe(text);
  expect(document.activeElement).toBe(area);
  expect(area.selectionStart).toBe(text.lastIndexOf("完全相同的约束"));
  expect(area.selectionEnd).toBe(area.selectionStart);
});

/** 普通填写与新建都要先处理本层放弃保护。只有取消才恢复同一搜索，成功后不能粘住旧词。 */
it("统一搜索转普通填写，放弃回到同 ID 和滚动位置，成功复制结束本次检索", async () => {
  const items = ["甲", "乙"].map((suffix, i) => ({
    id: "return-" + i,
    name: "核验" + suffix,
    category: "规范",
    body: "校验内容{{批次}}",
    star: false,
  }));
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({
        ...defaults,
        prompts: [...items, ...defaults.prompts],
      }),
    }),
  );
  start();
  const notes = await screen.findByLabelText("任务说明");
  act(() => notes.focus());
  doubleShiftSearch(notes);
  const find = () =>
    screen.getByPlaceholderText<HTMLInputElement>(
      "搜索提示词、组合或快捷追问，支持多个关键词",
    );
  fireEvent.change(find(), { target: { value: "核验" } });
  fireEvent.keyDown(find(), { key: "ArrowDown" });
  screen.getByRole("group", { name: "搜索结果" }).scrollTop = 51;
  fireEvent.keyDown(find(), { key: "Enter" });
  const filling = within(
    screen.getByRole("dialog", { name: "填写后复制 · 核验乙" }),
  );
  fireEvent.change(filling.getByLabelText("批次"), {
    target: { value: "未完成" },
  });
  fireEvent.click(filling.getByText("取消"));
  fireEvent.click(button("继续填写"));
  expect(screen.getByLabelText("批次")).toHaveProperty("value", "未完成");
  fireEvent.click(button("取消"));
  fireEvent.click(button("放弃填写"));
  await waitFor(() => expect(document.activeElement).toBe(find()));
  expect(find().value).toBe("核验");
  expect(
    screen.getByRole("group", { name: "核验乙" }).getAttribute("aria-current"),
  ).toBe("true");
  expect(screen.getByRole("group", { name: "搜索结果" }).scrollTop).toBe(51);
  fireEvent.keyDown(find(), { key: "ArrowUp" });
  fireEvent.keyDown(find(), { key: "Enter" });
  expect(
    screen.getByRole("dialog", { name: "填写后复制 · 核验甲" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("批次"), { target: { value: "B组" } });
  fireEvent.click(button("复制结果"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writeText).toHaveBeenCalledWith("校验内容B组");
  expect(writeText).toHaveBeenCalledTimes(1);
  doubleShiftSearch(window, 2000);
  expect(find().value).toBe("");
}, 15000);

it("统一搜索新建不继承隐藏的收藏或分类，放弃返回原词，库内新建仍按可见筛选", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("提示词库"));
  fireEvent.click(button("收藏"));
  fireEvent.click(button("新建提示词"));
  const favorite = () =>
    screen.getByLabelText<HTMLInputElement>("收藏").checked;
  expect(favorite()).toBe(true);
  fireEvent.click(button("取消"));
  fireEvent.click(button("复制历史"));
  doubleShiftSearch(window);
  const find = () =>
    screen.getByPlaceholderText<HTMLInputElement>(
      "搜索提示词、组合或快捷追问，支持多个关键词",
    );
  fireEvent.change(find(), { target: { value: "私有检索示例不存在" } });
  fireEvent.click(button("新建提示词"));
  expect(screen.getByPlaceholderText("为提示词起个名字")).toHaveProperty(
    "value",
    "",
  );
  expect(favorite()).toBe(false);
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "试写" },
  });
  fireEvent.click(button("取消"));
  fireEvent.click(button("继续编辑"));
  expect(screen.getByLabelText("提示词正文")).toHaveProperty("value", "试写");
  fireEvent.click(button("取消"));
  fireEvent.click(button("放弃修改"));
  await waitFor(() => expect(document.activeElement).toBe(find()));
  expect(find().value).toBe("私有检索示例不存在");
  fireEvent.keyDown(find(), { key: "Escape" });
  fireEvent.keyDown(find(), { key: "Escape" });
  fireEvent.click(button("提示词库"));
  expect(button("收藏").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("规范"));
  doubleShiftSearch(window, 2000);
  fireEvent.change(find(), { target: { value: "私有检索示例不存在" } });
  fireEvent.click(button("新建提示词"));
  expect(screen.getByRole("combobox", { name: "分类" }).textContent).toContain(
    "需求",
  );
  fireEvent.change(screen.getByPlaceholderText("为提示词起个名字"), {
    target: { value: "新一批" },
  });
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "实际保存内容" },
  });
  fireEvent.click(button("保存提示词"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button("规范").getAttribute("aria-pressed")).toBe("true");
  expect((await loadLibrary()).data.prompts[0]).toMatchObject({
    name: "新一批",
    category: "需求",
    star: false,
  });
}, 15000);

it("组合只追加净新增兼容片段，零项留在搜索或库内且不确认空操作", async () => {
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "这里是正常填写" } });
  await chooseAction("提交前检查的更多操作", "追加到当前组合 · 1 项");
  expect(screen.getByRole("dialog").textContent).toContain("可追加 1 项");
  fireEvent.click(button("只追加兼容约束"));
  expect(notes).toHaveProperty("value", "这里是正常填写");
  expect(screen.getByText("已选 1")).toBeTruthy();
  fireEvent.click(button("编辑预览"));
  fireEvent.change(screen.getByLabelText("临时编辑预览"), {
    target: { value: "保留手改" },
  });
  doubleShiftSearch(window);
  const query = screen.getByPlaceholderText(
    "搜索提示词、组合或快捷追问，支持多个关键词",
  );
  fireEvent.change(query, { target: { value: "提交前检查" } });
  const row = within(screen.getByRole("group", { name: "提交前检查" }));
  expect(
    row.getByRole("button", { name: "无可追加项 · 提交前检查" }),
  ).toHaveProperty("disabled", true);
  fireEvent.keyDown(query, { key: "Enter", shiftKey: true });
  expect(screen.getByRole("dialog", { name: "统一搜索" })).toBeTruthy();
  fireEvent.keyDown(query, { key: "Escape" });
  fireEvent.keyDown(query, { key: "Escape" });
  fireEvent.click(button("提示词库"));
  fireEvent.keyDown(button("通用需求开发的更多操作"), { key: "Enter" });
  const disabled = await screen.findByRole("menuitem", { name: "已在工作台" });
  expect(disabled.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(disabled, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(button(/使用 · 仅用这条.*通用需求开发/)).toBeTruthy();
  fireEvent.click(button("快捷组合"));
  expect(screen.getByLabelText("临时编辑预览")).toHaveProperty(
    "value",
    "保留手改",
  );
});

it("自由输入后首个候选设为主项，可继续检索追加，说明原文不丢", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("新建草稿"));
  const notes = screen.getByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "先说明后选模板" } });
  const search = screen.getByPlaceholderText("搜索片段名称、分类或正文");
  act(() => search.focus());
  fireEvent.change(search, { target: { value: "范围控制与代码复用" } });
  expect(
    document.querySelector(".fragment-toolbar [role=status]")?.textContent,
  ).toContain("回车设为主提示词");
  fireEvent.keyDown(search, { key: "Enter" });
  expect(document.activeElement).toBe(search);
  expect(search).toHaveProperty("value", "范围控制与代码复用");
  expect(screen.getByText("已选 0")).toBeTruthy();
  expect(document.querySelector(".field.picker")?.textContent).toContain(
    "范围控制与代码复用",
  );
  expect(
    document
      .querySelector(".preview-text")
      ?.textContent?.trim()
      .endsWith("先说明后选模板"),
  ).toBe(true);
  fireEvent.change(search, { target: { value: "复核" } });
  expect(
    document.querySelector(".fragment-toolbar [role=status]")?.textContent,
  ).toContain("回车添加片段");
  fireEvent.keyDown(search, { key: "Enter" });
  expect(screen.getByText("已选 1")).toBeTruthy();
  expect(document.activeElement).toBe(search);
  expect(screen.getByLabelText("任务说明")).toHaveProperty(
    "value",
    "先说明后选模板",
  );
});

it("键盘从工单菜单填写说明，放弃后返回原行，不误选同号工单", async () => {
  await openTicketWorkspace();
  const row = screen.getByRole("row", { name: /任务 #2 / });
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  const command = await screen.findByRole("menuitem", { name: "填写单项说明" });
  act(() => command.focus());
  fireEvent.keyDown(command, { key: "Enter" });
  const note = await screen.findByLabelText("本条补充说明");
  fireEvent.change(note, { target: { value: "尝试填写" } });
  fireEvent.click(button("取消"));
  fireEvent.click(button(/放弃.*填/));
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(screen.getByLabelText("选择 #2 · 任务")).toHaveProperty(
    "checked",
    false,
  );
});

// 删除、取消恢复、正式恢复都要走工作台提交链。管理页显示名称相同仍不足以证明原 ID 被选中。
it("删除再恢复流程阶段后，工作台切回原模板且填写仍在", async () => {
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "跨阶段保留" } });
  // 按实际操作区查询，避免每次切换阶段都遍历整页提示词、预览和隐藏的背景按钮。
  const workflow = () =>
    within(document.querySelector<HTMLElement>(".workflow")!);
  const activeDialog = () => within(screen.getByRole("dialog"));
  fireEvent.click(workflow().getByRole("button", { name: "小改动" }));
  const enter = () => {
    fireEvent.click(workflow().getByRole("button", { name: "管理流程" }));
    fireEvent.click(
      within(activeDialog().getByRole("group", { name: "通用" })).getByRole(
        "button",
        {
          name: "管理阶段 · 通用",
        },
      ),
    );
  };
  const row = () =>
    within(activeDialog().getByRole("group", { name: "需求开发" }));
  const exit = async () => {
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  enter();
  fireEvent.click(row().getByRole("button", { name: "删除 · 需求开发" }));
  fireEvent.click(activeDialog().getByRole("button", { name: "确认删除" }));
  await waitFor(() =>
    expect(row().getByRole("button", { name: "恢复 · 需求开发" })).toBeTruthy(),
  );
  fireEvent.click(row().getByRole("button", { name: "恢复 · 需求开发" }));
  fireEvent.click(activeDialog().getByRole("button", { name: "取消" }));
  await exit();
  expect(workflow().queryByRole("button", { name: "需求开发" })).toBeNull();
  enter();
  fireEvent.click(row().getByRole("button", { name: "恢复 · 需求开发" }));
  fireEvent.click(activeDialog().getByRole("button", { name: "确认恢复" }));
  await waitFor(() =>
    expect(
      row().getByRole("button", { name: "编辑关联 · 需求开发" }),
    ).toBeTruthy(),
  );
  await exit();
  fireEvent.click(workflow().getByRole("button", { name: "需求开发" }));
  expect(
    workflow()
      .getByRole("button", { name: "需求开发" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.getByLabelText("任务说明")).toHaveProperty(
    "value",
    "跨阶段保留",
  );
  const data = (await loadLibrary()).data;
  const stage = data.organization.stages.find((s) => s.id === "通用:general");
  expect(stage?.promptId).toBe("general");
  expect(document.querySelector(".preview")?.textContent).toContain(
    "跨阶段保留",
  );
});

/** 连续编辑的目标必须留在当前业务范围，删除后不应把下一个危险按钮交给回车。 */
it("连续增删规则和项目资料始终定位到新行、相邻行或添加入口", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("设置"));
  fireEvent.click(button("项目规则"));
  const press = (control: HTMLElement) => {
    control.focus();
    fireEvent.click(control);
  };
  const field = (name: string, index: number) =>
    screen.getAllByLabelText(name)[index];
  const remove = (name: string, index: number) =>
    screen.getAllByRole("button", { name: new RegExp("^" + name + " · ") })[
      index
    ];
  for (let i = 0; i < 3; i++) {
    press(button("新增"));
    expect(document.activeElement).toBe(field("匹配内容", i));
    fireEvent.change(field("匹配内容", i), { target: { value: "规则" + i } });
  }
  press(remove("移除这条项目规则及其资料", 1));
  expect(document.activeElement).toBe(field("匹配内容", 1));
  expect(document.activeElement).toHaveProperty("value", "规则2");
  press(remove("移除这条项目规则及其资料", 1));
  expect(document.activeElement).toBe(field("匹配内容", 0));
  for (let i = 0; i < 3; i++) {
    press(button("添加资料"));
    expect(document.activeElement).toBe(field("资料名称", i));
  }
  const last = field("资料名称", 2);
  press(remove("移除项目资料", 1));
  expect(document.activeElement).toBe(last);
  press(remove("移除项目资料", 1));
  expect(document.activeElement).toBe(field("资料名称", 0));
  press(remove("移除项目资料", 0));
  expect(document.activeElement).toBe(button("添加资料"));
  press(remove("移除这条项目规则及其资料", 0));
  expect(document.activeElement).toBe(button("新增"));
});

it("连续增删快捷追问保留下一候选，移除后只回安全手柄或搜索", async () => {
  start();
  await screen.findByText("主提示词");
  const entry = button("管理快捷追问");
  entry.focus();
  fireEvent.click(entry);
  const choices = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        ".prompt-choices button.option",
      ),
    );
  const handles = () => screen.queryAllByRole("button", { name: /^排序 / });
  const remove = () =>
    screen.getAllByRole("button", { name: /^移出快捷追问 · / });
  const press = (control: HTMLElement) => {
    control.focus();
    fireEvent.click(control);
  };
  const [a, b, c] = choices();
  press(a);
  expect(document.activeElement).toBe(b);
  press(b);
  expect(document.activeElement).toBe(c);
  const last = handles().at(-1);
  press(remove().at(-2)!);
  expect(document.activeElement).toBe(last);
  while (remove().length > 1) press(remove()[0]);
  expect(document.activeElement).toBe(
    screen.getByPlaceholderText("搜索并添加提示词"),
  );
  press(remove()[0]);
  expect(document.activeElement).toBe(
    screen.getByPlaceholderText("搜索并添加提示词"),
  );
  press(button("取消"));
  expect(document.activeElement).toBe(button("继续编辑"));
  press(button("放弃修改"));
  await waitFor(() => expect(document.activeElement).toBe(entry));
});

it("无检索词点选片段和移除末条片段后可直接继续检索", async () => {
  start();
  await screen.findByText("主提示词");
  const search = screen.getByPlaceholderText("搜索片段名称、分类或正文");
  const first = document.querySelector<HTMLButtonElement>(
    ".fragment-row .option",
  )!;
  act(() => first.focus());
  fireEvent.click(first, { detail: 1 });
  expect(document.activeElement).toBe(search);
  const remove = button(/^移除片段/);
  act(() => remove.focus());
  fireEvent.click(remove);
  expect(document.activeElement).toBe(search);
});

it("工单已选移除中间和最后一行，回到相邻说明、可见结果或搜索", async () => {
  await openTicketWorkspace();
  fireEvent.click(screen.getByLabelText("选择 #2 · 任务"));
  fireEvent.click(button(/已选 2 · 排序/));
  const press = (target: HTMLElement) => {
    target.focus();
    fireEvent.click(target);
  };
  press(button(/从面板已选中移除工单.*任务 #1/));
  expect(document.activeElement).toBe(
    screen.getByLabelText("任务 #2 单项说明"),
  );
  fireEvent.change(screen.getByPlaceholderText("搜索编号或标题"), {
    target: { value: "没有匹配的关键词" },
  });
  await screen.findByText("已加载范围内没有匹配项");
  press(button("清空选择"));
  expect(document.activeElement).toBe(
    screen.getByPlaceholderText("搜索编号或标题"),
  );
  fireEvent.click(button("重置筛选"));
  fireEvent.click(await screen.findByLabelText("选择 #2 · 任务"));
  press(button("清空选择"));
  expect(document.activeElement).toBe(
    screen.getByRole("row", { name: /任务 #2 / }),
  );
  fireEvent.click(screen.getByLabelText("选择 #2 · 任务"));
  fireEvent.click(screen.getByLabelText("选择 #1 · 任务"));
  fireEvent.click(button("仅关联工单"));
  fireEvent.click(button("关联工单 · 2"));
  press(button(/移除此关联工单.*任务 #2/));
  expect(document.activeElement).toBe(
    screen.getByLabelText("任务 #1 单项说明"),
  );
  press(button("移除全部关联"));
  press(button("确认移除"));
  await waitFor(() =>
    expect(document.activeElement).toBe(button("从禅道选择")),
  );
});

it("从管理组合第三层继续编辑返回本层，确认放弃回到原新建入口", async () => {
  start();
  fireEvent.click(await screen.findByRole("button", { name: "管理常用组合" }));
  const entry = button("新建组合");
  entry.focus();
  fireEvent.click(entry);
  const field = await screen.findByLabelText("组合名称");
  fireEvent.change(field, { target: { value: "未保存的组合" } });
  const cancel = button("取消");
  const press = (control: HTMLElement) => {
    control.focus();
    fireEvent.click(control);
  };
  press(cancel);
  press(button("继续编辑"));
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  expect(field).toHaveProperty("value", "未保存的组合");
  press(cancel);
  press(button("放弃修改"));
  await waitFor(() => expect(document.activeElement).toBe(entry));
  expect(
    (await loadLibrary()).data.combos.some((c) => c.name === "未保存的组合"),
  ).toBe(false);
});

/** 过期重验可以在填写窗口已打开时返回。断言 DOM 与可编辑值，避免只用 disabled 掩盖旧正文。 */
function expectNoTicketContent() {
  const text = [
    document.body.textContent,
    ...Array.from(
      document.querySelectorAll("input,textarea"),
      (field) => (field as HTMLInputElement).value,
    ),
  ];
  expect(text.join("")).not.toMatch(/样例条目 1|task-view-1\.html/);
}

it.each(["尾部", "模板", "手改"])(
  "已关联%s移出待办后保持原文，可再次复制，重新出现时仍需确认",
  async (type) => {
    const response = await openTicketWorkspace();
    fireEvent.click(button(/已选 1 · 排序/));
    fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
      target: { value: "核对修复" },
    });
    fireEvent.click(button(type === "尾部" ? "仅关联工单" : "套用场景"));
    fireEvent.change(screen.getByLabelText("任务说明"), {
      target: { value: "请再次检查" },
    });
    if (type === "手改") {
      fireEvent.click(button("编辑预览"));
      const field = screen.getByLabelText(
        "临时编辑预览",
      ) as HTMLTextAreaElement;
      fireEvent.change(field, { target: { value: field.value + "保留手改" } });
    }
    const body = () =>
      (screen.queryByLabelText("临时编辑预览") as HTMLTextAreaElement | null)
        ?.value ?? document.querySelector(".preview-text")?.textContent;
    const before = body();
    expect(before).toContain("task-view-1.html");
    expect(before).toContain("核对修复");
    fireEvent.click(button(/复制提示词 Ctrl/));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(before));
    response.two = false;
    fireEvent.click(button("刷新任务和 Bug"));
    await screen.findByText(/已不在待办/);
    expect(body()).toBe(before);
    fireEvent.click(button("展开预览"));
    const dialog = within(screen.getByRole("dialog"));
    if (type === "尾部") {
      fireEvent.click(
        dialog.getByRole("button", { name: "复制本段 · 关联工单 · 1" }),
      );
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(writeText.mock.calls[1][0]).toContain("task-view-1.html");
      expect(writeText.mock.calls[1][0]).not.toContain("请再次检查");
    }
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(button(/复制提示词 Ctrl/).matches(":disabled")).toBe(false),
    );
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    const count = type === "尾部" ? 3 : 2;
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(count));
    expect(writeText).toHaveBeenLastCalledWith(before);
    fireEvent.click(button("关联工单 · 1"));
    expect(screen.getByLabelText("任务 #1 单项说明")).toHaveProperty(
      "value",
      "核对修复",
    );
    fireEvent.click(button("复制工单链接 · 任务 #1"));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        config.server + "/task-view-1.html",
      ),
    );
    response.two = true;
    fireEvent.click(button("刷新任务和 Bug"));
    await screen.findByRole("button", { name: "确认最新信息" });
    fireEvent.click(button(/复制提示词 Ctrl/));
    expect(writeText).toHaveBeenCalledTimes(count + 1);
  },
  15000,
);

it.each(["尾部", "模板", "手改"])(
  "失权撤下旧工单%s，重试期间不恢复，成功核实才恢复本地输入",
  async (type) => {
    const response = await openTicketWorkspace();
    fireEvent.click(button(/已选 1 · 排序/));
    fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
      target: { value: "待核实备注" },
    });
    fireEvent.click(button(type === "尾部" ? "仅关联工单" : "套用场景"));
    fireEvent.change(screen.getByLabelText("任务说明"), {
      target: { value: "仍可编辑的本机输入" },
    });
    if (type === "手改") {
      fireEvent.click(button("编辑预览"));
      const edit = screen.getByLabelText("临时编辑预览") as HTMLTextAreaElement;
      fireEvent.change(edit, {
        target: { value: edit.value + "本机的未提交修改" },
      });
    }
    fireEvent.click(button("关联工单 · 1"));
    expect(document.body.textContent).toContain("样例条目 1");
    response.denied = true;
    fireEvent.click(button("刷新任务和 Bug"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /管理已选/ })).toBeNull(),
    );
    expectNoTicketContent();
    expect(screen.getByDisplayValue("仍可编辑的本机输入")).toBeTruthy();
    fireEvent.click(button(/复制提示词 Ctrl/));
    expect(writeText).not.toHaveBeenCalled();
    response.busy = true;
    response.denied = false;
    fireEvent.click(button("刷新任务和 Bug"));
    expectNoTicketContent();
    await act(async () => response.run!());
    await screen.findByRole("button", { name: "关联工单 · 1" });
    if (type === "手改")
      expect(screen.getByLabelText("临时编辑预览")).toHaveProperty(
        "value",
        expect.stringContaining("本机的未提交修改"),
      );
    else
      expect(document.querySelector(".preview-text")?.textContent).toContain(
        "task-view-1",
      );
    expect(document.body.textContent).toContain("待核实备注");
  },
  15000,
);

it.each(["独立预览", "填写单项说明"])(
  "已打开%s时失权隐藏旧信息，同一身份再次核实后继续",
  async (action) => {
    const response = await openTicketWorkspace();
    const refresh = button("刷新");
    if (action === "独立预览") fireEvent.click(button(action));
    else {
      const row = screen.getByRole("row", { name: /任务 #1 / });
      fireEvent.keyDown(row, { key: "F10", shiftKey: true });
      fireEvent.click(await screen.findByRole("menuitem", { name: action }));
      fireEvent.change(await screen.findByLabelText("本条补充说明"), {
        target: { value: "独立窗口新说明" },
      });
    }
    expect(screen.getByRole("dialog").textContent).toMatch(
      /样例条目 1|task-view-1\.html/,
    );
    response.denied = true;
    // 触发已有的同一加载器，模拟到期事件，不为测试新增产品入口。
    fireEvent.click(refresh);
    await screen.findByRole("button", { name: "刷新核实" });
    expectNoTicketContent();
    response.denied = false;
    fireEvent.click(button("刷新核实"));
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toMatch(
        /样例条目 1|task-view-1\.html/,
      ),
    );
    if (action !== "独立预览")
      expect(screen.getByDisplayValue("独立窗口新说明")).toBeTruthy();
  },
  15000,
);

it("面板可见数按筛选计算，工作台的本次引用数随暂停变化，两边选择互不覆盖", async () => {
  await openTicketWorkspace();
  fireEvent.click(screen.getByLabelText("选择 #2 · 任务"));
  fireEvent.click(button("仅关联工单"));
  expect(button("关联工单 · 2").getAttribute("aria-description")).toContain(
    "本次引用 2 条",
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "本次引用" }));
  expect(button("关联工单 · 2").getAttribute("aria-description")).toContain(
    "本次引用 0 条",
  );
  fireEvent.click(button("我的禅道"));
  fireEvent.change(screen.getByPlaceholderText("搜索编号或标题"), {
    target: { value: "样例条目 2" },
  });
  await waitFor(() =>
    expect(screen.queryByLabelText("选择 #1 · 任务")).toBeNull(),
  );
  expect(button(/已选 2 · 排序/).getAttribute("aria-description")).toContain(
    "当前可见 1",
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /取消全选当前显示/ }));
  fireEvent.click(button("快捷组合"));
  expect(button(/管理已选 1 条，当前可见 0/)).toBeTruthy();
  expect(button("关联工单 · 2")).toBeTruthy();
});

/** 自动引用与用户手动追加的链接存在同一控件内，重新核实时不能截断、重排或假定用户选择。 */
it.each(["同内容", "变化", "移出", "失权"])(
  "追问遇到%s刷新，保留手填行并在有权使用时才复制",
  async (scenario) => {
    const data = structuredClone(defaults);
    data.prompts.push({
      id: "question",
      name: "核对任务进度",
      body: "链接 {{禅道链接}}\n{{核对范围}}",
      star: false,
      category: "复核",
    });
    data.shortcutIds = ["question"];
    const response = await openTicketWorkspace(data);
    fireEvent.click(button("仅关联工单"));
    const refresh = button("刷新任务和 Bug");
    fireEvent.click(button("核对任务进度"));
    fireEvent.click(button("引用当前工单"));
    const field = screen.getByLabelText("任务链接") as HTMLTextAreaElement;
    const manual = "https://manual.invalid/task-view-108.html";
    const value = field.value + "\n" + manual;
    expect(value).toContain("task-view-1.html");
    fireEvent.change(field, { target: { value } });
    fireEvent.change(screen.getByLabelText("核对范围"), {
      target: { value: "我手填的范围" },
    });
    if (scenario === "变化") response.firstTitle = "新标题";
    response.denied = scenario === "失权";
    response.two = scenario !== "移出";
    response.busy = true;
    fireEvent.click(refresh);
    const submit = button(/复制追问/);
    expect(submit.matches(":disabled")).toBe(true);
    expect(field.value).toBe(value);
    await act(async () => response.run!());
    if (scenario === "变化") {
      expect(submit.matches(":disabled")).toBe(true);
      expect(screen.getByRole("dialog").textContent).toContain("新标题");
      fireEvent.click(button("确认最新信息，保留手填链接"));
    }
    if (scenario === "失权") {
      expectNoTicketContent();
      expect(submit.matches(":disabled")).toBe(true);
      fireEvent.click(button("刷新核实"));
      expectNoTicketContent();
      response.denied = false;
      await act(async () => response.run!());
      expect(submit.matches(":disabled")).toBe(true);
      fireEvent.click(button("确认最新信息，保留手填链接"));
    }
    if (scenario === "移出") {
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toContain("已不在待办，保留原链接");
      expect(dialog.querySelector(".shortcut-preview")?.textContent).toContain(
        "task-view-1.html",
      );
      expect(submit.matches(":disabled")).toBe(false);
    }
    expect(screen.getByLabelText("任务链接")).toHaveProperty("value", value);
    expect(screen.getByLabelText("核对范围")).toHaveProperty(
      "value",
      "我手填的范围",
    );
    fireEvent.click(submit);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(value);
    expect(writeText.mock.calls[0][0]).toContain("我手填的范围");
  },
  15000,
);

it("单条场景仅关联时合并备注冲突与未转入变量，取消后同内容刷新仍可确认", async () => {
  const data = structuredClone(defaults);
  data.prompts.find((p) => p.id === "develop")!.body += "\n对象 {{场景特有}}";
  const response = await openTicketWorkspace(data);
  fireEvent.click(button(/已选 1 · 排序/));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "面板原说明" },
  });
  fireEvent.click(button("仅关联工单"));
  fireEvent.click(button("关联工单 · 1"));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "工作台原说明" },
  });
  fireEvent.click(button("我的禅道"));
  const refresh = button("刷新");
  const row = screen.getByRole("row", { name: /任务 #1 / });
  fireEvent.click(within(row).getByRole("button", { name: /选择使用场景/ }));
  const field = await screen.findByLabelText("场景特有");
  fireEvent.change(field, { target: { value: "单条场景输入" } });
  expect(screen.getByLabelText("本条补充说明")).toHaveProperty(
    "value",
    "面板原说明",
  );
  fireEvent.click(button("仅关联工单"));
  const risk = screen.getByRole("dialog");
  expect(risk.textContent).toMatch(/场景特有.*本次所选的说明替换工作台/s);
  fireEvent.click(button("取消"));
  expect(field).toHaveProperty("value", "单条场景输入");
  expect(screen.getByLabelText("本条补充说明")).toHaveProperty(
    "value",
    "面板原说明",
  );
  fireEvent.click(button("仅关联工单"));
  response.busy = true;
  fireEvent.click(refresh);
  await act(async () => response.run!());
  fireEvent.click(button("确认关联"));
  await screen.findByRole("button", { name: "关联工单 · 1" });
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    "面板原说明",
  );
  expect(document.querySelector(".preview-text")?.textContent).not.toMatch(
    /工作台原说明|单条场景输入/,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
}, 15000);

it("只有面板有说明时，草稿保存与恢复范围有区别，出厂重置取消不清空面板", async () => {
  await openTicketWorkspace();
  fireEvent.click(button(/已选 1 · 排序/));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "仅面板的记录" },
  });
  fireEvent.change(screen.getByLabelText("本批补充说明"), {
    target: { value: "不持久化的记录" },
  });
  fireEvent.click(button("快捷组合"));
  fireEvent.click(button(/草稿 · /));
  expect(screen.getByRole("dialog").textContent).toMatch(
    /禅道面板.*单项说明、本批补充说明.*不随草稿保存/,
  );
  fireEvent.click(button("关闭"));
  fireEvent.click(button(/^设置/));
  fireEvent.click(button("数据"));
  fireEvent.click(button("恢复默认设置"));
  expect(screen.getByRole("dialog").textContent).not.toContain("本批补充说明");
  fireEvent.click(button("取消"));
  fireEvent.click(button("恢复出厂设置"));
  expect(screen.getByRole("dialog").textContent).toMatch(
    /禅道面板.*单项说明、本批补充说明.*不会写入备份/,
  );
  fireEvent.click(button("取消"));
  fireEvent.click(button("返回"));
  fireEvent.click(button("我的禅道"));
  expect(screen.getByDisplayValue("仅面板的记录")).toBeTruthy();
  expect(screen.getByDisplayValue("不持久化的记录")).toBeTruthy();
  expect(
    ipc.mock.calls.filter(
      ([cmd]) => cmd === "reset_library" || cmd === "save_library",
    ),
  ).toHaveLength(0);
});

it("面板备注保护只拦截退出，关闭到托盘与空白说明不触发确认", async () => {
  const listen = vi
    .fn<windowApi.Window["onCloseRequested"]>()
    .mockResolvedValue(vi.fn());
  const original = vi
    .mocked(windowApi.getCurrentWindow)
    .getMockImplementation();
  vi.mocked(windowApi.getCurrentWindow).mockReturnValue({
    onCloseRequested: listen,
  } as unknown as windowApi.Window);
  try {
    await openTicketWorkspace();
    let hidden = false;
    const previous = ipc.getMockImplementation()!;
    ipc.mockImplementation(async (cmd, args) =>
      cmd === "desktop_close" ? hidden : previous(cmd, args),
    );
    const request = async () => {
      const event = new windowApi.CloseRequestedEvent({
        event: "tauri://close-requested",
        id: 1,
        payload: null,
      });
      await act(async () => {
        await listen.mock.calls[0][0](event);
      });
      return event.isPreventDefault();
    };
    fireEvent.click(button(/已选 1 · 排序/));
    const field = screen.getByLabelText("本批补充说明");
    fireEvent.change(field, { target: { value: "  \n " } });
    expect(await request()).toBe(false);
    fireEvent.change(field, { target: { value: "本批有效说明" } });
    hidden = true;
    expect(await request()).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    hidden = false;
    expect(await request()).toBe(true);
    expect(screen.getByRole("dialog").textContent).toContain(
      "禅道面板的本批补充说明",
    );
    fireEvent.click(button("取消关闭"));
    expect(screen.getByDisplayValue("本批有效说明")).toBeTruthy();
  } finally {
    if (original)
      vi.mocked(windowApi.getCurrentWindow).mockImplementation(original);
    else vi.mocked(windowApi.getCurrentWindow).mockReset();
  }
});

/** 连删到空，首、中、末不一定按栈顺序恢复，不能按删除瞬间的数组下标重放。 */
it.each(["abc", "bca", "cba"])(
  "管理窗内连删三条后按 %s 撤销，保持最初顺序和正确写入次数",
  async (order) => {
    const combos = ["a", "b", "c"].map((id) => ({
      ...defaults.combos[0],
      id,
      name: "组合" + id,
    }));
    localStorage.setItem(
      "agent-tips.library.v1",
      JSON.stringify({
        revision: 1,
        content: JSON.stringify({ ...defaults, combos }),
      }),
    );
    start();
    fireEvent.click(
      await screen.findByRole("button", { name: "管理常用组合" }),
    );
    const manager = within(
      screen.getByRole("dialog", { name: "管理常用组合" }),
    );
    for (const { name } of combos) {
      fireEvent.click(
        manager.getByRole("button", { name: "删除组合 · " + name }),
      );
      // 限定当前目标的确认层，同时验证标题没有使用上一次删除的名称。
      const confirmation = within(
        screen.getByRole("dialog", { name: "删除「" + name + "」？" }),
      );
      fireEvent.click(confirmation.getByRole("button", { name: "删除" }));
      await manager.findByRole("button", {
        name: "撤销 · 已删除组合「" + name + "」",
      });
    }
    expect((await loadLibrary()).data.combos).toEqual([]);
    for (const id of order) {
      fireEvent.click(
        manager.getByRole("button", {
          name: "撤销 · 已删除组合「组合" + id + "」",
        }),
      );
      await manager.findByRole("button", { name: "组合" + id });
    }
    const saved = await loadLibrary();
    expect(saved.revision).toBe(7);
    expect(saved.data.combos).toEqual(combos);
  },
);
it("管理窗撤销失败后在当前行重试，不关闭管理窗口或重复写库", async () => {
  start();
  fireEvent.click(await screen.findByRole("button", { name: "管理常用组合" }));
  const manager = within(screen.getByRole("dialog", { name: "管理常用组合" }));
  fireEvent.click(manager.getByRole("button", { name: /删除组合/ }));
  fireEvent.click(button("删除"));
  const undo = await manager.findByRole("button", { name: /撤销/ });
  const revision = (await loadLibrary()).revision;
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
  try {
    fireEvent.click(undo);
    expect((await manager.findByRole("alert")).textContent).toContain(
      "恢复失败",
    );
    expect((await loadLibrary()).revision).toBe(revision);
    fireEvent.click(undo);
    await manager.findByRole("button", { name: "提交前检查" });
    expect((await loadLibrary()).revision).toBe(revision + 1);
    expect(manager.queryByRole("alert")).toBeNull();
  } finally {
    write.mockRestore();
  }
});
it.each(["直接更新", "另存", "只改收藏", "停用"])(
  "阶段提示词引用区分当前和历史，%s 不改变阶段绑定",
  async (action) => {
    const data = structuredClone(defaults);
    const stage = data.organization.stages.find((s) => s.promptId === "quick")!;
    const other = data.organization.flows.find((f) => f.id !== stage.flowId)!;
    if (action === "停用") stage.enabled = false;
    data.organization.stages.push(
      { ...stage, id: "another", name: "共用步骤", flowId: other.id },
      { ...stage, id: "removed", name: "已移除步骤", deleted: true },
    );
    localStorage.setItem(
      "agent-tips.library.v1",
      JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
    );
    start();
    fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
    await chooseAction("临时小需求与小问题的更多操作", "编辑");
    const edit = within(screen.getByRole("dialog", { name: "编辑提示词" }));
    const impact = edit.getByRole("status").textContent;
    expect(impact).toContain(
      (action === "停用" ? "未启用阶段" : "流程阶段") + " · 通用 → 小改动",
    );
    expect(impact).toContain(other.name + " → 共用步骤");
    expect(impact).toContain("未启用阶段 · 通用 → 已移除步骤");
    if (action === "只改收藏") fireEvent.click(edit.getByLabelText("收藏"));
    else
      fireEvent.change(edit.getByLabelText("提示词正文"), {
        target: { value: "更新后的阶段正文" },
      });
    fireEvent.click(edit.getByRole("button", { name: "保存提示词" }));
    if (action === "直接更新" || action === "另存") {
      const choice = within(
        screen.getByRole("dialog", { name: "提示词被引用，如何保存？" }),
      );
      expect(choice.getByText(/共用步骤/).textContent).not.toContain(
        "已移除步骤",
      );
      fireEvent.click(choice.getByRole("button", { name: "取消" }));
      expect((await loadLibrary()).revision).toBe(1);
      fireEvent.click(edit.getByRole("button", { name: "保存提示词" }));
      fireEvent.click(
        button(action === "另存" ? "另存为新提示词" : "保存并更新引用"),
      );
    }
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = (await loadLibrary()).data;
    expect(saved.organization.stages).toEqual(data.organization.stages);
    const original = saved.prompts.find((p) => p.id === "quick")!;
    expect(original.body).toBe(
      ["直接更新", "停用"].includes(action)
        ? "更新后的阶段正文"
        : data.prompts.find((p) => p.id === "quick")!.body,
    );
    expect(original.star).toBe(action === "只改收藏");
    if (action === "另存")
      expect(
        saved.prompts.find((p) => p.body === "更新后的阶段正文")?.id,
      ).not.toBe("quick");
  },
);

/** 本地模板被删除后留下的独立快照和在线导入采用相同的数据结构，读名不能由是否存在快照推断来源。 */
it("带本地快照的同名历史明确区分版本，按模板恢复不冒充在线来源", async () => {
  const snapshot = {
    ...defaults.prompts[0],
    id: "local-snapshot",
    name: "存档的本地模板",
  };
  const history = ["一", "二"].map((text, i) => ({
    id: "history-" + i,
    time: 10,
    name: "同名任务",
    text,
    draft: {
      ids: [snapshot.id],
      snapshots: [snapshot],
      values: { 补充需求: "历史输入" + text },
    },
  }));
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, remember: true, history }),
    }),
  );
  start();
  fireEvent.change(await screen.findByLabelText("任务说明"), {
    target: { value: "当前工作" },
  });
  fireEvent.click(button("复制历史"));
  const edit = button(/^继续编辑 · 按模板重新生成 · 同名任务.*第 2 条/);
  expect(edit.getAttribute("aria-label")).toContain("历史快照");
  fireEvent.click(edit);
  const dialog = screen.getByRole("dialog", { name: "载入历史任务？" });
  expect(dialog.textContent).not.toContain("在线");
  expect(dialog.textContent).toContain("历史快照");
  fireEvent.click(within(dialog).getByRole("button", { name: "载入" }));
  const notes = await screen.findByLabelText("任务说明");
  expect(notes).toHaveProperty("value", "历史输入二");
  expect(document.activeElement).toBe(notes);
});

it("上一版复制后写历史失败且已改文，保留新输入并准确反馈，不重放任何写入", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  let rejectSave!: (err: string) => void;
  const saving = new Promise<number>((_, reject) => (rejectSave = reject));
  ipc.mockImplementation(async (cmd) => {
    if (cmd === "load_library")
      return {
        revision: 1,
        content: JSON.stringify({ ...defaults, remember: true }),
      };
    if (cmd === "save_library") return saving;
    throw "测试未提供该功能";
  });
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "已经复制的旧版" } });
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() =>
    expect(ipc.mock.calls.some(([cmd]) => cmd === "save_library")).toBe(true),
  );
  fireEvent.change(notes, { target: { value: "待处理的新版本" } });
  await act(async () => rejectSave("磁盘已满"));
  expect(document.querySelector(".copy-foot")?.textContent).toContain(
    "上一版已复制，未记入历史",
  );
  expect(document.querySelector(".copy-foot")?.textContent).toContain(
    "磁盘已满",
  );
  expect(screen.queryByRole("button", { name: "补记历史" })).toBeNull();
  expect(notes).toHaveProperty("value", "待处理的新版本");
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText.mock.calls[0][0]).toContain("已经复制的旧版");
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "save_library")).toHaveLength(
    1,
  );
});

/** 来源可能重用修订号。待确认操作要核实整套声明与有序依赖，也不能因为相同数据刷新吞掉试填。 */
it.each(["成员交换", "取消勾选的依赖变化", "原样刷新"])(
  "在线组合确认期间%s，只有对应版本能带入工作台",
  async (change) => {
    const db = mockOnlineWorkspace();
    const next = structuredClone(onlineExample);
    const combo = next.combinations[0];
    await openOnlineRow(combo.name);
    let release!: (catalog: typeof next) => void;
    db.refresh = new Promise<typeof next>((resolve) => (release = resolve));
    fireEvent.click(button("刷新当前来源"));
    await waitFor(() =>
      expect(
        ipc.mock.calls.filter(([name]) => name === "online_refresh"),
      ).toHaveLength(2),
    );
    fireEvent.click(
      within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
        combo.name,
      ),
    );
    fireEvent.change(screen.getByLabelText("检查范围"), {
      target: { value: "确认时的填写" },
    });
    fireEvent.click(screen.getAllByRole("checkbox")[2]);
    fireEvent.click(button("使用所选"));
    expect(button("确认使用")).toBeTruthy();
    if (change === "成员交换") combo.ids.reverse();
    if (change === "取消勾选的依赖变化") next.prompts[1].body += "\n新增要求";
    await act(async () => release(next));
    if (change === "原样刷新") {
      fireEvent.click(button("确认使用"));
      expect(screen.getByLabelText("检查范围")).toHaveProperty(
        "value",
        "确认时的填写",
      );
      expect(screen.getByText("已选 1")).toBeTruthy();
      expect(
        document.querySelector(".preview-text")?.textContent,
      ).not.toContain(next.prompts[1].body);
    } else {
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "确认使用" })).toBeNull(),
      );
      expect(button("查看新版")).toBeTruthy();
      expect(screen.getByLabelText("检查范围")).toHaveProperty(
        "value",
        "确认时的填写",
      );
      expect(screen.getAllByRole("checkbox")[2]).toHaveProperty(
        "checked",
        false,
      );
      expect(button("使用所选")).toHaveProperty("disabled", true);
    }
    expect(db.revision).toBe(0);
    expect(writeText).not.toHaveBeenCalled();
  },
  15000,
);

it("同名模板从本地列表和统一搜索进入时，按钮按操作与对象区分，筛选后不串项", async () => {
  const prompts = defaults.prompts.map((p, i) =>
    i < 2
      ? {
          ...p,
          name: "同名复核",
          star: false,
          body: i === 0 ? "第一套范围" : "另一套范围",
        }
      : p,
  );
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify({ ...defaults, prompts }),
    }),
  );
  start();
  fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
  fireEvent.change(screen.getByPlaceholderText("搜索提示词名称、分类或正文"), {
    target: { value: "同名复核" },
  });
  for (const i of [1, 2]) {
    const name = "同名复核 · 第 " + i + " 项";
    expect(button("排序 " + name)).toBeTruthy();
    expect(button("编辑提示词 · " + name)).toBeTruthy();
    expect(button("复制原文 · " + name + "，保留变量占位符")).toBeTruthy();
    expect(button(name + "的更多操作")).toBeTruthy();
  }
  doubleShiftSearch(window);
  const input = screen.getByPlaceholderText(
    "搜索提示词、组合或快捷追问，支持多个关键词",
  );
  fireEvent.change(input, { target: { value: "同名复核" } });
  expect(button("追加 · 同名复核 · 第 2 项")).toBeTruthy();
  fireEvent.change(input, { target: { value: "另一套范围" } });
  fireEvent.click(button("复制「同名复核」"));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("另一套范围"));
  expect((await loadLibrary()).data.history[0].sourceId).toBe(prompts[1].id);
}, 15000);

it("片段最近明确历史和排序范围，主项和片段候选都能核对相隔较远的两处正文", async () => {
  const library = structuredClone(defaults);
  library.prompts[1].body = "确认交割" + "中间步骤".repeat(100) + "归集结算";
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(library) }),
  );
  start();
  const find = await screen.findByPlaceholderText("搜索片段名称、分类或正文");
  expect(button("最近").getAttribute("aria-description")).toMatch(
    /复制历史.*收藏/,
  );
  fireEvent.change(find, { target: { value: "结算 交割" } });
  expect(document.querySelector(".fragment-row")?.textContent).toMatch(
    /交割.*结算/,
  );
  fireEvent.click(button("通用需求开发"));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), {
    target: { value: "交割 结算" },
  });
  expect(dialog.querySelector(".pick-list")?.textContent).toMatch(/交割.*结算/);
  expect(writeText).not.toHaveBeenCalled();
});

it("工作台聚焦按钮时只识别本层复制键，重复、组词和未声明的组合不触发隐式点击", async () => {
  start();
  const note = await screen.findByLabelText("任务说明");
  fireEvent.change(note, { target: { value: "键盘复制校验" } });
  const save = button("保存为常用组合");
  act(() => save.focus());
  for (const extra of [
    { shiftKey: true },
    { altKey: true },
    { ctrlKey: true, shiftKey: true },
    { ctrlKey: true, altKey: true },
    { metaKey: true, ctrlKey: true },
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
  ]) {
    // jsdom 不执行隐式点击，所以同时检查 preventDefault，并在真实视口用 Shift+Enter 复验。
    expect(fireEvent.keyDown(save, { key: "Enter", ...extra })).toBe(false);
  }
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fireEvent.keyDown(note, { key: "Enter", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(note, { key: "Enter", repeat: true })).toBe(true);
  expect(fireEvent.keyDown(save, { key: "Enter" })).toBe(true);
  expect(fireEvent.keyDown(save, { key: "Enter", ctrlKey: true })).toBe(false);
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("键盘复制校验"),
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("组合追加或整组替换在确认前若收到新的填写，旧选择不能自动继续", async () => {
  start();
  const note = await screen.findByLabelText("任务说明");
  fireEvent.change(note, { target: { value: "第一次填写" } });
  await chooseAction("提交前检查的更多操作", "追加到当前组合 · 1 项");
  // 模拟打开确认前就已经在途的更新，不能在旧提示下悄悄改变选择或覆盖新值。
  fireEvent.change(note, { target: { value: "后到的说明" } });
  fireEvent.click(button("只追加兼容约束"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("已选 0")).toBeTruthy();
  expect(note).toHaveProperty("value", "后到的说明");
  fireEvent.click(button("范围控制与代码复用 规范"));
  fireEvent.click(button("提交前检查"));
  fireEvent.change(note, { target: { value: "再次修改后的说明" } });
  fireEvent.click(button("使用此组合"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("任务说明")).toHaveProperty(
    "value",
    "再次修改后的说明",
  );
  expect(screen.getByText("已选 1")).toBeTruthy();
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    "再次修改后的说明",
  );
});

it("空白草稿从搜索或侧栏追加整组时提前说明首项将成为主项", async () => {
  start();
  fireEvent.click(await screen.findByRole("button", { name: "新建草稿" }));
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "暂存本地备注" },
  });
  fireEvent.keyDown(button("提交前检查的更多操作"), { key: "Enter" });
  const menuItem = await screen.findByRole("menuitem", {
    name: /首项.*主提示词/,
  });
  expect(menuItem.textContent).toContain("2 项");
  fireEvent.keyDown(menuItem, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  doubleShiftSearch(window);
  const input = screen.getByRole("textbox", {
    name: "搜索提示词、组合或快捷追问，支持多个关键词",
  });
  fireEvent.change(input, { target: { value: "提交前检查" } });
  const row = within(screen.getByRole("group", { name: "提交前检查" }));
  const append = row.getByRole("button", { name: /追加 2 项/ });
  expect(append.getAttribute("aria-description")).toMatch(/首项.*主提示词/);
  expect(screen.getByRole("status").textContent).toMatch(/首项.*主提示词/);
  fireEvent.keyDown(append, { key: "Enter", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("已选 1")).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "本次引用说明" })).toHaveProperty(
    "checked",
    false,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "本次引用说明" }));
  expect(screen.getByLabelText("任务说明")).toHaveProperty(
    "value",
    "暂存本地备注",
  );
});

it("组合副本在名称上限按完整字符截短，不产生无法写入本地库的半个字符", async () => {
  const name = "同".repeat(75) + "🧪" + "复核";
  const stored = structuredClone(defaults);
  stored.combos[0].name = name;
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(stored) }),
  );
  start();
  await screen.findByLabelText("任务说明");
  await chooseAction(name + "的更多操作", "创建组合副本");
  const copy = screen.getByLabelText<HTMLInputElement>("组合名称");
  expect(copy.value).toBe("同".repeat(75) + "（副本）");
  fireEvent.click(button("保存"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    (await loadLibrary()).data.combos.some((c) => c.name === copy.value),
  ).toBe(true);
});

it("工作台候选只会将同源快照原位换版时，鼠标和回车都在确认前说明不会新增片段", async () => {
  const temp = snapshot(parseCatalog(onlineExample).prompts[1], "official");
  const local = { ...temp, id: "local-revise", body: "本地修改稿", star: true };
  const initial = structuredClone(defaults);
  initial.prompts.push(local);
  initial.workspaceDrafts = [
    {
      id: crypto.randomUUID(),
      name: "换版前",
      updatedAt: 42,
      imported: {},
      snapshots: [temp],
      ids: [temp.id],
      mode: "all",
      include: false,
      notesOn: true,
      lastFlow: "通用",
      values: {},
    },
  ];
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(initial) }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button(/草稿 · 当前草稿/));
  fireEvent.click(button(/^换版前/));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const input = await screen.findByRole("textbox", {
    name: "搜索片段名称、分类或正文",
  });
  act(() => input.focus());
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: local.name } });
  const row = within(screen.getByRole("group", { name: "待选片段" })).getByRole(
    "button",
    { name: local.name + " " + local.category },
  );
  expect(row.getAttribute("aria-description")).toMatch(/改用本地版本/);
  expect(
    document.querySelector(".fragment-toolbar [role=status]")?.textContent,
  ).toContain("回车改用本地版本");
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(button("取消"));
  expect(document.querySelector(".preview-text")?.textContent).not.toContain(
    local.body,
  );
  fireEvent.click(row);
  fireEvent.click(button("使用本地版本"));
  expect(screen.getByText("已选 0")).toBeTruthy();
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    local.body,
  );
});

// 失败重试要与成功写剪贴板分开。每个入口都用真实页面触发，仅存储与剪贴板采用隔离替身。
it.each(["本地库", "在线试填", "完整预览", "历史详情"] as const)(
  "%s 的历史保存失败在操作层可见，再失败保留入口，成功只补历史",
  async (layer) => {
    const history = [
      { name: "曾复制", id: crypto.randomUUID(), time: 1, text: "历史原文" },
    ];
    const db = mockOnlineWorkspace(onlineExample, {
      ...defaults,
      remember: true,
      history,
    });
    db.failSave = true;
    if (layer === "在线试填") {
      const name = onlineExample.combinations[0].name;
      await openOnlineRow(name);
      fireEvent.click(
        within(
          screen.getByRole("tabpanel", { name: "在线提示词库" }),
        ).getByText(name),
      );
      fireEvent.change(screen.getByLabelText("检查范围"), {
        target: { value: "保持试填" },
      });
      fireEvent.click(button("复制结果"));
    } else {
      start();
      await screen.findByLabelText("任务说明");
      if (layer === "本地库") {
        fireEvent.click(button("提示词库"));
        fireEvent.click(button(/^复制原文 · 通用需求开发/));
      } else if (layer === "历史详情") {
        fireEvent.click(button("复制历史"));
        fireEvent.click(button(/^查看历史原文 · 曾复制/));
        fireEvent.click(button("复制"));
      } else {
        fireEvent.click(button("展开预览"));
        fireEvent.click(
          within(screen.getByRole("dialog")).getByRole("button", {
            name: "复制提示词",
          }),
        );
      }
    }
    const view =
      layer === "本地库"
        ? screen.getByRole("main")
        : screen.getByRole("dialog");
    const status = within(view);
    const retry = await status.findByRole("button", { name: "补记历史" });
    expect(status.getByText(/已复制，未记入历史/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "补记历史" })).toHaveLength(1);
    expect(writeText).toHaveBeenCalledTimes(1);
    const count = () =>
      ipc.mock.calls.filter(([cmd]) => cmd === "save_library").length;
    expect(count()).toBe(1);
    // 补记时可能遇到新的本机写入问题，更新当前原因，不能在按钮上方再盖一层错误。
    expect(toast.getToasts()).not.toContainEqual(
      expect.objectContaining({
        title: expect.stringContaining("历史保存失败"),
      }),
    );
    db.failSave = "存储空间仍不足";
    fireEvent.click(retry);
    await waitFor(() => expect(count()).toBe(2));
    await waitFor(() => expect(retry).toHaveProperty("disabled", false));
    expect(db.revision).toBe(0);
    expect(status.getByText(/未记入历史。存储空间仍不足/)).toBeTruthy();
    expect(toast.getToasts()).not.toContainEqual(
      expect.objectContaining({
        title: expect.stringContaining("存储空间仍不足"),
      }),
    );
    db.failSave = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(status.queryByRole("button", { name: "补记历史" })).toBeNull(),
    );
    expect(count()).toBe(3);
    expect(db.revision).toBe(1);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect((await loadLibrary()).data.history[0].text).toBe(
      writeText.mock.calls[0][0],
    );
    if (layer === "在线试填")
      expect(screen.getByLabelText("检查范围")).toHaveProperty(
        "value",
        "保持试填",
      );
  },
  15000,
);

it.each(["修改", "退出"])(
  "在线试填历史保存失败，%s时撤下过期的补记入口且不重放剪贴板",
  async (action) => {
    const combo = onlineExample.combinations[0];
    const db = mockOnlineWorkspace();
    db.failSave = true;
    await openOnlineRow(combo.name);
    fireEvent.click(
      within(screen.getByRole("tabpanel", { name: "在线提示词库" })).getByText(
        combo.name,
      ),
    );
    const field = screen.getByLabelText("检查范围");
    fireEvent.change(field, { target: { value: "应该只复制一次" } });
    fireEvent.click(button("复制结果"));
    await screen.findByRole("button", { name: "补记历史" });
    // 先让外层保存、错误提示及视图通知结束，再单独触发详情自己的输入事件。
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    if (action === "修改")
      fireEvent.change(field, { target: { value: "继续本次试填" } });
    else
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "关闭",
        }),
      );
    expect(screen.queryByRole("button", { name: "补记历史" })).toBeNull();
    if (action === "修改")
      expect(field).toHaveProperty("value", "继续本次试填");
    else expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/已复制，未记入历史/)).toBeTruthy();
    expect(
      ipc.mock.calls.filter(([cmd]) => cmd === "save_library"),
    ).toHaveLength(1);
    expect(writeText).toHaveBeenCalledTimes(1);
  },
);

it("禅道快捷面板只响应独立 Esc，先清搜索再收起并回到触发点", async () => {
  await openTicketWorkspace();
  fireEvent.click(button("快捷组合"));
  const opener = button(/任务待处理 2/);
  act(() => opener.focus());
  fireEvent.click(opener);
  const field = await screen.findByPlaceholderText("搜索编号或标题");
  await waitFor(() => expect(document.activeElement).toBe(field));
  for (const patch of [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { ctrlKey: true },
    { shiftKey: true },
    { altKey: true },
    { metaKey: true },
  ]) {
    fireEvent.keyDown(field, { key: "Escape", ...patch });
    expect(screen.getByRole("dialog", { name: "禅道快捷选择" })).toBeTruthy();
  }
  fireEvent.change(field, { target: { value: "#1" } });
  fireEvent.keyDown(field, { key: "Escape", ctrlKey: true });
  expect(field).toHaveProperty("value", "#1");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field).toHaveProperty("value", "");
  expect(screen.getByRole("dialog", { name: "禅道快捷选择" })).toBeTruthy();
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // 标题分段展开后让位给关闭按钮，收起时恢复同一业务入口，旧 DOM 节点已经被卸载。
  expect(opener.isConnected).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(button(/任务待处理 2/)),
  );
  expect(button(/管理已选 1 条/)).toBeTruthy();
});

it("工单编号可辨认，精确项不改变倒序和前缀匹配，不取未加载页，不影响另一类同号工单", async () => {
  const initial = {
    ...defaults,
    remember: false,
    integration: { ...config, enabled: true, remember: true },
  };
  mockOnlineWorkspace(onlineExample, initial);
  const previous = ipc.getMockImplementation()!;
  const row = (id: number, kind = "task") => ({
    id,
    title: id === 9 ? "标题内12" : "示例工单",
    status: "doing",
    priority: "1",
    project: "示例",
    execution: "",
    product: "",
    deadline: "",
    link: config.server + "/" + kind + "-view-" + id + ".html",
  });
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "zen_login")
      return {
        generation: 1,
        name: "示例",
        account: "demo",
        server: config.server,
      };
    if (cmd === "zen_list")
      return {
        tasks: [12, 120, 123, 312, 9].map((id) => row(id)),
        bugs: [row(12, "bug")],
        task_total: 25,
        bug_total: 1,
      };
    return previous(cmd, args);
  });
  start();
  await screen.findByLabelText("任务说明");
  fireEvent.click(button("我的禅道"));
  await screen.findByLabelText("选择 #12 · 任务");
  const field = screen.getByPlaceholderText("搜索编号或标题");
  const check = async (value: string, expected: number[], target?: number) => {
    fireEvent.change(field, { target: { value } });
    await waitFor(() =>
      expect(
        Array.from(document.querySelectorAll<HTMLElement>(".ticket"), (r) =>
          Number(r.dataset.issue),
        ),
      ).toEqual(expected),
    );
    const marks = document.querySelectorAll(".ticket mark");
    expect(Array.from(marks, (m) => m.textContent)).toEqual(
      target ? ["#" + target] : [],
    );
    if (target)
      expect(
        screen
          .getByRole("row", {
            name: new RegExp("#" + target + " · 编号完全匹配"),
          })
          .contains(marks[0]),
      ).toBe(true);
  };
  await check("  12 ", [312, 123, 120, 12, 9], 12);
  expect(screen.queryByText(/已选 1 · 排序/)).toBeNull();
  fireEvent.click(screen.getByLabelText("选择 #9 · 任务"));
  await check("#12", [123, 120, 12], 12);
  const all = screen.getByLabelText("全选当前显示 (3)");
  fireEvent.click(all);
  expect(button(/已选 4 · 排序/)).toBeTruthy();
  for (const id of [12, 120, 123])
    expect(screen.getByLabelText("选择 #" + id + " · 任务")).toHaveProperty(
      "checked",
      true,
    );
  await check("#120", [120], 120);
  await check("标题内12", [9]);
  expect(screen.getByLabelText("选择 #9 · 任务")).toHaveProperty(
    "checked",
    true,
  );
  await check("#999", []);
  fireEvent.click(button("Bug · 1"));
  await check("#12", [12], 12);
  expect(screen.getByLabelText("选择 #12 · Bug")).toHaveProperty(
    "checked",
    false,
  );
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "zen_list")).toHaveLength(1);
}, 15000);

it("工作台内连续选片段由候选和已选区即时反馈，成功气泡不穿过下一项", async () => {
  start();
  const input = await screen.findByPlaceholderText("搜索片段名称、分类或正文");
  act(() => input.focus());
  const success = vi.spyOn(toast, "success");
  try {
    const previous = document
      .querySelector(".fragment-row.active")
      ?.getAttribute("data-row-id");
    fireEvent.keyDown(input, { key: "Enter" });
    const next = document.querySelector<HTMLButtonElement>(
      ".fragment-row.active .option",
    )!;
    expect(next.closest(".fragment-row")?.getAttribute("data-row-id")).not.toBe(
      previous,
    );
    fireEvent.click(next, { detail: 1 });
    expect(screen.getByText("已选 2")).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(
      document.querySelector(".fragment-toolbar [role=status]")?.textContent,
    ).toContain("回车添加片段");
    expect(success).not.toHaveBeenCalled();
  } finally {
    success.mockRestore();
  }
});

it("备份改名暂离数据页仍保留，继续编辑回原字段，明确取消和放弃都不写入磁盘", async () => {
  mockOnlineWorkspace();
  const execute = ipc.getMockImplementation()!;
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "backup_list")
      return [
        {
          id: "before",
          name: "核对副本",
          kind: "auto",
          protected: false,
          valid: true,
          bytes: 256,
          createdAt: 1750000000000,
        },
      ];
    return execute(cmd, args);
  });
  start();
  await screen.findByLabelText("任务说明");
  fireEvent.click(button("设置"));
  fireEvent.click(button("数据"));
  const edit = async () => {
    const name = await screen.findByRole("button", {
      name: "修改名称 · 核对副本",
    });
    act(() => name.focus());
    fireEvent.click(name);
    const field = screen.getByLabelText("备份名称");
    fireEvent.change(field, { target: { value: "只在本次设置中保留" } });
    expect(pendingEditors()).toContain("备份名称");
  };
  await edit();
  fireEvent.click(button("通用"));
  expect(pendingEditors()).toContain("备份名称");
  fireEvent.click(button("数据"));
  const back = await screen.findByDisplayValue("只在本次设置中保留");
  fireEvent.click(button("返回"));
  expect(screen.getByRole("dialog").textContent).toContain("备份名称");
  fireEvent.click(button("继续编辑"));
  await waitFor(() => expect(document.activeElement).toBe(back));
  fireEvent.keyDown(back, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pendingEditors()).not.toContain("备份名称");
  await edit();
  fireEvent.click(button("返回"));
  fireEvent.click(button("放弃并返回"));
  await screen.findByLabelText("任务说明");
  expect(pendingEditors()).not.toContain("备份名称");
  expect(ipc.mock.calls.some(([cmd]) => cmd === "backup_rename")).toBe(false);
});

it.each(["使用场景", "单项说明"])(
  "单条%s编辑中标题变化要在原位置核实，继续时保留本条说明",
  async (action) => {
    const response = await openTicketWorkspace();
    const refresh = button("刷新");
    const row = screen.getByRole("row", { name: /任务 #1 / });
    if (action === "使用场景")
      fireEvent.click(
        within(row).getByRole("button", { name: /选择使用场景/ }),
      );
    else {
      fireEvent.keyDown(row, { key: "F10", shiftKey: true });
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "填写单项说明" }),
      );
    }
    const field = await screen.findByLabelText("本条补充说明");
    fireEvent.change(field, { target: { value: "独立校对说明" } });
    response.firstTitle = "已修订的标题";
    response.busy = true;
    fireEvent.click(refresh);
    await act(async () => response.run!());
    const dialog = screen.getByRole("dialog");
    const next = button(action === "使用场景" ? "复制本条" : "保存到已选");
    expect(next.matches(":disabled")).toBe(true);
    expect(dialog.textContent).toContain("已修订的标题");
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "确认最新信息" }),
    );
    expect(field).toHaveProperty("value", "独立校对说明");
    expect(dialog.textContent).not.toContain("样例条目 1");
    expect(next.matches(":disabled")).toBe(false);
    fireEvent.click(next);
    if (action === "使用场景") {
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain("独立校对说明");
    } else {
      expect(screen.getByLabelText("任务 #1 单项说明")).toHaveProperty(
        "value",
        "独立校对说明",
      );
      expect(button("仅关联工单").matches(":disabled")).toBe(false);
    }
  },
  15000,
);

it("批量预览遇到标题修订，可在当前预览逐项核实后复制，无须放弃手填字段", async () => {
  const data = structuredClone(defaults);
  data.prompts.find((p) => p.id === "develop")!.body += "\n对象 {{场景特有}}";
  const response = await openTicketWorkspace(data);
  const refresh = button("刷新");
  fireEvent.click(button("独立预览"));
  const field = await screen.findByLabelText("场景特有");
  fireEvent.change(field, { target: { value: "核实中请保留" } });
  response.firstTitle = "待核实的新标题";
  response.busy = true;
  fireEvent.click(refresh);
  await act(async () => response.run!());
  const submit = button(/复制预览 · 1 条/);
  expect(submit.matches(":disabled")).toBe(true);
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain(response.firstTitle);
  fireEvent.click(within(dialog).getByRole("button", { name: "确认最新信息" }));
  expect(field).toHaveProperty("value", "核实中请保留");
  expect(document.activeElement).toBe(field);
  fireEvent.click(submit);
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain("核实中请保留");
  fireEvent.click(button("返回选择"));
  expect(screen.queryByRole("dialog")).toBeNull();
}, 15000);

it("追问引用多条时旧列表网络失败可原地刷新，移除一条只清该来源，其他手写行保持原样", async () => {
  const data = structuredClone(defaults);
  data.prompts.push({
    id: "follow-many",
    name: "多条追问",
    body: "链接 {{禅道链接}}",
    star: false,
    category: "复核",
  });
  data.shortcutIds = ["follow-many"];
  const response = await openTicketWorkspace(data);
  fireEvent.click(screen.getByLabelText("选择 #2 · 任务"));
  fireEvent.click(button("仅关联工单"));
  const refresh = button("刷新任务和 Bug");
  fireEvent.click(button("多条追问"));
  fireEvent.click(button("引用当前工单"));
  const links = screen.getByLabelText("任务链接") as HTMLTextAreaElement;
  const [first, second] = links.value.split("\n");
  expect(first).toContain("task-view-1.html");
  expect(second).toContain("task-view-2.html");
  const manual = "  [手动保留](https://manual.invalid/task-view-99.html)  ";
  fireEvent.change(links, {
    target: { value: [first, manual, second].join("\n") },
  });
  response.fail = true;
  response.busy = true;
  fireEvent.click(refresh);
  await act(async () => response.run!());
  expect(button(/复制追问/).matches(":disabled")).toBe(true);
  response.fail = false;
  response.two = false;
  fireEvent.click(button("刷新核实"));
  await act(async () => response.run!());
  expect(screen.getByRole("dialog").textContent).toContain(
    "任务 #1 已不在待办，保留原链接",
  );
  fireEvent.click(button("移除这些引用，保留手填链接"));
  expect(screen.getByLabelText("任务链接")).toHaveProperty(
    "value",
    manual + "\n" + second,
  );
  expect(document.activeElement).toBe(screen.getByLabelText("任务链接"));
  fireEvent.click(button(/复制追问/));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  const text = writeText.mock.calls[0][0];
  expect(text).not.toContain(first);
  expect(text).toContain(second);
  expect(text).toContain("https://manual.invalid/task-view-99.html");
}, 15000);

it("快捷追问未引用时同内容刷新保留入口和说明，不允许提前带入", async () => {
  const data = structuredClone(defaults);
  data.prompts.push({
    id: "before-quote",
    name: "核实前填写",
    body: "链接 {{禅道链接}}",
    star: false,
    category: "复核",
  });
  data.shortcutIds = ["before-quote"];
  const response = await openTicketWorkspace(data);
  fireEvent.click(button("仅关联工单"));
  const refresh = button("刷新任务和 Bug");
  fireEvent.click(button("核实前填写"));
  const quote = button("引用当前工单");
  const detail = screen.getByText(/可引用 · 任务/);
  response.busy = true;
  fireEvent.click(refresh);
  expect(quote.isConnected && detail.isConnected).toBe(true);
  expect(quote.matches(":disabled")).toBe(true);
  fireEvent.click(quote);
  expect(screen.getByLabelText("任务链接")).toHaveProperty("value", "");
  await act(async () => response.run!());
  expect(quote.matches(":disabled")).toBe(false);
  fireEvent.click(quote);
  expect(screen.getByLabelText("任务链接")).toHaveProperty(
    "value",
    expect.stringContaining("task-view-1.html"),
  );
}, 15000);

// 归属重核和场景选择是两个动作。核实远端信息不应暗中切换模板或清掉正在填写的变量。
it.each(["单条", "批量"])(
  "%s场景遇到项目归属变化，保留打开时的场景和填写并核实新的合并范围",
  async (mode) => {
    const data = structuredClone(defaults);
    data.prompts.push({
      id: "separate",
      name: "项目独立场景",
      body: "场景正文 {{核实对象}}",
      star: false,
      category: "复核",
    });
    data.combos.push({
      id: "local-project",
      name: "项目专用",
      ids: ["separate"],
    });
    data.integration.rules = [
      {
        enabled: true,
        match: "示例",
        name: "示例场景",
        exact: true,
        task: "local-project",
        bug: "",
        materials: [],
      },
    ];
    const response = await openTicketWorkspace(data);
    const refresh = button("刷新");
    if (mode === "批量") {
      fireEvent.click(screen.getByLabelText("选择 #2 · 任务"));
      fireEvent.click(button("独立预览"));
    } else {
      const row = screen.getByRole("row", { name: /任务 #1 / });
      fireEvent.click(
        within(row).getByRole("button", { name: /选择使用场景/ }),
      );
    }
    const field = await screen.findByLabelText("核实对象");
    fireEvent.change(field, { target: { value: "应留在当前场景" } });
    response.firstProject = "新的归属";
    response.busy = true;
    fireEvent.click(refresh);
    await act(async () => response.run!());
    const dialog = screen.getByRole("dialog");
    const submit = button(mode === "批量" ? /复制预览 · 2 条/ : "复制本条");
    expect(submit.matches(":disabled")).toBe(true);
    expect(dialog.textContent).toContain("新的归属");
    const review = within(dialog).getByRole("button", { name: "确认最新信息" });
    fireEvent.click(refresh);
    expect(review.isConnected && review.matches(":disabled")).toBe(true);
    expect(field.isConnected).toBe(true);
    await act(async () => response.run!());
    expect(review.isConnected && !review.matches(":disabled")).toBe(true);
    fireEvent.click(review);
    expect(within(dialog).getByLabelText("核实对象")).toHaveProperty(
      "value",
      "应留在当前场景",
    );
    if (mode === "批量") {
      expect(submit.matches(":disabled")).toBe(true);
      // 核实合并范围前，单段和整组都不可绕过确认，每个按钮都有独立的禁用说明。
      const blocks = within(dialog).getAllByRole("button", {
        name: /^复制本段/,
      });
      expect(blocks.every((block) => block.matches(":disabled"))).toBe(true);
      expect(
        within(dialog).getAllByRole("note", {
          name: /暂不可用，.*核实合并范围/,
        }),
      ).toHaveLength(blocks.length + 1);
      const approval = within(dialog).getByRole("checkbox", {
        name: /跨项目或多项匹配/,
      });
      act(() => approval.focus());
      fireEvent.click(approval);
      expect(approval.isConnected).toBe(true);
      expect(approval.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement).toBe(approval);
    }
    expect(submit.matches(":disabled")).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("场景正文 应留在当前场景");
  },
  15000,
);

it.each(["工作台", "已选面板"])(
  "%s缺页工单从原行继续加载，核实前不能复制旧链接，保留说明且只发一轮",
  async (origin) => {
    const reply = await openTicketWorkspace();
    const attached = origin === "工作台";
    if (attached) {
      fireEvent.click(button("仅关联工单"));
      fireEvent.click(button("关联工单 · 1"));
    } else fireEvent.click(button(/已选 1 · 排序/));
    const note = screen.getByLabelText("任务 #1 单项说明");
    fireEvent.change(note, { target: { value: "当前用户说明" } });
    const row = note.closest<HTMLElement>(".ticket-edit")!;
    const previous = ipc.getMockImplementation()!;
    const pages: number[] = [];
    ipc.mockImplementation(async (cmd, args) => {
      const res = await previous(cmd, args);
      if (cmd !== "zen_list") return res;
      const value = (args as { page: number }).page;
      pages.push(value);
      const list = res as { tasks: { id: number }[]; bugs: unknown[] };
      return {
        ...list,
        tasks: list.tasks.filter((t) => t.id === (value === 1 ? 2 : 1)),
        bugs: value === 1 ? list.bugs : [],
      };
    });
    fireEvent.click(button(attached ? "刷新任务和 Bug" : "刷新"));
    const more = await within(row).findByRole("button", {
      name: /继续加载核实/,
    });
    const link = () =>
      within(row).getByRole("button", { name: /复制工单链接/ });
    expect(link().matches(":disabled")).toBe(true);
    fireEvent.click(link());
    expect(writeText).not.toHaveBeenCalled();
    reply.busy = true;
    fireEvent.click(more);
    fireEvent.click(more);
    expect(more.matches(":disabled")).toBe(true);
    fireEvent.change(note, { target: { value: "加载中保留新说明" } });
    await act(async () => reply.run!());
    expect(pages).toEqual([1, 2]);
    expect(note).toHaveProperty("value", "加载中保留新说明");
    expect(more.isConnected).toBe(false);
    expect(link().matches(":disabled")).toBe(false);
  },
  15000,
);

// 使用实际工作台和模拟登录。单纯更新时间不改变任务，撤权或手动切换引用后旧撤销失效。
it.each(["同内容刷新", "撤权", "撤权后恢复"])(
  "重复使用主提示词后%s，撤销须核实完整编辑上下文",
  async (kind) => {
    const reply = await openTicketWorkspace();
    fireEvent.click(button("仅关联工单"));
    fireEvent.click(button("范围控制与代码复用 规范"));
    fireEvent.click(button("提示词库"));
    fireEvent.click(button(/仅用这条，替换当前组.*通用需求开发/));
    const notice = (await screen.findByText("已移除 1 个附加片段")).closest(
      "li",
    )!;
    expect(screen.getByText("已选 0")).toBeTruthy();
    reply.denied = kind !== "同内容刷新";
    reply.busy = true;
    const reload = async () => {
      fireEvent.click(button("刷新任务和 Bug"));
      await act(async () => reply.run!());
    };
    await reload();
    if (reply.denied) expectNoTicketContent();
    if (kind === "撤权后恢复") {
      reply.denied = false;
      await reload();
      expect(button("关联工单 · 1")).toBeTruthy();
    }
    fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
    expect(
      screen.getByText(kind === "同内容刷新" ? "已选 1" : "已选 0"),
    ).toBeTruthy();
    if (reply.denied) expectNoTicketContent();
  },
  15000,
);
it("清空后切换引用再切回，旧撤销不能跨过本轮编辑恢复旧手填", async () => {
  await openTicketWorkspace();
  fireEvent.click(button("仅关联工单"));
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "过时的说明" },
  });
  fireEvent.click(button("清空输入"));
  fireEvent.click(button("清空"));
  const notice = (await screen.findByText("已清空输入")).closest("li")!;
  const include = screen.getByRole("checkbox", { name: "本次引用" });
  fireEvent.click(include);
  fireEvent.click(include);
  fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  expect(screen.getByLabelText("任务说明")).toHaveProperty("value", "");
  expect(include).toHaveProperty("checked", true);
  expect(button("关联工单 · 1")).toBeTruthy();
}, 15000);

it("主动从当前组移除临时片段后再撤销删除，只恢复库记录", async () => {
  start();
  await screen.findByLabelText("任务说明");
  const name = "范围控制与代码复用";
  fireEvent.click(button(name + " 规范"));
  fireEvent.click(button("提示词库"));
  await chooseAction(name + "的更多操作", "删除提示词");
  fireEvent.click(button("删除"));
  const notice = (
    await screen.findByText("已删除提示词「" + name + "」")
  ).closest("li")!;
  fireEvent.click(button("快捷组合"));
  expect(screen.getByText("已选 1")).toBeTruthy();
  fireEvent.click(button("清空附加片段"));
  fireEvent.click(button("按说明文档开发 文档"));
  const previous = document.querySelector(".preview-text")?.textContent;
  fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  await screen.findByText("已恢复库中提示词，当前组合保持不变");
  expect(screen.getByText("已选 1")).toBeTruthy();
  expect(screen.getByLabelText("说明文档路径")).toBeTruthy();
  expect(button(name + " 规范")).toBeTruthy();
  expect(document.querySelector(".preview-text")?.textContent).toBe(previous);
}, 15000);

/** 只有工单映射决定的一键填入需要重验，网络等待不撤回本次手填值或暂停本机编辑。 */
it.each(["同内容", "变更项目", "失败", "失权"])(
  "项目资料遇到%s重验，不得在核实前沿用旧归属填入",
  async (scenario) => {
    const data = structuredClone(defaults);
    const main = data.prompts.find((p) => p.id === "develop")!;
    main.body += "\n{{资料}}";
    data.integration.rules = ["示例", "新归属"].map((match) => ({
      enabled: true,
      match,
      name: match,
      exact: true,
      task: "",
      bug: "",
      materials: [
        {
          id: crypto.randomUUID(),
          name: match + "资料",
          variable: "资料",
          value: "D:/合成/" + match + ".md",
        },
      ],
    }));
    const response = await openTicketWorkspace(data);
    fireEvent.click(button(/^套用场景(并预览)?$/));
    const field = screen.getByLabelText("资料");
    fireEvent.change(field, { target: { value: "  " } });
    const initial = button("填入「示例资料」");
    const refresh = button("刷新任务和 Bug");
    response.busy = true;
    response.fail = scenario === "失败";
    response.denied = scenario === "失权";
    if (scenario === "变更项目") response.firstProject = "新归属";
    initial.focus();
    fireEvent.click(refresh);
    expect(button("填入「示例资料」")).toBe(initial);
    expect(document.activeElement).toBe(initial);
    expect(initial.getAttribute("aria-busy")).toBe("true");
    expect(initial.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(initial);
    expect(field).toHaveProperty("value", "  ");
    await act(async () => response.run!());
    if (scenario === "失权") {
      expect(screen.queryByRole("button", { name: /^填入「/ })).toBeNull();
      expect(field).toHaveProperty("value", "  ");
      return;
    }
    const target = scenario === "变更项目" ? "新归属" : "示例";
    const suggested = () => button("填入「" + target + "资料」");
    if (scenario === "变更项目" || scenario === "失败") {
      expect(suggested().getAttribute("aria-disabled")).toBe("true");
      expect(suggested().getAttribute("aria-description")).toContain("核实");
      fireEvent.click(suggested());
      expect(field).toHaveProperty("value", "  ");
      if (scenario === "变更项目") {
        fireEvent.click(button("关联工单 · 1"));
        fireEvent.click(button("确认最新信息"));
      } else {
        fireEvent.change(field, { target: { value: "我的手填资料" } });
        response.fail = false;
        response.busy = false;
        fireEvent.click(refresh);
        await waitFor(() =>
          expect(refresh.getAttribute("aria-busy")).not.toBe("true"),
        );
        expect(field).toHaveProperty("value", "我的手填资料");
        expect(screen.queryByRole("button", { name: /^填入「/ })).toBeNull();
        return;
      }
    }
    expect(suggested().getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(suggested());
    expect(field).toHaveProperty("value", "D:/合成/" + target + ".md");
    expect(document.querySelector(".preview-text")?.textContent).toContain(
      "D:/合成/" + target + ".md",
    );
  },
  15000,
);

/** 复制时只在能修正的字段和原状态区报告。浮动层会盖住右侧的主动填入或本地选择按钮。 */
it("套用场景和复制缺项就地说明，不用同文浮层挡住资料入口", async () => {
  const data = structuredClone(defaults);
  data.prompts.find((p) => p.id === "develop")!.body +=
    "\n{{资料}}\n{{核对人}}";
  await openTicketWorkspace(data);
  fireEvent.click(button(/^套用场景(并预览)?$/));
  const first = screen.getByLabelText("资料");
  const next = screen.getByLabelText("核对人");
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(first.getAttribute("aria-invalid")).toBe("false");
  expect(
    document.querySelector(".preview-head [role=status]")?.textContent,
  ).toBe("缺少资料");
  expect(toast.getToasts()).not.toContainEqual(
    expect.objectContaining({
      title: expect.stringMatching(/(请填写|缺少)资料/),
    }),
  );
  fireEvent.click(button(/复制提示词 Ctrl/));
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-invalid")).toBe("true");
  expect(first.closest(".group-field")?.textContent).toContain("请填写资料");
  expect(toast.getToasts()).not.toContainEqual(
    expect.objectContaining({ title: "缺少资料" }),
  );
  fireEvent.change(first, { target: { value: "用户填写" } });
  expect(first.getAttribute("aria-invalid")).toBe("false");
  expect(next.getAttribute("aria-invalid")).toBe("false");
  fireEvent.keyDown(first, { key: "Enter", ctrlKey: true });
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute("aria-invalid")).toBe("true");
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.change(next, { target: { value: "张三" } });
  fireEvent.keyDown(next, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toBe(
    document.querySelector(".preview-text")?.textContent,
  );
}, 15000);

it("追问缺项落在实际字段，不让反馈气泡挡住就地引用", async () => {
  const data = structuredClone(defaults);
  data.prompts.push({
    id: "qa",
    name: "检查已填",
    category: "复核",
    body: "核对 {{本次范围}}",
    star: false,
  });
  data.shortcutIds = ["qa"];
  await openTicketWorkspace(data);
  fireEvent.click(button("快捷组合"));
  fireEvent.click(button("检查已填"));
  const field = screen.getByLabelText("本次范围");
  expect(field.getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(button(/复制追问/));
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(field);
  expect(field.closest(".group-field")?.textContent).toContain(
    "请填写本次范围",
  );
  expect(toast.getToasts()).not.toContainEqual(
    expect.objectContaining({ title: "请填写本次范围" }),
  );
  expect(writeText).not.toHaveBeenCalled();
});

/** 本地选择没有变化，只有原生属性在预览与点击复制之间改变。不能用旧的“文件”标记误导下一次操作。 */
it.each(["folder", "missing", "failure"])(
  "复制复核返回 %s 后原字段显示最新状态，修复后只写一次",
  async (result) => {
    mockOnlineWorkspace();
    const previous = ipc.getMockImplementation()!;
    const path = "D:/隔离/说明.md";
    let state = "file";
    ipc.mockImplementation(async (cmd, args) => {
      if (cmd !== "check_references") return previous(cmd, args);
      if (state === "failure") throw "存储位置暂不可用";
      return [state];
    });
    start();
    await screen.findByText("主提示词");
    fireEvent.click(button("按说明文档开发 文档"));
    const field = screen.getByLabelText("说明文档路径");
    const group = within(field.closest<HTMLElement>(".group-field")!);
    fireEvent.change(field, { target: { value: path } });
    await group.findByText("文件");
    const queries = () =>
      ipc.mock.calls.filter(([cmd]) => cmd === "check_references");
    expect(queries()).toEqual([["check_references", { paths: [path] }]]);
    state = result;
    fireEvent.click(button(/复制提示词 Ctrl/));
    if (result === "folder") {
      await waitFor(() => expect(document.activeElement).toBe(field));
      expect(group.getByText("请选择文件")).toBeTruthy();
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(toast.getToasts()).not.toContainEqual(
        expect.objectContaining({ title: "说明文档路径 · 请选择文件" }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      await screen.findByText("部分文件引用需要检查");
      fireEvent.click(button("取消"));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      if (result === "failure") {
        expect(group.getByText("存储位置暂不可用")).toBeTruthy();
        expect(
          group.getByRole("button", { name: /说明.md.*检查失败/ }),
        ).toBeTruthy();
      } else
        expect(
          group.getByRole("button", { name: /说明.md.*重新关联/ }),
        ).toBeTruthy();
    }
    expect(writeText).not.toHaveBeenCalled();
    expect(field).toHaveProperty("value", path);
    expect(group.queryByText("文件")).toBeNull();
    expect(queries()).toHaveLength(2);
    state = "file";
    fireEvent.click(group.getByRole("button", { name: "检查文件状态" }));
    await group.findByText("文件");
    expect(field.getAttribute("aria-invalid")).toBe("false");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(path);
    expect(queries()).toEqual(
      Array.from({ length: 4 }, () => ["check_references", { paths: [path] }]),
    );
  },
  15000,
);

/** 独立待办页的提交按钮会被卸载。交给可展开的关联摘要，用户能够立即继续写单项说明。 */
it.each(["仅关联工单", "套用场景"])(
  "从待办页%s后可直接展开核对，不被普通成功遮挡",
  async (action) => {
    await openTicketWorkspace();
    const send = button(
      action === "仅关联工单" ? action : /^套用场景(并预览)?$/,
    );
    send.focus();
    fireEvent.click(send);
    const target = button("关联工单 · 1");
    expect(target.getAttribute("aria-description")).toContain("本次引用 1 条");
    expect(document.activeElement).toBe(target);
    expect(toast.getToasts()).not.toContainEqual(
      expect.objectContaining({
        title: expect.stringMatching(/(已追加|已关联) 1 条工单/),
      }),
    );
    fireEvent.click(target);
    expect(screen.getByLabelText("任务 #1 单项说明")).toBeTruthy();
  },
);

/** 写入前的文件检查不可取消。若用户已主动聚焦任务说明，留在原字段解释错误，不抢走下一次输入。 */
it("复制复核期间焦点已移到任务说明，类型变化不抢焦点", async () => {
  mockOnlineWorkspace();
  const previous = ipc.getMockImplementation()!;
  let complete!: (states: string[]) => void;
  let checks = 0;
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd !== "check_references") return previous(cmd, args);
    if (++checks === 1) return ["file"];
    return new Promise<string[]>((resolve) => {
      complete = resolve;
    });
  });
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("按说明文档开发 文档"));
  const path = screen.getByLabelText("说明文档路径");
  const group = within(path.closest<HTMLElement>(".group-field")!);
  fireEvent.change(path, { target: { value: "D:/合成/原文件.md" } });
  await group.findByText("文件");
  const submit = button(/复制提示词 Ctrl/);
  submit.focus();
  fireEvent.click(submit);
  await waitFor(() => expect(checks).toBe(2));
  const notes = screen.getByLabelText("任务说明");
  notes.focus();
  await act(async () => complete(["folder"]));
  expect(group.getByText("请选择文件")).toBeTruthy();
  expect(document.activeElement).toBe(notes);
  expect(writeText).not.toHaveBeenCalled();
});

/** 可见区域合计过多时不派发超限检查，但复制只核对本次的实际一条。原字段不能给出结论时不能静默失败。 */
it("复制复核遇到可见区超限时仍说明实际文件类型问题", async () => {
  mockOnlineWorkspace();
  const previous = ipc.getMockImplementation()!;
  ipc.mockImplementation(async (cmd, args) =>
    cmd === "check_references" ? ["folder"] : previous(cmd, args),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("按说明文档开发 文档"));
  const extra = Array.from(
    { length: 256 },
    (_, index) => "D:/合成/额外" + index + ".md",
  );
  const neighbor = renderHook(() => useReferences(extra));
  const field = screen.getByLabelText("说明文档路径");
  const path = "D:/合成/原文件.md";
  fireEvent.change(field, { target: { value: path } });
  expect(neighbor.result.current.limited).toBe(true);
  fireEvent.click(button(/复制提示词 Ctrl/));
  await waitFor(() =>
    expect(toast.getToasts()).toContainEqual(
      expect.objectContaining({ title: "说明文档路径 · 请选择文件" }),
    ),
  );
  expect(ipc.mock.calls.filter(([cmd]) => cmd === "check_references")).toEqual([
    ["check_references", { paths: [path] }],
  ]);
  expect(writeText).not.toHaveBeenCalled();
  expect(field).toHaveProperty("value", path);
});

/** 用户在当前重绘后已经选定下一栏时，不能再用上一帧登记的错误定位覆盖这次输入。 */
it.each(["套用场景", "完整预览"])(
  "%s切回工作台后继续填写，不被上一轮自动定位打断",
  async (entry) => {
    const data = structuredClone(defaults);
    data.prompts.find((p) => p.id === "develop")!.body +=
      "\n{{资料}}\n{{核对人}}";
    await openTicketWorkspace(data);
    fireEvent.click(button(/^套用场景(并预览)?$/));
    if (entry === "完整预览") {
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByLabelText("资料")),
      );
      fireEvent.click(button("展开预览"));
      fireEvent.click(
        within(screen.getByRole("dialog", { name: "完整预览" })).getByRole(
          "button",
          { name: "复制提示词" },
        ),
      );
    }
    const next = screen.getByLabelText("核对人");
    next.focus();
    fireEvent.change(next, { target: { value: "继续填写" } });
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect(document.activeElement).toBe(next);
    expect(next).toHaveProperty("value", "继续填写");
    expect(writeText).not.toHaveBeenCalled();
  },
);

/** 文件被还原到原目录时，即使选择结果与手填路径逐字相同，也要重新检查。取消选择保留原焦点和错误。 */
it("专用字段重新选择原路径，只在明确选中后重查且保留键盘位置", async () => {
  mockOnlineWorkspace();
  const previous = ipc.getMockImplementation()!;
  const path = "D:/合成/说明.md";
  let calls = 0,
    resolve!: (result: { path: string; kind: string }[]) => void;
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "check_references") return [++calls === 1 ? "missing" : "file"];
    if (cmd === "choose_materials")
      return new Promise((done) => {
        resolve = done;
      });
    return previous(cmd, args);
  });
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("按说明文档开发 文档"));
  const field = screen.getByLabelText("说明文档路径");
  const group = within(field.closest<HTMLElement>(".group-field")!);
  const chooser = () => group.getByRole("button", { name: "重新关联资料" });
  await act(async () => fireEvent.change(field, { target: { value: path } }));
  await group.findByText(/文件不存在/, { selector: "p" });
  const action = chooser();
  action.focus();
  fireEvent.click(action);
  fireEvent.click(action);
  expect(action).toHaveProperty("disabled", false);
  expect(action.getAttribute("aria-busy")).toBe("true");
  await act(async () => resolve([]));
  expect(document.activeElement).toBe(action);
  expect(chooser()).toBe(action);
  expect(calls).toBe(1);
  fireEvent.click(action);
  await act(async () => resolve([{ path, kind: "file" }]));
  expect(await group.findByText("文件")).toBeTruthy();
  expect(field).toHaveProperty("value", path);
  expect(calls).toBe(2);
  expect(document.activeElement).toBe(action);
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "choose_materials"),
  ).toHaveLength(2);
});

/** 同一链接字段的语法错误和模板用途冲突，能修正它们的控件不同。 */
it("工作台错误链接定位输入，完整链接与模板类型冲突时定位主提示词", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("通用需求开发"));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "选择主提示词" })).getByRole(
      "button",
      { name: "新需求开发与验证 需求" },
    ),
  );
  const links = screen.getByLabelText("任务链接");
  fireEvent.change(links, { target: { value: "不是地址" } });
  fireEvent.click(button(/复制提示词 Ctrl/));
  expect(document.activeElement).toBe(links);
  const url = "https://issues.example.invalid/bug-view-321.html";
  fireEvent.change(links, { target: { value: url } });
  fireEvent.keyDown(links, { key: "Enter", ctrlKey: true });
  expect(document.activeElement).toBe(button("新需求开发与验证"));
  expect(links).toHaveProperty("value", url);
  expect(writeText).not.toHaveBeenCalled();
});

/** 场景仅允许修复用户能编辑的字段。地址来自工单本身，失权后不能借助键盘复制旧正文。 */
it.each(["单条", "批量"])(
  "%s工单的资料错误由点击与键盘定位，不绕过待核实和失权保护",
  async (mode) => {
    const data = structuredClone(defaults);
    data.prompts.find((p) => p.id === "develop")!.body +=
      "\n阅读 {{说明文档路径}}\n核对 {{场景范围}}";
    const response = await openTicketWorkspace(data);
    const refresh = button("刷新");
    if (mode === "批量") fireEvent.click(button("独立预览"));
    else
      fireEvent.click(
        screen.getAllByRole("button", { name: /选择使用场景/ })[0],
      );
    const field = await screen.findByLabelText("说明文档路径");
    const scope = screen.getByLabelText("场景范围");
    const submit = button(mode === "批量" ? /复制预览 · 1 条/ : "复制本条");
    expect(field.getAttribute("aria-invalid")).toBe("false");
    fireEvent.change(field, {
      target: { value: "https://example.invalid/资料" },
    });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    scope.focus();
    fireEvent.click(submit);
    expect(document.activeElement === field).toBe(true);
    expect(scope.getAttribute("aria-invalid")).toBe("false");
    scope.focus();
    fireEvent.keyDown(scope, { key: "Enter", ctrlKey: true });
    expect(document.activeElement === field).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(ipc.mock.calls.some(([cmd]) => cmd === "write_clipboard_text")).toBe(
      false,
    );
    if (mode === "单条")
      expect(
        within(screen.getByRole("dialog"))
          .getByRole("button", { name: "套用场景" })
          .matches(":disabled"),
      ).toBe(true);
    fireEvent.change(field, { target: { value: "相对位置/说明.md" } });
    fireEvent.click(submit);
    expect(document.activeElement === scope).toBe(true);
    expect(scope.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(scope, { target: { value: "本批需检查" } });
    fireEvent.keyDown(scope, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("相对位置/说明.md");
    expect(writeText.mock.calls[0][0]).toContain("本批需检查");
    if (mode === "批量") {
      fireEvent.change(field, {
        target: { value: "https://example.invalid/失效" },
      });
      response.busy = true;
      response.denied = true;
      fireEvent.click(refresh);
      expect(submit.matches(":disabled")).toBe(true);
      fireEvent.keyDown(scope, { key: "Enter", ctrlKey: true });
      await act(async () => response.run!());
      expect(submit.matches(":disabled")).toBe(true);
      fireEvent.keyDown(scope, { key: "Enter", ctrlKey: true });
      expect(writeText).toHaveBeenCalledTimes(1);
    }
  },
  15000,
);

/** 模拟提交时已经发起的核实，分别覆盖快捷键重入、切换操作、新确认打开和确认前的迟到输入。 */
it.each(["连续复制", "切换阶段", "新建草稿", "取消新建", "确认前修改"])(
  "复制等待期间%s，迟到检查不覆盖用户选择也不重复写入",
  async (mode) => {
    mockOnlineWorkspace(onlineExample, { ...defaults, remember: true });
    const previous = ipc.getMockImplementation()!;
    let resolve!: (v: string[]) => void;
    const pending = new Promise<string[]>((finish) => {
      resolve = finish;
    });
    ipc.mockImplementation(async (cmd, args) => {
      if (cmd === "check_references") return pending;
      return previous(cmd, args);
    });
    start();
    const note = await screen.findByLabelText("任务说明");
    const first = "D:/隔离/独有说明.md";
    fireEvent.change(note, { target: { value: first } });
    const submit = button(/复制提示词 Ctrl/);
    fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
    expect(ipc.mock.calls.some(([cmd]) => cmd === "check_references")).toBe(
      true,
    );
    if (mode === "连续复制") {
      fireEvent.keyDown(note, { key: "Enter", ctrlKey: true, repeat: true });
      fireEvent.click(submit);
      fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
    } else if (mode === "切换阶段") fireEvent.click(button("小改动"));
    else if (mode === "新建草稿" || mode === "取消新建") {
      fireEvent.click(button("新建草稿"));
      expect(screen.getByText("新建空白草稿？")).toBeTruthy();
    }
    await act(async () => resolve([mode === "连续复制" ? "file" : "denied"]));
    const submitted = () =>
      ipc.mock.calls.filter(([cmd]) => cmd === "write_clipboard_text");
    if (mode === "连续复制") {
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(submitted()).toHaveLength(1);
      const { data } = await loadLibrary();
      expect(data.history).toHaveLength(1);
      expect(data.history[0].text).toBe(writeText.mock.calls[0][0]);
      expect(data.history[0].text).toContain(first);
      return;
    }
    if (mode === "新建草稿" || mode === "取消新建") {
      expect(screen.queryByText("部分文件引用需要检查")).toBeNull();
      fireEvent.click(button(mode === "取消新建" ? "取消" : "放弃并新建"));
      expect(screen.getByLabelText("任务说明")).toHaveProperty(
        "value",
        mode === "取消新建" ? first : "",
      );
    } else if (mode === "确认前修改") {
      await screen.findByText("部分文件引用需要检查");
      // 旧系统选择器的回执可能在弹窗确认前到达，旧确认不能再授权已经变化的结果。
      fireEvent.change(note, { target: { value: "核实后的手动说明" } });
      fireEvent.click(button("仍然复制"));
      expect(note).toHaveProperty("value", "核实后的手动说明");
      await screen.findByText(/预览已变化，请重新复制/);
    } else {
      await screen.findByText(/预览已变化，请重新复制/);
      expect(screen.getByLabelText("任务说明")).toHaveProperty("value", first);
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(submitted()).toHaveLength(0);
    expect(writeText).not.toHaveBeenCalled();
    expect((await loadLibrary()).data.history).toHaveLength(0);
  },
  15000,
);

/** 文本菜单的触发器在应用根部，编辑器通过 Portal 挂到独立层。WebView 不合成右键事件时也应支持菜单键。 */
it.each([{ key: "ContextMenu" }, { key: "F10", shiftKey: true }])(
  "弹窗里的编辑框用 $key 打开当前选区菜单，Esc 只退出菜单",
  async (keys) => {
    start();
    await screen.findByLabelText("任务说明");
    fireEvent.click(button("提示词库"));
    fireEvent.click(button("新建提示词"));
    const field = screen.getByLabelText<HTMLInputElement>("名称");
    fireEvent.change(field, { target: { value: "前本次后" } });
    field.focus();
    field.setSelectionRange(1, 3);
    fireEvent.keyDown(field, { ...keys, repeat: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(fireEvent.keyDown(field, keys)).toBe(false);
    const menu = await screen.findByRole("menu", { name: "文本操作" });
    expect(within(menu).getByRole("menuitem", { name: /剪切/ })).toBeTruthy();
    expect(
      within(menu).getAllByRole("menuitem", { name: /保存为/ }),
    ).toHaveLength(2);
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.getByRole("dialog", { name: "新建提示词" })).toBeTruthy();
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual([
      "前本次后",
      1,
      3,
    ]);
    expect(writeText).not.toHaveBeenCalled();
  },
);

/** 菜单会先于确认卸载。重复选区取消后仍要回到原字段，既不创建副本也不写入剪贴板。 */
it("相同提示词确认取消后回到任务说明并保留选区", async () => {
  start();
  const field = await screen.findByLabelText<HTMLTextAreaElement>("任务说明");
  const body = defaults.prompts.find((p) => p.id === "changes")!.body;
  fireEvent.change(field, { target: { value: body } });
  field.focus();
  field.select();
  fireEvent.contextMenu(field);
  const save = await screen.findByRole("menuitem", { name: "保存为提示词" });
  save.focus();
  fireEvent.click(save);
  const dialog = await screen.findByRole("dialog", { name: "检查相同提示词" });
  expect(document.activeElement).toBe(within(dialog).getByText("取消"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect([field.value, field.selectionStart, field.selectionEnd]).toEqual([
    body,
    0,
    body.length,
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect((await loadLibrary()).data.prompts).toEqual(defaults.prompts);
});

it("放弃草稿名称的确认先保护输入，退出只回到草稿窗口", async () => {
  start();
  const open = await screen.findByRole("button", { name: /草稿 · 当前草稿/ });
  open.focus();
  fireEvent.click(open);
  const name = screen.getByLabelText("暂存名称");
  fireEvent.change(name, { target: { value: "本轮草稿" } });
  name.focus();
  fireEvent.keyDown(name, { key: "Escape" });
  const cancel = screen.getByRole("button", { name: "继续编辑" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.keyDown(cancel, { key: "Escape", repeat: true });
  expect(cancel.isConnected).toBe(true);
  fireEvent.keyDown(cancel, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(name).toHaveProperty("value", "本轮草稿");
  fireEvent.click(button("完成"));
  fireEvent.click(button("放弃"));
  await waitFor(() => expect(document.activeElement).toBe(open));
  expect((await loadLibrary()).data.workspaceDrafts).toHaveLength(0);
});

it("内置版本只在主动采用时替换编辑正文，关闭回到实际入口", async () => {
  start();
  fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
  await chooseAction("临时小需求与小问题的更多操作", "编辑");
  const body = screen.getByLabelText("提示词正文");
  fireEvent.change(body, { target: { value: "仅在编辑器中修改" } });
  const compare = button("查看内置版本");
  compare.focus();
  fireEvent.click(compare);
  const back = button("返回编辑");
  expect(document.activeElement).toBe(back);
  fireEvent.keyDown(back, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(compare));
  expect(body).toHaveProperty("value", "仅在编辑器中修改");
  fireEvent.click(compare);
  fireEvent.click(button("采用内置正文"));
  const original = defaults.prompts.find((p) => p.id === "quick")!.body;
  expect(body).toHaveProperty("value", original);
  await waitFor(() => expect(document.activeElement).toBe(body));
  expect((await loadLibrary()).data.prompts).toEqual(defaults.prompts);
});

/** 折叠侧栏也必须以真实条目决定复制对象，不能把同名追问理解成同一个操作。 */
it("折叠侧栏与展开列表共用同名追问的顺序读名，第二项只复制自己的正文", async () => {
  const data = structuredClone(defaults);
  const items = ["甲", "乙"].map((text) => ({
    ...data.prompts[0],
    id: crypto.randomUUID(),
    name: "同名追问",
    body: "请继续核对" + text,
  }));
  data.prompts.push(...items);
  data.shortcutIds = items.map((item) => item.id);
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({
      revision: 1,
      content: JSON.stringify(data),
    }),
  );
  start();
  const name = "同名追问 · 第 2 项";
  const second = await screen.findByRole("button", { name });
  const hint = second.getAttribute("aria-description");
  expect(hint).toContain("直接复制");
  fireEvent.click(button("收起侧栏"));
  fireEvent.keyDown(button("快捷追问"), { key: "Enter" });
  const action = await screen.findByRole("menuitem", { name });
  expect(action.getAttribute("aria-description")).toBe(hint);
  fireEvent.click(action);
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText).toHaveBeenCalledWith(items[1].body);
});

it("快捷追问筛选排序跨收藏状态，仅调整可见追问并同步管理入口", async () => {
  const data = structuredClone(legacy);
  data.prompts.find((p) => p.id === "changes")!.star = true;
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("提示词库"));
  fireEvent.click(button("快捷追问"));
  fireEvent.change(screen.getByPlaceholderText("搜索提示词名称、分类或正文"), {
    target: { value: "请按仓库" },
  });
  await keyboardMoveUp(button("排序 确认业务提交文件"));
  await waitFor(async () =>
    expect((await loadLibrary()).data.shortcutIds).toEqual([
      "files",
      "remaining",
      "changes",
      "message",
    ]),
  );
  expect((await loadLibrary()).data.prompts.map((p) => p.id)).toEqual(
    data.prompts.map((p) => p.id),
  );
  fireEvent.click(button("管理快捷追问"));
  expect(
    within(screen.getByRole("dialog"))
      .getAllByRole("button", { name: /^排序 / })[0]
      .getAttribute("aria-label"),
  ).toBe("排序 确认业务提交文件");
}, 15000);

it("工作台未选择模板仍能从分享打开导入，不能导出空组合", async () => {
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("移除"));
  fireEvent.keyDown(button("分享"), { key: "Enter" });
  expect(
    (await screen.findByRole("menuitem", { name: /导出工作台/ })).getAttribute(
      "aria-disabled",
    ),
  ).toBe("true");
  fireEvent.click(screen.getByRole("menuitem", { name: "导入分享内容" }));
  expect(
    await screen.findByRole("dialog", { name: "导入提示词及组合" }),
  ).toBeTruthy();
});

it("切换常用组合保留仅关联工单、说明、顺序和面板勾选", async () => {
  await openTicketWorkspace(legacy);
  fireEvent.click(screen.getByLabelText(/^选择 #2 · (任务|Bug)$/));
  fireEvent.click(button(/已选 2 · 排序/));
  fireEvent.change(screen.getByLabelText("任务 #1 单项说明"), {
    target: { value: "工单私有说明" },
  });
  fireEvent.click(button("仅关联工单"));
  fireEvent.click(button("项目开发约束"));
  if (screen.queryByRole("dialog")) fireEvent.click(button("使用此组合"));
  expect(button("关联工单 · 2")).toBeTruthy();
  expect(button(/管理已选 2 条/)).toBeTruthy();
  const text = document.querySelector(".preview-text")!.textContent!;
  expect(text).toContain("工单私有说明");
  expect(text.indexOf("task-view-1")).toBeGreaterThan(-1);
  expect(text.indexOf("task-view-2")).toBeGreaterThan(
    text.indexOf("task-view-1"),
  );
}, 15000);

/** 仅关联不会把工单填进模板，真正套用时才要求同组。两条路径都不能丢失原工单。 */
it.each([true, false])(
  "跨用途组合按实际工单来源判断，直接关联 %s",
  async (onlyReference) => {
    const data = structuredClone(defaults);
    data.combos.unshift({
      id: "mixed-roles",
      name: "跨用途核对",
      ids: ["develop", "fix"],
    });
    await openTicketWorkspace(data);
    fireEvent.click(
      onlyReference ? button("仅关联工单") : button(/^套用场景(并预览)?$/),
    );
    const preview = () => document.querySelector(".preview-text")!.textContent!;
    const original = preview();
    fireEvent.click(button("跨用途核对"));
    if (onlyReference) {
      if (screen.queryByRole("dialog")) fireEvent.click(button("使用此组合"));
      expect(preview()).not.toBe(original);
      expect(preview()).toContain("task-view-1");
    } else {
      expect(
        await screen.findByText(/不能共用工单，请分开选择模板/),
      ).toBeTruthy();
      expect(preview()).toBe(original);
    }
    expect(button("关联工单 · 1")).toBeTruthy();
  },
  15000,
);

/** 主项未填时仍可复用独立片段。历史只归属该片段，不能恢复出未经复制的任务或主项。 */
it("实时和完整预览仅复制选中段的实际填写，不带来源标题、相邻段或整套草稿", async () => {
  const data = structuredClone(legacy);
  data.remember = true;
  data.prompts.find((p) => p.id === "general")!.body = "主项 {{项目名称}}";
  const extra = data.prompts.find((p) => p.name === "范围控制与代码复用")!;
  extra.body = "  规范\n{{复核依据}}\n";
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  start();
  await screen.findByText("主提示词");
  expect(button(/^复制本段 · 主提示词/)).toHaveProperty("disabled", true);
  fireEvent.click(button("范围控制与代码复用 规范"));
  const action = /^复制本段 · 附加片段 1 · 范围控制与代码复用/;
  expect(button(action)).toHaveProperty("disabled", true);
  const value = "  {{原文}} 🧩\n    第二行";
  fireEvent.change(screen.getByLabelText("复核依据"), { target: { value } });
  const expected = "  规范\n" + value + "\n";
  expect(button(/^复制本段 · 主提示词/)).toHaveProperty("disabled", true);
  fireEvent.click(button(action));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
  await waitFor(async () =>
    expect((await loadLibrary()).data.history[0]?.text).toBe(expected),
  );
  const entry = (await loadLibrary()).data.history[0];
  expect(entry.promptIds).toEqual([extra.id]);
  expect(entry.draft).toBeUndefined();
  fireEvent.click(button("展开预览"));
  const modal = await screen.findByRole("dialog");
  fireEvent.click(within(modal).getByRole("button", { name: action }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText).toHaveBeenLastCalledWith(expected);
  expect(modal.isConnected).toBe(true);
}, 15000);

it("缺少必填项时从预览右键定位附加片段路径，取消不改模板", async () => {
  const data = structuredClone(legacy);
  const path = "D:/失效/资料.md";
  const extra = data.prompts.find((p) => p.name === "范围控制与代码复用")!;
  extra.body = "原始资料【" + path + "】";
  data.prompts.find((p) => p.id === "general")!.body = "必填 {{项目名称}}";
  localStorage.setItem(
    "agent-tips.library.v1",
    JSON.stringify({ revision: 1, content: JSON.stringify(data) }),
  );
  start();
  await screen.findByText("主提示词");
  fireEvent.click(button("范围控制与代码复用 规范"));
  expect(button("编辑预览")).toHaveProperty("disabled", true);
  const link = screen.getByRole("button", { name: path });
  fireEvent.keyDown(link, { key: "ContextMenu" });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "编辑提示词中的路径" }),
  );
  const field = (await screen.findByLabelText(
    "提示词正文",
  )) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(
      path,
    ),
  );
  fireEvent.click(button("取消"));
  expect(
    (await loadLibrary()).data.prompts.find((p) => p.id === extra.id)?.body,
  ).toBe(extra.body);
}, 15000);

/** 两个工单可填写相同资料，预览操作只应修改工作台中命中的那条单项说明。 */
it("右键重连单项说明只修改对应的关联工单", async () => {
  await openTicketWorkspace();
  const previous = ipc.getMockImplementation()!;
  const path = "D:/失效/示例.md",
    next = "D:/恢复/示例.md";
  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "choose_materials") return [{ path: next, kind: "file" }];
    if (cmd === "check_references") return ["missing", "file"];
    return previous(cmd, args);
  });
  fireEvent.click(screen.getByLabelText(/^选择 #2 · (任务|Bug)$/));
  fireEvent.click(button("仅关联工单"));
  fireEvent.click(button("关联工单 · 2"));
  const first = screen.getByLabelText("任务 #1 单项说明");
  const second = screen.getByLabelText("任务 #2 单项说明");
  for (const f of [first, second])
    fireEvent.change(f, { target: { value: "资料【" + path + "】" } });
  const links = within(
    document.querySelector(".preview-text") as HTMLElement,
  ).getAllByRole("button", { name: path });
  fireEvent.keyDown(links[1], { key: "ContextMenu" });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "重新关联资料" }),
  );
  await waitFor(() =>
    expect(second).toHaveProperty("value", "资料【" + next + "】"),
  );
  expect(first).toHaveProperty("value", "资料【" + path + "】");
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "choose_materials"),
  ).toHaveLength(1);
}, 15000);
