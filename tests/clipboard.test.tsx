// @vitest-environment jsdom
/**
 * 操作真实文本菜单，隔离原生 IPC 和 WebView 剪贴板。所有文字均为测试数据，
 * 用显式完成的 Promise 覆盖系统等待期间的选区、权限和页面变化。
 * @author ahui
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextMenu } from "../src/components/ui/context-menu";
import { ReferenceLink } from "../src/components/References";
import { TicketRow } from "../src/components/zentao/TicketRow";
import { TicketList } from "../src/components/zentao/TicketList";
import type { Ticket } from "../src/lib/zentao";
import { writeClipboardText } from "../src/lib/clipboard";

const { invoke, isTauri, toast } = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
  isTauri,
}));
vi.mock("sonner", () => ({ toast }));
const web = { writeText: vi.fn(), readText: vi.fn() };
const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

beforeEach(() => {
  vi.resetAllMocks();
  isTauri.mockReturnValue(true);
  invoke.mockResolvedValue(true);
  web.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: web,
  });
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
  vi.unstubAllGlobals();
  if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

/** 用布尔结果模拟原生命令。完成前不能提前宣布成功、清空选区或再次发起写入。 */
function pendingWrite() {
  let complete!: (result: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  invoke.mockReturnValueOnce(pending);
  return complete;
}

it("桌面原生成功仅写一次，保留多行中文、特殊符号和长文本的首尾空白", async () => {
  const text = "  示例\r\n" + "路径与变量 {{名称}} 📝\n".repeat(8000) + "\t ";
  await writeClipboardText(text);
  expect(invoke.mock.calls).toEqual([["write_clipboard_text", { text }]]);
  expect(web.writeText).not.toHaveBeenCalled();
  expect(web.readText).not.toHaveBeenCalled();
});

it("仅原生明确返回成功才停止，失败时用原文回退，浏览器不调用桌面命令", async () => {
  invoke.mockRejectedValueOnce(Error("占用")).mockResolvedValueOnce(false);
  await writeClipboardText("第一行\n第二行");
  await writeClipboardText("另一次复制");
  isTauri.mockReturnValue(false);
  await writeClipboardText("浏览器预览");
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(web.writeText.mock.calls).toEqual([
    ["第一行\n第二行"],
    ["另一次复制"],
    ["浏览器预览"],
  ]);
});

const ticket: Ticket = {
  id: 123,
  kind: "task",
  title: "示例",
  link: "https://example.invalid/task-view-123.html",
  status: "doing",
  deadline: "",
  priority: "",
  project: "",
  product: "",
  execution: "",
};

/** 待办、面板已选及工作台关联使用相同会话代次，刷新后可能复用相同的行。 */
function ticketView(list: boolean, generation = 1, data = ticket) {
  return (
    <TooltipProvider>
      {list ? (
        <TicketList
          items={[data]}
          change={vi.fn()}
          generation={generation}
          disabled={false}
        />
      ) : (
        <TicketRow
          ticket={data}
          generation={generation}
          checked={false}
          disabled={false}
          toggle={vi.fn()}
          run={vi.fn()}
          hint={() => "复制"}
        />
      )}
    </TooltipProvider>
  );
}

async function copyFromTicketMenu(label: string) {
  const row = screen.getByRole("button", { name: "复制工单链接" });
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
}

it("两条路径都失败不误报工单复制成功，用户主动重试只写入辅助文本", async () => {
  render(ticketView(false));
  invoke.mockRejectedValueOnce(Error("系统占用"));
  web.writeText.mockRejectedValueOnce(Error("无权限"));
  await copyFromTicketMenu("复制编号");
  expect(toast.success).not.toHaveBeenCalled();
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  await copyFromTicketMenu("复制编号");
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已复制编号"));
  expect(invoke.mock.calls).toEqual([
    ["write_clipboard_text", { text: "123" }],
    ["write_clipboard_text", { text: "123" }],
  ]);
  expect(web.writeText.mock.calls).toEqual([["123"]]);
});

it.each([false, true])(
  "工单链接复制期间会话已切换，原生失败不向兼容路径发送旧链接（已选列表 %s）",
  async (list) => {
    const complete = pendingWrite();
    const { rerender } = render(ticketView(list));
    fireEvent.click(screen.getByRole("button", { name: "复制工单链接" }));
    expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
      text: ticket.link,
    });
    rerender(ticketView(list, 2));
    await act(async () => complete(false));
    expect(web.writeText).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  },
);

it("工单标题已变更，右键复制编号及标题不再回退到旧正文", async () => {
  const complete = pendingWrite();
  const { rerender } = render(ticketView(false));
  await copyFromTicketMenu("复制编号及标题");
  expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
    text: "#123 示例",
  });
  rerender(ticketView(false, 1, { ...ticket, title: "已更新" }));
  await act(async () => complete(false));
  expect(web.writeText).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

