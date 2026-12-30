// @vitest-environment jsdom
/**
 * 通过真实工作台、设置和导入弹窗核实跳转及关闭保护。读写仅使用 jsdom 的隔离存储。
 * @author ahui
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { toast } from "sonner";
import { App } from "../src/App";
import { defaults } from "../src/data/defaults";
import { buildBackup, buildShare, encodePackage } from "../src/lib/packages";
import { importPlan, importTargets } from "../src/lib/importPlan";
import { pendingEditors } from "../src/hooks/useUnsaved";
import { restoreImpact } from "../src/lib/drafts";
import { restoredLibrary } from "../src/lib/packages";
import * as api from "../src/lib/api";
import * as transfer from "../src/hooks/useImportExport";

const source = {
  ...defaults,
  prompts: [
    ...defaults.prompts,
    {
      ...defaults.prompts[0],
      id: "example",
      name: "验收示例",
      body: "请核实验收范围。",
      star: false,
    },
  ],
  combos: [
    ...defaults.combos,
    { id: "single", name: "单成员示例", ids: ["example"] },
  ],
};
const button = (name: string) => screen.getByRole("button", { name });
const library = () => screen.getByRole("tabpanel", { name: "本地提示词库" });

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
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 调用正式分享编码与粘贴入口。组合只有一条依赖，不能通过成员数量推断其类型。 */
function prepare(combo = false) {
  fireEvent.click(button("数据"));
  fireEvent.click(button("导入分享"));
  const pack = buildShare(source, {
    prompts: combo ? [] : ["example"],
    combos: combo ? ["single"] : [],
    shortcuts: [],
  });
  fireEvent.change(screen.getByPlaceholderText("粘贴分享内容或普通提示词"), {
    target: { value: encodePackage(pack) },
  });
  fireEvent.click(button("预览导入"));
  fireEvent.click(button("确认导入"));
}

