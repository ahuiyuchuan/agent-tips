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
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Preview } from "../src/components/Composer";
import { TextMenu } from "../src/components/ui/context-menu";
import { inspectForCopy, useReferences } from "../src/hooks/useReferences";
import {
  ReferenceList,
  ReferenceLink,
  NoteField,
} from "../src/components/References";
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
  const row = screen.getByRole("button", { name: "复制工单链接 · 任务 #123" });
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
    fireEvent.click(
      screen.getByRole("button", { name: "复制工单链接 · 任务 #123" }),
    );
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
    fireEvent.click(
      screen.getByRole("button", { name: "复制工单链接 · 任务 #123" }),
    );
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

async function startEdit(action: "剪切" | "复制" | "粘贴") {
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

it("检查合并去重达到 256、超过一项、关闭一组后恢复，不发送超限批次", async () => {
  vi.useFakeTimers();
  try {
    const paths = Array.from(
      { length: 257 },
      (_, i) => "D:/合成/资料" + i + ".md",
    );
    invoke.mockImplementation(async (_, { paths }: { paths: string[] }) =>
      paths.map(() => "file"),
    );
    const a = renderHook(() => useReferences(paths.slice(0, 128)));
    const b = renderHook(
      (start) => useReferences(paths.slice(start, start + 129)),
      { initialProps: 127 },
    );
    await act(async () => vi.advanceTimersByTimeAsync(280).then(() => {}));
    expect(invoke.mock.calls[0][1].paths).toEqual(paths.slice(0, 256));
    expect(a.result.current.states.get(paths[0])).toBe("file");
    b.rerender(128);
    await act(async () => vi.advanceTimersByTimeAsync(280).then(() => {}));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(a.result.current.error).toMatch(/257.*256/);
    expect(b.result.current.limited).toBe(true);
    expect(a.result.current.states.has(paths[0])).toBe(false);
    b.rerender(127);
    await act(async () => vi.advanceTimersByTimeAsync(280).then(() => {}));
    expect(a.result.current.error).toBe("");
    expect(b.result.current.states.size).toBe(129);
    b.rerender(128);
    b.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(280).then(() => {}));
    expect(a.result.current.states.size).toBe(128);
    expect(invoke.mock.calls.at(-1)?.[1].paths).toEqual(paths.slice(0, 128));
  } finally {
    vi.useRealTimers();
  }
});

it("失败保留原因，原处重试去重，失效项主操作只重连同路径的两处引用", async () => {
  const text = "【D:/甲/任务.png】\n[示例](D:/甲/任务.png)\nD:/乙/任务.png";
  const change = vi.fn();
  invoke
    .mockRejectedValueOnce("磁盘暂时不可用")
    .mockResolvedValueOnce(["missing", "file"])
    .mockResolvedValueOnce([{ path: "D:/丙/任务.png", kind: "file" }]);
  render(
    <TooltipProvider>
      <ReferenceList text={text} change={change} />
    </TooltipProvider>,
  );
  expect(await screen.findByText(/磁盘暂时不可用/)).toBeTruthy();
  // 视觉上仅显示文件名，读屏和键盘操作必须分清不同目录里的两项。
  expect(
    screen.getByRole("button", { name: /任务.png.*第 1 项.*检查失败/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /任务.png.*第 2 项.*检查失败/ }),
  ).toBeTruthy();
  const refresh = screen.getByRole("button", { name: "检查文件状态" });
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  const item = await screen.findByRole("button", {
    name: /任务.png.*重新关联/,
  });
  expect(screen.queryByText(/磁盘暂时不可用/)).toBeNull();
  fireEvent.click(item);
  await waitFor(() =>
    expect(change).toHaveBeenCalledWith(
      "【D:/丙/任务.png】\n[示例](D:/丙/任务.png)\nD:/乙/任务.png",
    ),
  );
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "check_references",
    "check_references",
    "choose_materials",
  ]);
  expect(invoke.mock.calls[1][1].paths).toEqual([
    "D:/甲/任务.png",
    "D:/乙/任务.png",
  ]);
});