it("点击工单标题之外的行区域只切换选择，不打开详情", () => {
  const toggle = vi.fn();
  render(
    <TooltipProvider>
      <TicketRow
        ticket={ticket}
        generation={1}
        checked={false}
        disabled={false}
        toggle={toggle}
        run={vi.fn()}
        hint={() => "复制"}
      />
    </TooltipProvider>,
  );
  const row = screen.getByRole("row");
  fireEvent.click(row);
  expect(toggle).toHaveBeenCalledWith(true);
  expect(invoke).not.toHaveBeenCalledWith("open_link", expect.anything());
  fireEvent.click(screen.getByRole("button", { name: /在浏览器打开/ }));
  expect(invoke).toHaveBeenCalledWith("open_link", {
    target: "task",
    id: 123,
    generation: 1,
  });
});

it.each([false, true])(
  "移除工单行后，迟到的成功不能冒充当前页面的结果（已选列表 %s）",
  async (list) => {
    const complete = pendingWrite();
    const { unmount } = render(ticketView(list));
    fireEvent.click(screen.getByRole("button", { name: "复制工单链接" }));
    unmount();
    await act(async () => complete(true));
    expect(toast.success).not.toHaveBeenCalled();
  },
);

function referenceView(file = "示例.txt", hidden = false) {
  return (
    <TooltipProvider>
      <div hidden={hidden}>
        <ReferenceLink
          path={"C:\\示例\\" + file}
          state="file"
          refresh={vi.fn()}
        />
      </div>
    </TooltipProvider>
  );
}