/** 操作未完成时验证取消、右上角、键盘及遮罩均不会使结果丢失。 */
function checkLocked() {
  const dialog = screen.getByRole("dialog");
  const close = within(dialog).getByRole("button", { name: "关闭" });
  expect(close).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("button", { name: "取消" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(close);
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.pointerDown(document.querySelector(".shade")!);
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(screen.queryByText("查看提示词库")).toBeNull();
}

it("等待提交时锁定对话框，查看关闭结果并回到本地库，工作台填写不变", async () => {
  const field = await screen.findByLabelText("任务说明");
  fireEvent.change(field, { target: { value: "原始输入" } });
  fireEvent.click(button("提示词库"));
  fireEvent.click(screen.getByRole("tab", { name: "在线提示词库" }));
  fireEvent.click(button("设置"));
  const persist = api.saveLibrary;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const save = vi
    .spyOn(api, "saveLibrary")
    .mockImplementationOnce(async (...args) => {
      await pending;
      return persist(...args);
    });
  prepare();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  checkLocked();
  await act(async () => finish());
  fireEvent.click(await screen.findByRole("button", { name: "查看提示词库" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(library()).getByText("验收示例")).toBeTruthy();
  fireEvent.click(button("快捷组合"));
  expect(screen.getByLabelText("任务说明")).toHaveProperty("value", "原始输入");
  expect(button("通用需求开发")).toBeTruthy();
  expect((await api.loadLibrary()).revision).toBe(1);
}, 15000);

it("从导入结果跳转时，继续编辑保留未保存的站点与项目规则", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(button("任务来源"));
  fireEvent.change(screen.getByLabelText("服务器地址"), {
    target: { value: "https://example.invalid/" },
  });
  fireEvent.click(button("项目规则"));
  fireEvent.click(button("新增"));
  fireEvent.change(screen.getByLabelText("匹配内容"), {
    target: { value: "暂存的项目规则" },
  });
  prepare();
  fireEvent.click(await screen.findByRole("button", { name: "查看提示词库" }));
  expect(
    screen.getByRole("dialog", { name: "设置尚未保存" }).textContent,
  ).toContain("禅道地址和项目规则");
  expect(document.activeElement).toBe(button("继续编辑"));
  fireEvent.click(button("继续编辑"));
  expect(screen.getByLabelText("服务器地址")).toHaveProperty(
    "value",
    "https://example.invalid/",
  );
  fireEvent.click(button("项目规则"));
  expect(screen.getByLabelText("匹配内容")).toHaveProperty(
    "value",
    "暂存的项目规则",
  );
  expect((await api.loadLibrary()).data.integration).toEqual(
    defaults.integration,
  );
}, 15000);

it("使用导入的单成员组合时先确认离开设置，再走原有工作台替换确认", async () => {
  await screen.findByText("主提示词");
  fireEvent.click(button("编辑预览"));
  fireEvent.change(screen.getByLabelText("临时编辑预览"), {
    target: { value: "未提交的预览" },
  });
  fireEvent.click(button("设置"));
  fireEvent.click(button("项目规则"));
  fireEvent.click(button("新增"));
  prepare(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "使用组合「单成员示例」" }),
  );
  fireEvent.click(button("放弃并前往工作台"));
  expect(
    screen.getByRole("dialog", { name: "替换工作台提示词？" }),
  ).toBeTruthy();
  fireEvent.click(button("使用此组合"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("验收示例")).toBeTruthy();
  expect((await api.loadLibrary()).data.integration.rules).toEqual([]);
}, 15000);

/** jsdom 的 File 没有 arrayBuffer，按浏览器文件接口传入真实备份的 UTF-8 字节。 */
function backupFile(data: typeof defaults) {
  const bytes = new TextEncoder().encode(encodePackage(buildBackup(data)));
  return {
    name: "示例.agenttips-backup.json",
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer,
  };
}

it("恢复前可以取消，安全副本失败后可重试，恢复成功只提供查看和完成", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(button("数据"));
  fireEvent.click(button("从备份恢复"));
  fireEvent.change(document.querySelector("input[type=file]")!, {
    target: { files: [backupFile(source)] },
  });
  fireEvent.click(await screen.findByRole("button", { name: "恢复个人备份" }));
  const confirm = screen.getByRole("dialog", { name: "恢复个人备份？" });
  fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
  expect((await api.loadLibrary()).revision).toBe(0);
  let fail!: (error: Error) => void;
  const backup = vi.spyOn(transfer, "safetyBackup").mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  fireEvent.click(button("恢复个人备份"));
  fireEvent.click(button("备份并恢复"));
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(1));
  checkLocked();
  await act(async () => fail(Error("安全备份失败")));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "安全备份失败",
  );
  expect((await api.loadLibrary()).revision).toBe(0);
  fireEvent.click(button("恢复个人备份"));
  fireEvent.click(button("备份并恢复"));
  const view = await screen.findByRole("button", { name: "查看提示词库" });
  expect(
    screen.queryByRole("button", { name: /^使用(组合|提示词)/ }),
  ).toBeNull();
  fireEvent.click(view);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(library()).getByText("验收示例")).toBeTruthy();
  expect((await api.loadLibrary()).revision).toBe(1);
}, 15000);

it("拖入恢复的备份不能被恢复前尚未退场的撤销通知改写", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
  fireEvent.keyDown(button("临时小需求与小问题的更多操作"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "删除提示词" }));
  fireEvent.click(button("删除"));
  const title = "已删除提示词「临时小需求与小问题」";
  await screen.findByText(title);
  const notice = toast
    .getToasts()
    .find((item) => "title" in item && item.title === title);
  const action = notice && "action" in notice && notice.action;
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw Error("缺少撤销操作");
  const { data } = await api.loadLibrary();
  fireEvent.drop(window, { dataTransfer: { files: [backupFile(data)] } });
  fireEvent.click(await screen.findByRole("button", { name: "恢复个人备份" }));
  fireEvent.click(button("备份并恢复"));
  fireEvent.click(await screen.findByRole("button", { name: "完成" }));
  await act(async () =>
    action.onClick({} as React.MouseEvent<HTMLButtonElement>),
  );
  expect(await api.loadLibrary()).toEqual({ data, revision: 2 });
}, 15000);

