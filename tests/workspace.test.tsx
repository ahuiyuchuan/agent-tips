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
import settingsCss from "../src/styles/settings.css?inline";
import zenCss from "../src/styles/zentao.css?inline";
import controlsCss from "../src/styles/controls.css?inline";
import { useZentao } from "../src/hooks/useZentao";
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
  fireEvent.click(button("恢复个人备份"));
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
  const db = { enabled: true, revision: 0, failSave: false };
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
      return { catalog, ticket: 10, checkedAt: Date.now() };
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
  fireEvent.click(button("使用"));
  expect(await screen.findByLabelText("检查范围")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("检查范围"), {
    target: { value: "订单" },
  });
  fireEvent.click(button("提示词库"));
  fireEvent.click(button("追加到组合"));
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
  fireEvent.click(row.getByRole("button", { name: "同名组合" }));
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
  fireEvent.click(row.getByRole("button", { name: "同名提示词" }));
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
  fireEvent.click(row.getByRole("button", { name: "有更新" }));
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
  fireEvent.click(row.getByRole("button", { name: "添加到本地提示词库" }));
  await screen.findByText(/保存失败/);
  expect(db.revision).toBe(0);
  expect(screen.queryByText("已添加到本地提示词库")).toBeNull();
  db.failSave = false;
  fireEvent.click(row.getByRole("button", { name: "添加到本地提示词库" }));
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
    fireEvent.click(row.getByRole("button", { name: "添加到本地提示词库" }));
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
  await waitFor(() => expect(notes.value).toBe("恢复的草稿 1"));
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
  fireEvent.click(screen.getAllByRole("button", { name: "收藏" })[1]);
  await screen.findByRole("button", { name: "取消收藏" });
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
it("账号切换会忽略旧请求，页面复用不会重复查询，过期时保留可恢复会话和列表", async () => {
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
  ipc.mockRejectedValueOnce("禅道登录已过期，请重新登录");
  await act(() => result.current.load("refresh"));
  // 结果页现在带有分页和缓存时间元数据，列表内容仍应完整保留。
  expect(result.current.data).toMatchObject(page);
  expect(result.current.data?.page).toBeGreaterThanOrEqual(1);
  expect(result.current.data?.time).toEqual(expect.any(Number));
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
  expect((screen.getByLabelText("选择 #1") as HTMLInputElement).checked).toBe(
    true,
  );
  fireEvent.click(button("直接复制"));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  expect(writeText.mock.calls[0][0]).toContain(issue.link);
  fireEvent.click(button("套用场景"));
  fireEvent.click(button("从禅道选择"));
  fireEvent.click(button(/Bug · 1/));
  fireEvent.click(screen.getByLabelText("选择 #1"));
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
  fireEvent.click(await screen.findByLabelText("选择 #63379"));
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
  fireEvent.click(within(expanded).getByRole("button", { name: "关闭" }));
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
  // 初始按钮还带“尚未核实”。等待实际批量检查完成，再在引用区验证状态和定位操作。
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
  await screen.findByText(/有 1 处本地引用不可用/);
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
  fireEvent.click(result.getByRole("button", { name: "追加" }));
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

  await chooseAction("项目开发约束的更多操作", "追加到当前组合");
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
  fireEvent.click(
    within(nextSearch.getByRole("group", { name: /项目开发约束/ })).getByRole(
      "button",
      { name: "追加" },
    ),
  );
  expect(screen.getByText("已选 3")).toBeTruthy();
}, 15000);

it("一键清空附加片段仅移除约束并保留工作台输入", async () => {
  seedV010();
  start();
  const notes = await screen.findByLabelText("任务说明");
  fireEvent.change(notes, { target: { value: "保留的说明和文件路径" } });
  await chooseAction("项目开发约束的更多操作", "追加到当前组合");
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
  await chooseAction("项目开发约束的更多操作", "追加到当前组合");
  expect(screen.getByText("已选 3")).toBeTruthy();
  expect(
    within(actions).getByRole("button", { name: "清空附加片段" }),
  ).toBeTruthy();
  expect(filter.isConnected).toBe(true);

  await chooseAction("项目开发约束的更多操作", "追加到当前组合");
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
    item.getByRole("button", { name: "已选" }).hasAttribute("disabled"),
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
  await screen.findByText("已撤销删除并恢复提示词引用");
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
  for (const action of dialog.getAllByRole("button", { name: "移出快捷追问" }))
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
  fireEvent.click(screen.getByLabelText("选择 #2"));
  fireEvent.click(button("加载下一页"));
  await screen.findByLabelText("选择 #1");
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
  fireEvent.click(screen.getByLabelText("选择 #1"));
  fireEvent.click(button("管理已选 2 条"));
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
  fireEvent.click(button("管理已选 2 条"));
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
  await screen.findByText(/已复制，历史保存失败/);
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("复制失败，请手动选择正文")).toBeNull();
  fireEvent.click(button("复制历史"));
  expect(screen.getByText(/复制成功的提示词会保留/)).toBeTruthy();
});

it("跨页刷新合并请求，保留选择和备注，账号过期后清除会话", async () => {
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
    act(() => result.current.setSelected([{ ...task, note: "保留单项说明" }]));
    ipc.mockResolvedValueOnce({ ...first, tasks: [...first.tasks, task] });
    await act(async () => vi.advanceTimersByTimeAsync(120001));
    expect(ipc).toHaveBeenCalledTimes(4);
    expect(ipc).toHaveBeenLastCalledWith("zen_list", {
      generation: 1,
      page: 1,
      pages: 2,
    });
    expect(result.current.selected[0]).toMatchObject({
      note: "保留单项说明",
      warning: undefined,
    });
    ipc.mockRejectedValueOnce("禅道登录已过期，请重新登录");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => vi.advanceTimersByTimeAsync(120001));
    expect(result.current.session?.account).toBe("demo");
    expect(result.current.selected[0]).toMatchObject({
      note: "保留单项说明",
      warning: undefined,
    });
    expect(result.current.expired).toBe(true);
    expect(result.current.error).toContain("登录已过期");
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
    ).getByRole("button", { name: "移除片段" }),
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
      fireEvent.click(button("继续编辑"));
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
      <Preview text={result.text} segments={result.segments} />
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
    expect(document.activeElement).toBe(button("取消关闭"));
    fireEvent.click(button("取消关闭"));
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
    fireEvent.click(button("放弃修改并继续"));
    fireEvent.click(button("取消关闭"));
    expect(screen.getByDisplayValue("未提交名称")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("暂存名称"), {
      target: { value: "当前草稿" },
    });
    expect((notes as HTMLTextAreaElement).value).toBe("输入补充内容");
    expect(await request()).toBe(true);
    fireEvent.click(button("放弃并关闭"));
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
  sheet.textContent = [baseCss, settingsCss, zenCss, controlsCss].join("\n");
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
    expect(getComputedStyle(note).fontSize).toBe("12px");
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
    await waitFor(() =>
      expect((next as HTMLTextAreaElement).value).toBe("最后保存"),
    );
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
  fireEvent.click(button("删除记录"));
  const notice = (await screen.findByText("已删除记录")).closest("li")!;
  fireEvent.click(within(notice).getByRole("button", { name: "撤销" }));
  await waitFor(() => expect(notice.isConnected).toBe(false));
  await waitFor(async () =>
    expect((await loadLibrary()).data.history).toEqual([h]),
  );
  fireEvent.click(button("作为纯文本继续编辑"));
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
  fireEvent.click(screen.getAllByRole("button", { name: "删除记录" })[0]);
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