it("失效引用只读不尝试打开，重新选择期间移除引用使回执失效", async () => {
  const replace = vi.fn();
  const view = (editable: boolean) => (
    <TooltipProvider>
      <ReferenceLink
        path="D:/甲/同名"
        state="denied"
        replace={editable ? replace : undefined}
        refresh={vi.fn()}
      />
    </TooltipProvider>
  );
  const { rerender, unmount } = render(view(false));
  fireEvent.click(screen.getByRole("button"));
  expect(invoke).not.toHaveBeenCalled();
  expect(toast.info).toHaveBeenCalledWith(expect.stringMatching(/输入/));
  let resolve!: (value: { path: string; kind: string }[]) => void;
  invoke.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  rerender(view(true));
  fireEvent.click(screen.getByRole("button"));
  expect(invoke.mock.calls[0][0]).toBe("choose_materials");
  unmount();
  await act(async () => resolve([{ path: "D:/乙/同名", kind: "file" }]));
  expect(replace).not.toHaveBeenCalled();
});

it.each(["剪切", "粘贴"])(
  "异步%s仅修改原选区，下一栏能接着输入且滚动位置不变",
  async (action) => {
    let paste!: (value: string) => void;
    const complete = pendingWrite();
    web.readText.mockReturnValueOnce(
      new Promise<string>((done) => {
        paste = done;
      }),
    );
    render(
      <TextMenu>
        <textarea aria-label="上一栏" defaultValue="前选中后" />
        <textarea aria-label="下一栏" />
      </TextMenu>,
    );
    const first = screen.getByLabelText<HTMLTextAreaElement>("上一栏");
    const second = screen.getByLabelText<HTMLTextAreaElement>("下一栏");
    first.focus();
    first.setSelectionRange(1, 3);
    fireEvent.contextMenu(first);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: new RegExp(action) }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    second.focus();
    fireEvent.change(second, { target: { value: "已换字段" } });
    second.setSelectionRange(1, 2);
    second.scrollTop = 42;
    await act(async () => (action === "剪切" ? complete(true) : paste("填入")));
    expect(first.value).toBe(action === "剪切" ? "前后" : "前填入后");
    expect(document.activeElement).toBe(second);
    expect([
      second.selectionStart,
      second.selectionEnd,
      second.scrollTop,
    ]).toEqual([1, 2, 42]);
    second.setRangeText("新", 1, 2, "end");
    expect(second.value).toBe("已新字段");
    expect(invoke).toHaveBeenCalledTimes(action === "剪切" ? 1 : 0);
  },
);
it.each(["  ", " \n "])(
  "选区只有空白 %j，保留复制和剪切，不提供两个另存入口",
  async (text) => {
    const save = vi.fn();
    render(
      <TextMenu saveSelection={save}>
        <textarea aria-label="选区" defaultValue={text} />
      </TextMenu>,
    );
    const field = screen.getByLabelText<HTMLTextAreaElement>("选区");
    field.select();
    fireEvent.contextMenu(field);
    const copy = await screen.findByRole("menuitem", { name: /复制/ });
    expect(screen.getByRole("menuitem", { name: /剪切/ })).toBeTruthy();
    expect(screen.queryAllByRole("menuitem", { name: /保存为/ })).toHaveLength(
      0,
    );
    expect(screen.queryByRole("separator")).toBeNull();
    fireEvent.click(copy);
    expect(invoke).toHaveBeenCalledWith("write_clipboard_text", { text });
    expect(save).not.toHaveBeenCalled();
  },
);

it("本地资料支持菜单键，长按回车不能重复执行复制", async () => {
  render(referenceView());
  const link = screen.getByRole("button", { name: "示例.txt" });
  act(() => link.focus());
  fireEvent.keyDown(link, { key: "ContextMenu" });
  const command = await screen.findByRole("menuitem", { name: "复制路径" });
  act(() => command.focus());
  fireEvent.keyDown(command, { key: "Enter", repeat: true });
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.keyDown(command, { key: "Enter" });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(document.activeElement).toBe(link));
});

it.each([true, false])(
  "预览重查完成时，仅在焦点仍属此次操作（%s）才返回对应链接",
  async (stay) => {
    const path = "D:/样例/资料.md";
    invoke.mockRejectedValueOnce("模拟不可用").mockResolvedValueOnce(["file"]);
    render(
      <TooltipProvider>
        <Preview text={"【" + path + "】"} />
        <input aria-label="继续填写" />
      </TooltipProvider>,
    );
    const retry = await screen.findByRole("button", { name: "重新检查" });
    const next = screen.getByLabelText("继续填写");
    retry.focus();
    fireEvent.click(retry);
    if (!stay) next.focus();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "重新检查" })).toBeNull(),
    );
    expect(document.activeElement).toBe(
      stay ? screen.getByRole("button", { name: path }) : next,
    );
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "check_references",
      "check_references",
    ]);
  },
);