it("个人 JSON 仅提醒历史偏好变化，重新读取内容改变时停止恢复", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(button("数据"));
  fireEvent.click(button("从备份恢复"));
  const file = backupFile({
    ...source,
    remember: !defaults.remember,
    persistDrafts: !defaults.persistDrafts,
  });
  const backup = vi.spyOn(transfer, "safetyBackup");
  fireEvent.change(document.querySelector("input[type=file]")!, {
    target: { files: [file] },
  });
  fireEvent.click(await screen.findByRole("button", { name: "恢复个人备份" }));
  const diff = screen.getByLabelText("隐私设置变化");
  expect(diff.textContent).toContain("保留复制历史");
  expect(diff.querySelectorAll("li")).toHaveLength(1);
  Object.assign(file, backupFile({ ...source, remember: defaults.remember }));
  fireEvent.click(button("备份并恢复"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "备份文件已变化",
  );
  expect(backup).not.toHaveBeenCalled();
  expect((await api.loadLibrary()).revision).toBe(0);
}, 15000);

/** 使用真实的选择、预览和表单，保留对入库结果的独立断言。 */
async function manualImport(value: string) {
  fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
  // 在实际工具组内找导入操作，避免每次遍历背景列表的所有按钮和可访问名称。
  const tools = within(screen.getByRole("group", { name: "提示词导入导出" }));
  fireEvent.click(tools.getByRole("button", { name: "导入" }));
  const field = screen.getByPlaceholderText("粘贴分享内容或普通提示词");
  fireEvent.change(field, { target: { value } });
  return field;
}

