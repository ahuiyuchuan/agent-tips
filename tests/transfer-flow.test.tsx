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
  const field = await screen.findByLabelText("需求 / 问题描述");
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
  expect(screen.getByLabelText("需求 / 问题描述")).toHaveProperty(
    "value",
    "原始输入",
  );
  expect(button("通用需求开发")).toBeTruthy();
  expect((await api.loadLibrary()).revision).toBe(1);
}, 15000);

it("从导入结果跳转时，继续编辑保留未保存的站点与项目规则", async () => {
  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(button("禅道连接"));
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
  fireEvent.click(await screen.findByRole("button", { name: "使用组合" }));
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
  const confirm = screen.getByRole("dialog", { name: "确认完整恢复？" });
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
    screen.queryByRole("button", { name: /^使用(组合|提示词)$/ }),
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