it("资料重连后键盘停在新引用，移除最后一项回对应输入", async () => {
  function Editor() {
    const [value, change] = useState("【D:/甲/例子.md】");
    return (
      <NoteField
        label="当前说明"
        value={value}
        change={change}
        placeholder="说明"
      />
    );
  }
  invoke.mockImplementation(async (cmd) =>
    cmd === "choose_materials"
      ? [{ kind: "file", path: "D:/乙/修改后.md" }]
      : ["file"],
  );
  render(
    <TooltipProvider>
      <Editor />
    </TooltipProvider>,
  );
  const open = async (prefix: RegExp) => {
    const item = screen.getByRole("button", { name: prefix });
    item.focus();
    fireEvent.keyDown(item, { key: "F10", shiftKey: true });
    return screen.findByRole("menu");
  };
  await open(/^例子.md/);
  fireEvent.click(screen.getByRole("menuitem", { name: "重新关联资料" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^修改后.md/ }),
    ),
  );
  const area = screen.getByLabelText("当前说明");
  expect(area).toHaveProperty("value", "【D:/乙/修改后.md】");
  await open(/^修改后.md/);
  fireEvent.click(screen.getByRole("menuitem", { name: "移除引用" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(area));
  expect(area).toHaveProperty("value", "");
});

it.each(["返回输入框", "已经切换字段"])(
  "插入资料后光标紧随选区替换内容，在浏览器绘制前处理且%s",
  async (mode) => {
    function Editor() {
      const [value, change] = useState("前文指定位置后文");
      return (
        <>
          <NoteField
            label="当前说明"
            value={value}
            change={change}
            placeholder="说明"
          />
          <input aria-label="后续输入" />
        </>
      );
    }
    // React 批处理与系统选择器的回执没有固定先后，不能假设下一帧一定已有新的 textarea 值。
    let receive!: (value: { kind: string; path: string }[]) => void;
    invoke.mockReturnValueOnce(
      new Promise((done) => {
        receive = done;
      }),
    );
    render(
      <TooltipProvider>
        <Editor />
      </TooltipProvider>,
    );
    const field = screen.getByLabelText<HTMLTextAreaElement>("当前说明");
    const next = screen.getByLabelText("后续输入");
    const trigger = screen.getByRole("button", { name: "选择本地资料" });
    field.focus();
    field.setSelectionRange(2, 6);
    trigger.focus();
    fireEvent.click(trigger);
    if (mode === "已经切换字段") next.focus();
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    try {
      await act(async () =>
        receive([
          { kind: "file", path: "D:/甲/同名.md" },
          { kind: "file", path: "D:/乙/同名.md" },
        ]),
      );
    } finally {
      frame.mockRestore();
    }
    expect(field.value).toBe("前文【D:/甲/同名.md】\n【D:/乙/同名.md】后文");
    expect([field.selectionStart, field.selectionEnd]).toEqual([
      field.value.length - 2,
      field.value.length - 2,
    ]);
    expect(document.activeElement).toBe(mode === "已经切换字段" ? next : field);
  },
);

/** 复制只使用一个字段，但同屏还在核实另一组路径。旧批次只能补全其余状态。 */
it.each([false, true])(
  "预览核实晚到，原批失败 %s 仍保住复制复核结果及相邻字段范围",
  async (failed) => {
    vi.useFakeTimers();
    try {
      const a = "D:/合成/甲.md",
        b = "D:/合成/乙.md";
      let end!: () => void;
      invoke
        .mockImplementationOnce(
          () =>
            new Promise<string[]>((resolve, reject) => {
              end = () =>
                failed ? reject("旧批次读失败") : resolve(["file", "folder"]);
            }),
        )
        .mockResolvedValueOnce(["missing"]);
      const left = renderHook(() => useReferences(a));
      const right = renderHook(() => useReferences(b));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(280);
      });
      await act(async () => {
        await inspectForCopy([a], () => true);
      });
      expect(left.result.current.states.get(a)).toBe("missing");
      expect(right.result.current.pending).toBe(true);
      await act(async () => end());
      expect(left.result.current.states.get(a)).toBe("missing");
      expect(left.result.current.error).toBe("");
      expect(right.result.current.error).toBe(failed ? "旧批次读失败" : "");
      expect(right.result.current.states.get(b)).toBe(
        failed ? undefined : "folder",
      );
      expect(invoke.mock.calls).toEqual([
        ["check_references", { paths: [a, b] }],
        ["check_references", { paths: [a] }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("过期复制复核只交给原调用者，不能发布到新一轮同路径检查", async () => {
  vi.useFakeTimers();
  try {
    const target = "D:/合成/同名.md";
    let complete!: (states: string[]) => void;
    invoke
      .mockResolvedValueOnce(["file"])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      )
      .mockResolvedValueOnce(["folder"])
      .mockResolvedValueOnce(["denied"]);
    const view = renderHook(() => useReferences(target));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(280);
    });
    const previous = inspectForCopy([target], () => true);
    act(() => view.result.current.refresh());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(280);
    });
    await act(async () => {
      complete(["missing"]);
      expect((await previous).states.get(target)).toBe("missing");
      expect(
        (await inspectForCopy([target], () => false)).states.get(target),
      ).toBe("denied");
    });
    expect(view.result.current.states.get(target)).toBe("folder");
    expect(invoke).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

/** 原生核实可以覆盖两栏，复制只检查本次一栏。两次失败的说明不能跨字段共用。 */
it("复制复核部分失败时相邻路径仍在等待，普通核实的错误不得覆盖复制端原因", async () => {
  vi.useFakeTimers();
  try {
    const a = "D:/合成/甲.md",
      b = "D:/合成/乙.md";
    let fail!: (why: string) => void;
    invoke
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      )
      .mockRejectedValueOnce("复制时无法核实甲")
      .mockResolvedValueOnce(["file", "folder"]);
    const first = renderHook(() => useReferences(a));
    const other = renderHook(() => useReferences(b));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(280);
    });
    await act(async () => {
      await expect(inspectForCopy([a], () => true)).rejects.toBe(
        "复制时无法核实甲",
      );
    });
    expect(first.result.current.error).toBe("复制时无法核实甲");
    expect(other.result.current.pending).toBe(true);
    expect(other.result.current.error).toBe("");
    await act(async () => fail("普通检查无法核实乙"));
    expect(first.result.current.error).toBe("复制时无法核实甲");
    expect(other.result.current.error).toBe("普通检查无法核实乙");
    act(() => other.result.current.refresh());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(280);
    });
    expect(first.result.current.error).toBe("");
    expect(other.result.current.error).toBe("");
    expect(first.result.current.states.get(a)).toBe("file");
    expect(other.result.current.states.get(b)).toBe("folder");
    expect(invoke).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["换路径", "已隐藏", "已卸载", "原处"])(
  "定位资料返回错误时按原入口决定是否刷新和提示 · %s",
  async (result) => {
    const refresh = vi.fn();
    const view = (path: string, hidden = false) => (
      <TooltipProvider>
        <div hidden={hidden}>
          <ReferenceLink path={path} state="file" refresh={refresh} />
        </div>
      </TooltipProvider>
    );
    let fail!: (reason: string) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const path = "D:/合成/甲.md";
    const { rerender, unmount } = render(view(path));
    const button = screen.getByRole("button", { name: "甲.md" });
    fireEvent.click(button);
    fireEvent.click(button);
    if (result === "换路径") rerender(view("D:/合成/乙.md"));
    if (result === "已隐藏") rerender(view(path, true));
    if (result === "已卸载") unmount();
    await act(async () => fail("定位失败"));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(result === "原处" ? 1 : 0);
    expect(toast.error).toHaveBeenCalledTimes(result === "原处" ? 1 : 0);
  },
);