it("手写导入经取消、Esc 和转新建都能回到原值，保存失败保留两层填写", async () => {
  const raw = "  导入专用\n甲乙丙  ";
  const original = await manualImport(raw);
  expect(pendingEditors()).toContain("导入正文");
  fireEvent.keyDown(original, { key: "Escape" });
  expect(screen.getByRole("dialog", { name: "放弃导入正文？" })).toBeTruthy();
  expect(document.activeElement).toBe(button("继续编辑"));
  fireEvent.click(button("继续编辑"));
  fireEvent.click(button("作为新提示词创建"));
  expect(screen.getByLabelText("提示词正文")).toHaveProperty("value", raw);
  fireEvent.keyDown(screen.getByLabelText("提示词正文"), { key: "Escape" });
  expect(
    screen.getByPlaceholderText("粘贴分享内容或普通提示词"),
  ).toHaveProperty("value", raw);
  fireEvent.click(button("作为新提示词创建"));
  fireEvent.change(screen.getByPlaceholderText("为提示词起个名字"), {
    target: { value: "导入草稿" },
  });
  const save = vi
    .spyOn(api, "saveLibrary")
    .mockRejectedValueOnce(Error("磁盘不可用"));
  fireEvent.click(button("保存提示词"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText("提示词正文")).toHaveProperty("value", raw);
  expect(pendingEditors()).toContain("导入正文");
  fireEvent.click(button("保存提示词"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(pendingEditors()).not.toContain("导入正文");
  expect(
    (await api.loadLibrary()).data.prompts.find((p) => p.name === "导入草稿")
      ?.body,
  ).toBe(raw);
}, 15000);

it("导入框手写值在外点、文件取消与读取失败时保留，明确确认后才替换或关闭", async () => {
  const field = await manualImport("我的手写");
  fireEvent.pointerDown(document.querySelector(".shade")!);
  expect(field.isConnected).toBe(true);
  vi.spyOn(transfer, "openPackage")
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error("无法读取"))
    .mockResolvedValueOnce({ raw: "原样文件", reread: async () => "原样文件" });
  const changeFile = async () =>
    act(async () => {
      fireEvent.change(document.querySelector("input[type=file]")!, {
        target: { files: [{}] },
      });
    });
  await changeFile();
  await changeFile();
  expect(screen.getByRole("alert").textContent).toMatch(/无法读取/);
  expect(field).toHaveProperty("value", "我的手写");
  await changeFile();
  expect(screen.getByRole("dialog", { name: "替换导入正文？" })).toBeTruthy();
  fireEvent.click(button("继续编辑"));
  expect(field).toHaveProperty("value", "我的手写");
  fireEvent.click(button("关闭"));
  fireEvent.click(button("放弃正文"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pendingEditors()).not.toContain("导入正文");
});

it("同一包返回保留勾选，换包采用默认追加追问，导入后只使用实际新增条目", async () => {
  const input = buildShare(
    { ...source, shortcutIds: ["example"] },
    { prompts: ["generalFix"], combos: [], shortcuts: ["example"] },
  );
  const first = encodePackage(input);
  const field = await manualImport(first);
  fireEvent.click(button("预览导入"));
  const pin = () => screen.getByRole("checkbox", { name: /追加到快捷追问/ });
  fireEvent.click(pin());
  fireEvent.click(button("返回选择"));
  fireEvent.click(button("预览导入"));
  expect(pin()).toHaveProperty("checked", false);
  fireEvent.click(button("返回选择"));
  expect(field.isConnected).toBe(false);
  fireEvent.change(screen.getByPlaceholderText("粘贴分享内容或普通提示词"), {
    target: { value: first.replace("验收示例", "下一份示例") },
  });
  fireEvent.click(button("预览导入"));
  expect(pin()).toHaveProperty("checked", true);
  fireEvent.click(button("确认导入"));
  fireEvent.click(
    await screen.findByRole("button", { name: "使用提示词「下一份示例」" }),
  );
  expect(document.querySelector("button.picker")?.textContent).toContain(
    "下一份示例",
  );
  expect(document.querySelector(".preview-text")?.textContent).toContain(
    "请核实验收范围。",
  );
  const saved = (await api.loadLibrary()).data;
  expect(saved.shortcutIds).toContain(
    saved.prompts.find((p) => p.name === "下一份示例")?.id,
  );
  expect(pendingEditors()).not.toContain("导入正文");
}, 15000);

it("明确查看导入结果才清除挡住目标的旧搜索，按提交后的 ID 聚焦", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "提示词库" }));
  const search = () =>
    screen.getByPlaceholderText("搜索提示词名称、分类或正文");
  fireEvent.change(search(), { target: { value: "无结果关键词" } });
  fireEvent.click(button("导入"));
  const pack = buildShare(source, {
    prompts: ["example"],
    combos: [],
    shortcuts: [],
  });
  fireEvent.change(screen.getByPlaceholderText("粘贴分享内容或普通提示词"), {
    target: { value: encodePackage(pack) },
  });
  fireEvent.click(button("预览导入"));
  fireEvent.click(button("确认导入"));
  fireEvent.click(await screen.findByRole("button", { name: "查看提示词库" }));
  await waitFor(() => expect(search()).toHaveProperty("value", ""));
  expect(within(library()).getByText("验收示例").closest("button")).toBe(
    document.activeElement,
  );
  expect((await api.loadLibrary()).revision).toBe(1);
});