it.each(["切换路径", "页面隐藏", "卸载", "原生成功后已卸载", "仍然可用"])(
  "路径写入期间%s，按当前引用决定是否重试和提示",
  async (change) => {
    const complete = pendingWrite();
    const { rerender, unmount } = render(referenceView());
    fireEvent.contextMenu(screen.getByRole("button", { name: "示例.txt" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复制路径" }));
    const path = "C:\\示例\\示例.txt";
    expect(invoke).toHaveBeenCalledWith("write_clipboard_text", { text: path });
    if (change === "切换路径") {
      rerender(referenceView("其他.txt"));
      rerender(referenceView());
    } else if (change === "页面隐藏") rerender(referenceView(undefined, true));
    else if (change.includes("卸载")) unmount();
    else rerender(referenceView());
    await act(async () => complete(change === "原生成功后已卸载"));
    if (change === "仍然可用") {
      expect(web.writeText).toHaveBeenCalledWith(path);
      expect(toast.success).toHaveBeenCalledWith("已复制路径");
    } else {
      expect(web.writeText).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    }
    expect(toast.error).not.toHaveBeenCalled();
  },
);

it("拒绝会被系统截断的正文和已经失效的请求，两种路径都不触发", async () => {
  await expect(writeClipboardText("前\0后")).rejects.toThrow();
  await expect(writeClipboardText("旧目录", () => false)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  expect(web.writeText).not.toHaveBeenCalled();
});

it("复制中拒绝重复点击或新正文，原生失败后来源已变化不再回退，释放锁后可重试", async () => {
  const complete = pendingWrite();
  let active = true;
  const first = writeClipboardText("旧目录", () => active);
  await expect(writeClipboardText("旧目录")).rejects.toThrow();
  await expect(writeClipboardText("新目录")).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
  active = false;
  complete(false);
  await expect(first).rejects.toThrow("内容已变化");
  expect(web.writeText).not.toHaveBeenCalled();
  await writeClipboardText("新目录");
  expect(invoke).toHaveBeenLastCalledWith("write_clipboard_text", {
    text: "新目录",
  });
});

/** 与工作台相同使用受控文本框，检查系统剪切后 input 事件是否同步给 React。 */
function Editor() {
  const [text, setText] = useState("前选中后");
  return (
    <TextMenu>
      <textarea
        aria-label="正文"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <output>{text}</output>
    </TextMenu>
  );
}

async function startEdit(action: "剪切" | "复制") {
  render(<Editor />);
  const field = screen.getByLabelText<HTMLTextAreaElement>("正文");
  field.focus();
  field.setSelectionRange(1, 3);
  fireEvent.contextMenu(field);
  fireEvent.click(
    await screen.findByRole("menuitem", { name: new RegExp(action) }),
  );
  return field;
}

it("右键复制只交给系统选区正文，原文与提示词历史不变", async () => {
  const field = await startEdit("复制");
  expect(invoke.mock.calls).toEqual([
    ["write_clipboard_text", { text: "选中" }],
  ]);
  expect(field.value).toBe("前选中后");
  expect(web.readText).not.toHaveBeenCalled();
});

it("剪切等待系统写入成功后才删除原选区并同步受控表单", async () => {
  const complete = pendingWrite();
  const field = await startEdit("剪切");
  expect(field.value).toBe("前选中后");
  expect(invoke).toHaveBeenCalledWith("write_clipboard_text", { text: "选中" });
  await act(async () => complete(true));
  expect(field.value).toBe("前后");
  expect(screen.getByText("前后", { selector: "output" })).toBeTruthy();
});

it("剪切的原生与兼容写入都失败时保留输入内容", async () => {
  invoke.mockRejectedValueOnce(Error("占用"));
  web.writeText.mockRejectedValueOnce(Error("无权限"));
  const field = await startEdit("剪切");
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(web.writeText).toHaveBeenCalledWith("选中");
  expect(field.value).toBe("前选中后");
});

it("剪切等待期间原页面关闭，原生失败后不能通过兼容路径写出旧选区", async () => {
  const complete = pendingWrite();
  const field = await startEdit("剪切");
  cleanup();
  await act(async () => complete(false));
  expect(web.writeText).not.toHaveBeenCalled();
  expect(field.value).toBe("前选中后");
});

it("菜单打开后普通输入切换成密码框，旧菜单不能另存当前值", async () => {
  const save = vi.fn();
  render(
    <TextMenu saveSelection={save}>
      <input aria-label="文本" defaultValue="旧文字" />
    </TextMenu>,
  );
  const field = screen.getByLabelText<HTMLInputElement>("文本");
  field.select();
  fireEvent.contextMenu(field);
  const action = await screen.findByRole("menuitem", { name: "保存为提示词" });
  field.type = "password";
  field.value = "新内容";
  fireEvent.click(action);
  expect(save).not.toHaveBeenCalled();
});

/** 菜单获取焦点后浏览器可能清除当前选区，此时复制仍以触发菜单的原始范围为准。 */
async function selectPageText() {
  render(
    <TextMenu>
      <p>示例段落</p>
    </TextMenu>,
  );
  const paragraph = screen.getByText("示例段落");
  const range = document.createRange();
  const selection = window.getSelection()!;
  range.selectNode(paragraph);
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.contextMenu(paragraph);
  const copy = await screen.findByRole("menuitem", { name: /复制/ });
  selection.removeAllRanges();
  fireEvent.click(copy);
  return paragraph;
}

it("菜单接管焦点后页面选区仍能复制，原有正文未变时允许回退", async () => {
  const complete = pendingWrite();
  await selectPageText();
  await act(async () => complete(false));
  expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
    text: "示例段落",
  });
  expect(web.writeText).toHaveBeenCalledWith("示例段落");
});

it("只选择段落中间几个字符时，右键另存只传递原始选区", async () => {
  const save = vi.fn();
  render(
    <TextMenu saveSelection={save}>
      <p className="preview-text">前选中后</p>
    </TextMenu>,
  );
  const paragraph = screen.getByText("前选中后");
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 1);
  range.setEnd(paragraph.firstChild!, 3);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.contextMenu(paragraph);
  const item = await screen.findByRole("menuitem", { name: "保存为快捷追问" });
  selection.removeAllRanges();
  fireEvent.click(item);
  expect(save.mock.calls).toEqual([["选中", true]]);
  expect(invoke).not.toHaveBeenCalled();
});

it.each(["页面隐藏", "正文更新"])(
  "选区复制期间%s，原生失败不再发送旧正文",
  async (change) => {
    const complete = pendingWrite();
    const paragraph = await selectPageText();
    if (change === "页面隐藏") paragraph.hidden = true;
    else paragraph.textContent = "替换后的内容";
    await act(async () => complete(false));
    expect(web.writeText).not.toHaveBeenCalled();
  },
);

it.each(["移动选区", "更改输入", "切换只读", "离开页面"])(
  "等待剪切时%s，不让旧结果误删文字",
  async (change) => {
    const complete = pendingWrite();
    const field = await startEdit("剪切");
    if (change === "移动选区") field.setSelectionRange(2, 4);
    if (change === "更改输入") {
      fireEvent.change(field, { target: { value: "前新文后" } });
      field.setSelectionRange(1, 3);
    }
    if (change === "切换只读") field.readOnly = true;
    if (change === "离开页面") cleanup();
    await act(async () => complete(true));
    expect(field.value).toBe(change === "更改输入" ? "前新文后" : "前选中后");
    expect(web.writeText).not.toHaveBeenCalled();
  },
);

it.each(["登录密码", "只读访问令牌"])(
  "%s 使用密码框，仅显示粘贴和全选，不提供复制、剪切或另存",
  async (label) => {
    const save = vi.fn();
    render(
      <TextMenu saveSelection={save}>
        <input type="password" aria-label={label} defaultValue="虚构输入" />
      </TextMenu>,
    );
    const field = screen.getByLabelText<HTMLInputElement>(label);
    field.focus();
    field.select();
    fireEvent.contextMenu(field);
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("粘贴"),
      expect.stringContaining("全选"),
    ]);
    expect(save).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(web.writeText).not.toHaveBeenCalled();
    expect(web.readText).not.toHaveBeenCalled();
  },
);