/** 文件恢复到同一位置时更改的只有磁盘状态。重新关联不能改写输入文本或继续展示旧的失效结果。 */
it.each(["原路径", "取消", "选错类型"])(
  "重新关联资料选择%s时保留文本并按需核实",
  async (result) => {
    const path = "D:/合成/原文件.md";
    const refresh = vi.fn(),
      replace = vi.fn();
    invoke.mockResolvedValueOnce(
      result === "取消"
        ? []
        : [{ path, kind: result === "选错类型" ? "folder" : "file" }],
    );
    render(
      <TooltipProvider>
        <ReferenceLink
          state="missing"
          path={path}
          kind="file"
          refresh={refresh}
          replace={replace}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /重新关联资料/ }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("choose_materials", {
        multiple: false,
        kind: "file",
      }),
    );
    expect(refresh).toHaveBeenCalledTimes(result === "原路径" ? 1 : 0);
    expect(replace).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(result === "选错类型" ? 1 : 0);
  },
);

/** 使用模拟读取，不接触系统剪贴板。原编辑对象失效后不能将回执应用于另一层，也不在新层提示旧错误。 */
it.each([
  "原处",
  "改输入",
  "移动选区",
  "只读",
  "隐藏",
  "关闭",
  "超长",
  "拒绝",
  "新层",
  "新层空值",
])("粘贴等待读取后%s，仅在原字段仍可编辑时覆盖原选区", async (mode) => {
  let done!: (text: string) => void;
  let reject!: () => void;
  web.readText.mockImplementationOnce(
    () =>
      new Promise<string>((success, failure) => {
        done = success;
        reject = () => failure(Error("合成剪贴板拒绝"));
      }),
  );
  const field = await startEdit("粘贴");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  if (mode === "改输入") {
    fireEvent.change(field, { target: { value: "前替换后" } });
    field.setSelectionRange(1, 3);
  }
  if (mode === "移动选区") field.setSelectionRange(2, 4);
  if (mode === "只读") field.readOnly = true;
  if (mode === "隐藏") field.hidden = true;
  if (mode === "关闭") cleanup();
  if (mode === "超长") field.maxLength = 4;
  if (mode.startsWith("新层"))
    render(
      <div role="dialog" data-state="open">
        <input aria-label="另一个窗口" autoFocus />
      </div>,
    );
  await act(async () => {
    if (mode === "拒绝") reject();
    else done(mode === "新层空值" ? "" : "替换内容");
  });
  expect(web.readText).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  expect(field.value).toBe(
    mode === "原处"
      ? "前替换内容后"
      : mode === "改输入"
        ? "前替换后"
        : "前选中后",
  );
  if (mode === "原处") {
    expect(
      screen.getByText("前替换内容后", { selector: "output" }),
    ).toBeTruthy();
    expect(field.selectionStart).toBe(5);
  }
  if (mode === "拒绝" || mode === "超长")
    expect(toast.error).toHaveBeenCalledTimes(1);
  if (mode.startsWith("新层"))
    expect(document.activeElement).toBe(screen.getByLabelText("另一个窗口"));
  if (["隐藏", "关闭", "新层", "新层空值"].includes(mode)) {
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  }
});
it("剪切已写入而选区已变，说明只完成复制，保留原文与新选区", async () => {
  const complete = pendingWrite();
  const field = await startEdit("剪切");
  field.setSelectionRange(0, 1);
  await act(async () => complete(true));
  expect(invoke.mock.calls).toEqual([
    ["write_clipboard_text", { text: "选中" }],
  ]);
  expect(web.writeText).not.toHaveBeenCalled();
  expect(field.value).toBe("前选中后");
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 1]);
  expect(toast.info).toHaveBeenCalledWith(
    expect.stringMatching(/已复制.*未剪切/),
  );
});
/** 保留编辑器接收到的有效缩进，空格与无选区只影响另存，不削弱标准选区操作。 */
it.each([true, false])(
  "带缩进的选区另存时保留原文和目标，快捷追问 %s",
  async (shortcut) => {
    const save = vi.fn(),
      body = "  原样缩进\n  第二行  ";
    render(
      <TextMenu saveSelection={save}>
        <textarea
          aria-label="正文"
          defaultValue={"前" + body + "后"}
          readOnly
        />
      </TextMenu>,
    );
    const field = screen.getByLabelText<HTMLTextAreaElement>("正文");
    field.focus();
    fireEvent.keyDown(field, { key: "F10", shiftKey: true });
    expect(
      await screen.findByRole("menuitem", { name: /复制/ }),
    ).toHaveProperty("ariaDisabled", "true");
    expect(screen.queryByRole("menuitem", { name: /保存为/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    field.setSelectionRange(1, 1 + body.length);
    fireEvent.contextMenu(field);
    const item = await screen.findByRole("menuitem", {
      name: shortcut ? "保存为快捷追问" : "保存为提示词",
    });
    expect(screen.queryByRole("menuitem", { name: /剪切|粘贴/ })).toBeNull();
    fireEvent.click(item);
    expect(save).toHaveBeenCalledExactlyOnceWith(body, shortcut);
    expect(invoke).not.toHaveBeenCalled();
  },
);

/** 长度约束在等待期间收紧时只拦截新增内容，剪切应允许用户逐步缩短已有长文。 */
it("已复制的选区可从超长原文移除，不能因新的长度上限误报未剪切", async () => {
  const complete = pendingWrite();
  const field = await startEdit("剪切");
  field.maxLength = 1;
  await act(async () => complete(true));
  expect(field.value).toBe("前后");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
});