it("个人恢复影响按合并结果比较，区分省略、显式清空、换值和规则停用，不暴露路径", () => {
  const data = structuredClone(defaults);
  data.integration.rules = [
    {
      name: "项目",
      match: "甲",
      exact: true,
      enabled: true,
      task: "",
      bug: "",
      materials: [
        {
          name: "合同",
          variable: "资料",
          id: crypto.randomUUID(),
          value: "D:\\私有路径",
        },
      ],
    },
  ];
  const pack = buildBackup(data);
  const check = () => restoreImpact(data, restoredLibrary(data, pack), []);
  expect(check()).toContain("保留 1 条");
  pack.rules[0].materials = [];
  expect(check()).toContain("移除 1 条");
  expect(check()).not.toContain("私有路径");
  pack.rules[0].materials = [
    { ...data.integration.rules[0].materials[0], value: "D:\\新值" },
  ];
  expect(check()).toContain("替换 1 条");
  delete pack.rules[0].materials;
  pack.rules[0].enabled = false;
  expect(check()).toContain("1 条项目默认规则受影响");
  pack.rules[0].match = "乙";
  expect(check()).toContain("移除 1 条");
});

it("安全副本成功而写库失败时保留副本及预览，再试不重复生成同版副本", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(button("数据"));
  fireEvent.click(button("从备份恢复"));
  const backup = vi.spyOn(transfer, "safetyBackup");
  const save = vi
    .spyOn(api, "saveLibrary")
    .mockRejectedValueOnce(Error("写入失败"));
  fireEvent.change(document.querySelector("input[type=file]")!, {
    target: { files: [backupFile(source)] },
  });
  fireEvent.click(await screen.findByRole("button", { name: "恢复个人备份" }));
  fireEvent.click(button("备份并恢复"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "恢复未完成",
  );
  expect((await api.loadLibrary()).revision).toBe(0);
  fireEvent.click(button("恢复个人备份"));
  fireEvent.click(button("备份并恢复"));
  await screen.findByRole("button", { name: "完成" });
  expect(backup).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(2);
  expect((await api.loadLibrary()).revision).toBe(1);
});

it("多组合导入只查看已写入的组合，直接定位管理行，不自动使用新依赖或打开编辑", async () => {
  const name = "组合样例甲";
  const book = {
    ...source,
    combos: [
      { id: "first", name, ids: ["example"] },
      { id: "second", name: "组合样例乙", ids: ["example", "generalFix"] },
    ],
  };
  const pack = buildShare(book, {
    prompts: [],
    combos: ["first", "second"],
    shortcuts: [],
  });
  await manualImport(encodePackage(pack));
  const transferPanel = within(
    screen.getByRole("dialog", { name: "导入提示词及组合" }),
  );
  fireEvent.click(transferPanel.getByRole("button", { name: "预览导入" }));
  fireEvent.click(transferPanel.getByRole("button", { name: "确认导入" }));
  const view = await transferPanel.findByRole("button", {
    name: "查看常用组合",
  });
  expect(
    screen.queryByRole("button", { name: /^使用(组合|提示词)「/ }),
  ).toBeNull();
  expect(document.activeElement).toBe(
    transferPanel.getByRole("button", { name: "完成" }),
  );
  fireEvent.click(view);
  const manage = await screen.findByRole("dialog", { name: "管理常用组合" });
  const row = within(manage).getByRole("button", { name });
  await waitFor(() => expect(document.activeElement).toBe(row));
  const stored = (await api.loadLibrary()).data;
  expect(row.closest("[data-row-id]")?.getAttribute("data-row-id")).toBe(
    stored.combos.find((c) => c.name === name)?.id,
  );
  expect(
    within(manage).getByRole("button", { name: "组合样例乙" }),
  ).toBeTruthy();
  fireEvent.click(within(manage).getByRole("button", { name: "完成" }));
  expect(library()).toBeTruthy();
  fireEvent.click(button("快捷组合"));
  expect(button("通用需求开发")).toBeTruthy();
  expect((await api.loadLibrary()).revision).toBe(1);
});

it("跳过组合依赖后只可查看已经落库的剩余成员，不以单条替代原组合", async () => {
  await screen.findByText("主提示词");
  const book = {
    ...source,
    combos: [{ id: "demo", name: "组合示例", ids: ["example", "generalFix"] }],
  };
  const pack = buildShare(book, {
    prompts: [],
    combos: ["demo"],
    shortcuts: [],
  });
  const plan = importPlan(defaults, pack, { [pack.combos[0].refs[1]]: "skip" });
  expect(plan.rows.at(-1)?.decision).toBe("blocked");
  const targets = importTargets(plan);
  expect(targets.reveal.prompts).toEqual([
    plan.next.prompts.find((p) => p.name === "验收示例")?.id,
  ]);
  expect(targets.use).toBeUndefined();
});

it("预览先看本包摘要，返回定位正文，误按回车不直接提交", async () => {
  const value = encodePackage(
    buildShare(source, { prompts: ["example"], combos: [], shortcuts: [] }),
  );
  const field = await manualImport(value);
  const body = field.closest<HTMLElement>(".transfer")!;
  body.scrollTop = 50;
  fireEvent.click(button("预览导入"));
  expect(body.scrollTop).toBe(0);
  expect(document.activeElement).toBe(body.querySelector(".transfer-summary"));
  fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
  fireEvent.click(button("返回选择"));
  expect(document.activeElement).toBe(
    screen.getByPlaceholderText("粘贴分享内容或普通提示词"),
  );
  expect(document.activeElement).toHaveProperty("value", value);
  expect((await api.loadLibrary()).revision).toBe(0);
});

it("预览无效内容后回到原分享包，仍沿用上次有效预览的选择", async () => {
  // 只把真正展示过的包视为换包。误删一个字符再恢复不能重新勾选已取消的追问。
  const raw = encodePackage(
    buildShare(
      { ...source, shortcutIds: ["example"] },
      { prompts: [], combos: [], shortcuts: ["example"] },
    ),
  );
  await manualImport(raw);
  const pin = () => screen.getByRole("checkbox", { name: /追加到快捷追问/ });
  fireEvent.click(button("预览导入"));
  fireEvent.click(pin());
  fireEvent.click(button("返回选择"));
  const field = screen.getByPlaceholderText("粘贴分享内容或普通提示词");
  fireEvent.change(field, { target: { value: raw.trim().slice(0, -1) } });
  fireEvent.click(button("预览导入"));
  expect(screen.getByRole("alert").textContent).toBeTruthy();
  expect(screen.queryByRole("button", { name: "确认导入" })).toBeNull();
  fireEvent.change(field, { target: { value: raw } });
  fireEvent.click(button("预览导入"));
  expect(pin()).toHaveProperty("checked", false);
  fireEvent.click(button("确认导入"));
  await screen.findByRole("button", { name: "完成" });
  const { data, revision } = await api.loadLibrary();
  expect(revision).toBe(1);
  expect(data.shortcutIds).toEqual(defaults.shortcutIds);
});

it("恢复预览逐条比对同规则重复标识的旧资料，换序、缺项与替换都不多报", () => {
  // 旧数据允许两行同时使用同一 UUID，不能把最后一行重复当成前一行。
  const data = structuredClone(defaults);
  const id = crypto.randomUUID();
  const materials = ["验收", "合同", "测试"].map((name) => ({
    id,
    name,
    variable: name,
    value: "D:\\仅供本地\\" + name,
  }));
  data.integration.rules = [
    {
      name: "项目",
      match: "甲",
      exact: false,
      enabled: true,
      task: "",
      bug: "",
      materials,
    },
  ];
  const pack = buildBackup(data);
  const impact = () => restoreImpact(data, restoredLibrary(data, pack), []);
  expect(impact()).toContain("保留 3 条，替换 0 条，移除 0 条，新增 0 条");
  pack.rules[0].materials = [materials[1], materials[2]];
  expect(impact()).toContain("保留 2 条，替换 0 条，移除 1 条，新增 0 条");
  pack.rules[0].materials = [
    materials[2],
    { ...materials[0], value: "新地址" },
    materials[1],
  ];
  expect(impact()).toContain("保留 2 条，替换 1 条，移除 0 条，新增 0 条");
  expect(impact()).not.toContain("仅供本地");
});
