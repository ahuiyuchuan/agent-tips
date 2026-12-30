// @vitest-environment jsdom
/**
 * 公共控件回归。只替代 jsdom 不提供的布局观察，焦点、Portal、菜单和弹窗使用真实组件。
 * @author ahui
 */
import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { Copy, Pencil, Star, Trash2 } from "lucide-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Actions, Modal } from "../src/components/ui";
import { HoverTip, IconButton } from "../src/components/ui/HoverTip";
import { HelpTip } from "../src/components/ui/HelpTip";
import { SearchInput } from "../src/components/ui/search-input";
import { PageTabs } from "../src/components/ui/page-tabs";
import { SegmentedControl } from "../src/components/ui/segmented-control";
import { defaults } from "../src/data/defaults";
import { previewText } from "../src/lib/privacy";

beforeEach(() => {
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });
const tip = () => screen.queryByRole("tooltip")?.textContent;

/** jsdom 不执行 Tab 默认焦点移动，按浏览器真实顺序触发焦点和松键。 */
function tabTo(element: HTMLElement) {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab" });
  act(() => element.focus());
  fireEvent.keyUp(element, { key: "Tab" });
}

it("逐个经过行内图标、更多操作和搜索清空按钮，提示与名称匹配且不叠加原生 title", async () => {
  render(
    <TooltipProvider delayDuration={0}>
      <IconButton title="编辑提示词">
        <Pencil />
      </IconButton>
      <IconButton title="复制原文，保留变量占位符">
        <Copy />
      </IconButton>
      <IconButton title="删除提示词">
        <Trash2 />
      </IconButton>
      <Actions name="示例" items={[["编辑提示词", Pencil, vi.fn()]]} />
      <SearchInput value="测试" placeholder="搜索" onChange={vi.fn()} />
    </TooltipProvider>,
  );
  const targets = screen.getAllByRole("button");
  expect(targets.length).toBe(5);
  for (const target of targets) {
    const name = target.getAttribute("aria-label");
    expect(name).toBeTruthy();
    expect(target.hasAttribute("title")).toBe(false);
    fireEvent.pointerMove(target, { pointerType: "mouse" });
    await waitFor(() =>
      expect(tip()).toBe(name === "示例的更多操作" ? "更多操作" : name),
    );
    fireEvent.pointerLeave(target);
    expect(tip()).toBeUndefined();
  }
});

it("鼠标不动时用键盘打开弹窗或切换常驻页面，原按钮的浮层不会留在前景", async () => {
  const page = (hidden: boolean, modal: boolean) => (
    <TooltipProvider>
      <div hidden={hidden}>
        <IconButton title="编辑">
          <Pencil />
        </IconButton>
      </div>
      {modal && (
        <Modal title="选择" close={vi.fn()}>
          <input />
        </Modal>
      )}
    </TooltipProvider>
  );
  const { rerender } = render(page(false, false));
  const edit = button("编辑");
  fireEvent.pointerMove(edit, { pointerType: "mouse" });
  await screen.findByRole("tooltip");
  rerender(page(true, false));
  expect(document.querySelector(".hover-tip")).toBeNull();
  rerender(page(false, false));
  fireEvent.pointerLeave(edit);
  fireEvent.pointerMove(edit, { pointerType: "mouse" });
  await screen.findByRole("tooltip");
  rerender(page(false, true));
  expect(document.querySelector(".hover-tip")).toBeNull();
});

it("导航键聚焦可阅读，自动回焦不误开；切换收藏和展开状态同步更新提示", () => {
  const row = (star: boolean) => (
    <TooltipProvider>
      <IconButton title={star ? "取消收藏" : "添加到收藏"} aria-expanded={star}>
        <Star />
      </IconButton>
    </TooltipProvider>
  );
  const { rerender, unmount } = render(row(false));
  const target = button("添加到收藏");
  act(() => target.focus());
  expect(tip()).toBeUndefined();
  act(() => target.blur());
  tabTo(target);
  expect(tip()).toBe("添加到收藏");
  rerender(row(true));
  expect(tip()).toBe("取消收藏");
  expect(button("取消收藏")).toBe(target);
  unmount();
  expect(tip()).toBeUndefined();
});

it("禁用原因可通过鼠标和键盘阅读，按钮本身不可点击或触发表单，空文案不渲染气泡", async () => {
  const actOn = vi.fn();
  render(
    <TooltipProvider>
      <form onSubmit={actOn}>
        <IconButton
          disabled
          title="保存"
          disabledHint="请先选择提示词"
          onClick={actOn}
        >
          <Star />
        </IconButton>
        <HoverTip content="">
          <button type="button">取消</button>
        </HoverTip>
      </form>
    </TooltipProvider>,
  );
  const target = button("保存") as HTMLButtonElement;
  expect(target.disabled).toBe(true);
  fireEvent.pointerMove(target, { pointerType: "mouse" });
  await waitFor(() => expect(tip()).toBe("请先选择提示词"));
  fireEvent.pointerLeave(target);
  const description = screen.getByRole("note", {
    name: "暂不可用，请先选择提示词",
  });
  tabTo(description);
  expect(tip()).toBe("请先选择提示词");
  target.click();
  fireEvent.keyDown(description, { key: "Enter" });
  expect(actOn).not.toHaveBeenCalled();
  tabTo(button("取消"));
  expect(tip()).toBeUndefined();
});

it("定位后还未收到 animationstart 就切换行，整层立即退出，往返不叠加", () => {
  vi.useFakeTimers();
  // jsdom 不绘制动画。只模拟定位前后同一个计算样式对象的变化，保留真实的
  // Radix Presence 和 React 卸载流程。这里故意不派发 animationstart 或 animationend。
  let positioned = false;
  const compute = window.getComputedStyle.bind(window);
  const style = vi
    .spyOn(window, "getComputedStyle")
    .mockImplementation((el) => {
      const result = compute(el);
      if (el.classList.contains("hover-tip"))
        Object.defineProperty(result, "animationName", {
          configurable: true,
          get: () => (positioned ? "tip-in" : "none"),
        });
      return result;
    });
  try {
    const labels = [
      "更多操作",
      "仅预览当前记录的长摘要".repeat(5),
      "管理快捷追问",
    ];
    render(
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        {labels.map((label) => (
          <HoverTip key={label} content={() => label}>
            <button>{label}</button>
          </HoverTip>
        ))}
      </TooltipProvider>,
    );
    const triggers = screen.getAllByRole("button");
    for (const index of [0, 1, 2, 1, 0, 0]) {
      positioned = false;
      fireEvent.pointerMove(triggers[index], { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(1);
      });
      positioned = true;
      expect(tip()).toBe(labels[index]);
      fireEvent.pointerLeave(triggers[index]);
      expect(document.querySelector(".hover-tip")).toBeNull();
      expect(
        document.querySelector("[data-radix-popper-content-wrapper]"),
      ).toBeNull();
    }
  } finally {
    style.mockRestore();
  }
});

it("从即时动作划过延迟摘要，不提前计算，移走或卸载后不补弹", () => {
  vi.useFakeTimers();
  const summary = vi.fn(() => "仅停留后阅读");
  const { unmount } = render(
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <IconButton title="管理">
        <Pencil />
      </IconButton>
      <HoverTip content={summary} delay={300}>
        <button>摘要</button>
      </HoverTip>
    </TooltipProvider>,
  );
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const action = button("管理");
  const row = button("摘要");
  fireEvent.pointerMove(action);
  advance(1);
  expect(tip()).toBe("管理");
  fireEvent.pointerLeave(action);
  fireEvent.pointerMove(row);
  advance(299);
  expect(summary).not.toHaveBeenCalled();
  fireEvent.pointerLeave(row);
  advance(301);
  expect(tip()).toBeUndefined();
  fireEvent.pointerMove(row);
  advance(300);
  expect(tip()).toBe("仅停留后阅读");
  fireEvent.pointerLeave(row);
  summary.mockClear();
  fireEvent.pointerMove(row);
  unmount();
  advance(301);
  expect(summary).not.toHaveBeenCalled();
  expect(tip()).toBeUndefined();
});

it("固定说明所在页隐藏后立即清理，隐藏期间取消尚未触发的悬停", () => {
  vi.useFakeTimers();
  const page = (hidden: boolean) => (
    <section hidden={hidden}>
      <HelpTip title="预览规则">只在当前页面内阅读。</HelpTip>
    </section>
  );
  const { rerender } = render(page(false));
  const trigger = button("预览规则");
  fireEvent.click(trigger);
  expect(tip()).toContain("预览规则");
  rerender(page(true));
  expect(tip()).toBeUndefined();
  rerender(page(false));
  fireEvent.pointerEnter(trigger);
  rerender(page(true));
  rerender(page(false));
  act(() => {
    vi.advanceTimersByTime(350);
  });
  expect(tip()).toBeUndefined();
});

it("空白说明不创建气泡，动态文案失效后没有残留或多余的键盘入口", () => {
  const row = (value: string) => (
    <TooltipProvider>
      <HoverTip content={() => value}>
        <button>摘要</button>
      </HoverTip>
      <HoverTip content={" \t\n"}>
        <button disabled>禁用</button>
      </HoverTip>
    </TooltipProvider>
  );
  const { rerender } = render(row("完整名称"));
  tabTo(button("摘要"));
  expect(tip()).toBe("完整名称");
  rerender(row(" \n "));
  expect(document.querySelector(".hover-tip,.disabled-tip")).toBeNull();
  rerender(row("来自不同来源"));
  expect(tip()).toBeUndefined();
});

it("仅在文字确实截断时按需计算摘要", () => {
  const summary = vi.fn(() => "完整名称");
  render(
    <TooltipProvider>
      <HoverTip content={summary} overflowOnly>
        <button type="button">
          <span data-clip>名称</span>
        </button>
      </HoverTip>
    </TooltipProvider>,
  );
  const target = button("名称");
  tabTo(target);
  expect(summary).not.toHaveBeenCalled();
  act(() => target.blur());
  Object.defineProperty(target.firstChild, "scrollWidth", { value: 100 });
  tabTo(target);
  expect(tip()).toBe("完整名称");
});

it("悬浮摘要不展开敏感文字，禁用说明和状态变化也使用当前的安全文案", () => {
  const row = (content: string, disabled = false) => (
    <TooltipProvider>
      <HoverTip content={content}>
        <button type="button" disabled={disabled}>
          检查
        </button>
      </HoverTip>
    </TooltipProvider>
  );
  const { rerender } = render(row("查看详情"));
  tabTo(button("检查"));
  expect(tip()).toBe("查看详情");
  for (const example of [
    "登录账号：示例",
    "密码=示例",
    "授权提示\nAuthorization: 示例",
    "https://example.invalid/read?ref=example",
    "http://192.168.1.2/catalog.json",
    "D:\\Example\\notes.txt",
    "\\\\example\\team\\notes.txt",
    "/home/example/notes.txt",
  ]) {
    rerender(row(example));
    expect(tip()).toBe("内容可能包含敏感信息，已隐藏预览");
  }
  rerender(row("请先填写账号和密码"));
  expect(tip()).toBe("请先填写账号和密码");
  rerender(row("密码=示例", true));
  expect(screen.getByRole("note").getAttribute("aria-label")).not.toContain(
    "示例",
  );
  for (const text of [
    "查看只读访问令牌的申请方式",
    "https://example.invalid/docs",
    ...defaults.prompts.map((item) => item.name + "\n" + item.body),
  ])
    expect(previewText(text)).toBe(text);
});

it("禁用和恢复不重建按钮，切换到无提示状态会卸载原来的阅读入口", () => {
  const content = (disabled: boolean) => (
    <TooltipProvider>
      <HoverTip content={disabled ? "请先补充必填项" : ""}>
        <button type="button" disabled={disabled}>
          复制结果
        </button>
      </HoverTip>
    </TooltipProvider>
  );
  const { rerender } = render(content(false));
  const target = button("复制结果");
  rerender(content(true));
  expect(button("复制结果")).toBe(target);
  tabTo(screen.getByRole("note", { name: "暂不可用，请先补充必填项" }));
  expect(tip()).toBe("请先补充必填项");
  rerender(content(false));
  expect(button("复制结果")).toBe(target);
  expect(tip()).toBeUndefined();
  rerender(content(true));
  expect(tip()).toBeUndefined();
});

it("从问号直接移至相邻按钮立即换成短提示，已固定的说明只由明确操作关闭", () => {
  vi.useFakeTimers();
  render(
    <TooltipProvider>
      <HelpTip title="保存规则">保存一份可单独编辑的副本。</HelpTip>
      <IconButton title="编辑提示词">
        <Pencil />
      </IconButton>
    </TooltipProvider>,
  );
  const card = button("保存规则");
  const edit = button("编辑提示词");
  fireEvent.pointerEnter(card, { pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(300);
  });
  expect(tip()).toContain("保存规则");
  fireEvent.pointerLeave(card);
  fireEvent.pointerMove(edit, { pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(tip()).toBe("编辑提示词");
  fireEvent.pointerLeave(edit);
  fireEvent.click(card);
  fireEvent.pointerMove(edit, { pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(300);
  });
  expect(tip()).toContain("保存规则");
  fireEvent.click(card);
  expect(tip()).toBeUndefined();
});

it("说明卡悬停 300ms、移开 200ms，移入卡片可继续阅读，卸载取消未完成的打开", () => {
  vi.useFakeTimers();
  const { unmount } = render(
    <HelpTip title="试填规则">不会修改工作台。</HelpTip>,
  );
  const target = button("试填规则");
  const tick = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  fireEvent.pointerEnter(target, { pointerType: "mouse" });
  tick(299);
  expect(tip()).toBeUndefined();
  tick(1);
  const card = screen.getByRole("tooltip");
  expect(card.textContent).toBe("试填规则不会修改工作台。");
  expect(card.querySelector("button,a,input")).toBeNull();
  fireEvent.pointerLeave(target);
  tick(199);
  fireEvent.pointerEnter(card);
  tick(300);
  expect(card.isConnected).toBe(true);
  fireEvent.pointerLeave(card);
  tick(200);
  expect(tip()).toBeUndefined();
  fireEvent.pointerEnter(target, { pointerType: "mouse" });
  unmount();
  tick(300);
  expect(tip()).toBeUndefined();
});

it("说明卡点击固定、不提交表单也不抢输入焦点，支持外部关闭及键盘逐层 Esc", async () => {
  const submit = vi.fn();
  const close = vi.fn();
  render(
    <TooltipProvider>
      <Modal title="编辑" close={close}>
        <form onSubmit={submit}>
          <input type="file" hidden />
          <textarea aria-label="正文" />
          <HelpTip title="变量">填写后复制。</HelpTip>
        </form>
      </Modal>
    </TooltipProvider>,
  );
  const field = screen.getByLabelText("正文");
  const target = button("变量");
  expect(document.activeElement).toBe(field);
  expect(fireEvent.mouseDown(target)).toBe(false);
  fireEvent.click(target);
  fireEvent.pointerLeave(target);
  expect(screen.getByRole("tooltip").dataset.pinned).toBe("true");
  expect(document.activeElement).toBe(field);
  expect(submit).not.toHaveBeenCalled();
  // 等待 Radix 完成外部点击监听，再在当前弹窗内部点击其他控件。
  await waitFor(() => {
    fireEvent.pointerDown(field);
    expect(tip()).toBeUndefined();
  });
  act(() => target.focus());
  expect(tip()).toBeUndefined();
  act(() => field.focus());
  tabTo(target);
  expect(tip()).toContain("填写后复制");
  fireEvent.keyDown(target, { key: "Escape", shiftKey: true });
  expect(tip()).toContain("填写后复制");
  fireEvent.keyDown(target, { key: "Escape" });
  expect(tip()).toBeUndefined();
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(target, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("菜单打开时关闭提示，Esc 回焦不再弹出；菜单项打开确认后回到有效触发器", async () => {
  function Row() {
    const [confirm, setConfirm] = useState(false);
    return (
      <TooltipProvider>
        <Actions
          name="示例"
          items={[["删除", Trash2, () => setConfirm(true)]]}
        />
        {confirm && (
          <Modal title="删除提示词？" close={() => setConfirm(false)}>
            <button data-initial-focus onClick={() => setConfirm(false)}>
              取消
            </button>
          </Modal>
        )}
      </TooltipProvider>
    );
  }
  render(<Row />);
  const trigger = button("示例的更多操作");
  tabTo(trigger);
  expect(tip()).toBe("更多操作");
  fireEvent.keyDown(trigger, { key: "Enter" });
  const first = await screen.findByRole("menuitem");
  expect(tip()).toBeUndefined();
  for (const patch of [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { altKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { metaKey: true },
  ]) {
    fireEvent.keyDown(first, { key: "Escape", ...patch });
    expect(screen.getByRole("menuitem")).toBe(first);
  }
  fireEvent.keyDown(first, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(tip()).toBeUndefined();
  fireEvent.keyDown(trigger, { key: "Enter" });
  const second = await screen.findByRole("menuitem");
  act(() => second.focus());
  fireEvent.click(second);
  expect(document.activeElement).toBe(button("取消"));
  fireEvent.click(button("取消"));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(tip()).toBeUndefined();
});

it("搜索框选字不提交，Esc 先清空，再交给弹窗；清空图标将焦点还给输入框", () => {
  const key = vi.fn();
  const clear = vi.fn();
  const close = vi.fn();
  const renderSearch = (value: string) => (
    <TooltipProvider>
      <Modal title="选择" close={close}>
        <SearchInput
          placeholder="搜索"
          value={value}
          onKeyDown={key}
          onChange={clear}
        />
      </Modal>
    </TooltipProvider>
  );
  const { rerender } = render(renderSearch("草稿"));
  const input = screen.getByLabelText("搜索");
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  expect(key).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(input, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(clear).toHaveBeenCalledWith("");
  expect(close).not.toHaveBeenCalled();
  tabTo(button("清空搜索内容"));
  fireEvent.click(button("清空搜索内容"));
  expect(document.activeElement).toBe(input);
  rerender(renderSearch(""));
  fireEvent.keyDown(input, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("页签与分段各自具有正确语义，键盘跳过禁用项和附加按钮，不重置边界选择", () => {
  const items = [
    { value: "local", label: "本地" },
    { value: "blocked", label: "暂不可用", disabled: true },
    { value: "online", label: "在线" },
  ];
  const change = vi.fn();
  const repeat = vi.fn();
  const { rerender } = render(
    <PageTabs
      tabPrefix="library"
      label="视图"
      value="local"
      items={items}
      onValueChange={change}
    />,
  );
  const tabs = screen.getAllByRole("tab");
  expect(tabs.map((item) => item.tabIndex)).toEqual([0, -1, -1]);
  expect(tabs[0].getAttribute("aria-controls")).toBe("library-panel-local");
  expect(tabs[0].getAttribute("aria-pressed")).toBeNull();
  fireEvent.keyDown(tabs[0], { key: "ArrowRight", isComposing: true });
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(change).toHaveBeenCalledWith("online");
  expect(document.activeElement).toBe(tabs[2]);
  const underline = screen.getByRole("tablist").firstElementChild;
  rerender(
    <PageTabs
      tabPrefix="library"
      label="视图"
      value="online"
      items={items}
      onValueChange={change}
    />,
  );
  expect(screen.getByRole("tablist").firstElementChild).toBe(underline);
  fireEvent.keyDown(tabs[2], { key: "Home" });
  expect(document.activeElement).toBe(tabs[0]);
  rerender(
    <SegmentedControl
      label="筛选"
      value="local"
      items={items}
      onValueChange={change}
      onRepeat={repeat}
    >
      <button>其他</button>
    </SegmentedControl>,
  );
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(button("本地").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(button("本地"), { key: "Home" });
  expect(repeat).not.toHaveBeenCalled();
  fireEvent.keyDown(button("本地"), { key: "End" });
  expect(document.activeElement).toBe(button("在线"));
  fireEvent.keyDown(button("在线"), { key: "ArrowLeft" });
  expect(document.activeElement).toBe(button("本地"));
});

it("长分段只在组内显露切换后的项，短组不带动外层滚动", () => {
  const items = ["开发", "暂不可用", "收尾"].map((value) => ({
    value,
    label: value,
    disabled: value === "暂不可用",
  }));
  const Example = () => {
    const [value, set] = useState("开发");
    return (
      <div data-testid="outer">
        <SegmentedControl
          label="阶段"
          items={items}
          value={value}
          onValueChange={set}
        />
      </div>
    );
  };
  render(<Example />);
  const list = screen.getByRole("group", { name: "阶段" });
  const outer = screen.getByTestId("outer");
  outer.scrollTop = 40;
  Object.defineProperties(list, {
    clientHeight: { value: 60 },
    scrollHeight: { value: 220 },
    clientWidth: { value: 200 },
    scrollWidth: { value: 200 },
  });
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 200, 60),
  );
  vi.spyOn(button("收尾"), "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 280, 200, 30),
  );
  vi.spyOn(button("开发"), "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 100 - list.scrollTop, 200, 30),
  );
  fireEvent.keyDown(button("开发"), { key: "End" });
  expect(list.scrollTop).toBe(150);
  expect(document.activeElement).toBe(button("收尾"));
  fireEvent.keyDown(button("收尾"), { key: "Home" });
  expect(list.scrollTop).toBe(0);
  expect(outer.scrollTop).toBe(40);
});

it("已经展开的更多菜单也遵守刷新期间的禁用状态，恢复后只能执行当前可用项", async () => {
  const run = vi.fn();
  const view = (disabled: boolean) => (
    <TooltipProvider>
      <Actions
        name="数据副本"
        disabled={disabled}
        items={[
          ["修改名称", Pencil, run],
          ["删除不可用", Trash2, run, "disabled"],
        ]}
      />
    </TooltipProvider>
  );
  const { rerender } = render(view(false));
  const trigger = button("数据副本的更多操作");
  tabTo(trigger);
  fireEvent.keyDown(trigger, { key: "Enter" });
  const before = await screen.findByRole("menuitem", { name: "修改名称" });
  rerender(view(true));
  // 操作员正在浏览时可能发生自动备份或来源刷新，原入口失效后鼠标和键盘都不能再提交。
  expect(before.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(before, { key: "Enter" });
  fireEvent.click(before);
  expect(run).not.toHaveBeenCalled();
  rerender(view(false));
  expect(
    screen
      .getByRole("menuitem", { name: "删除不可用" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("menuitem", { name: "修改名称" }));
  expect(run).toHaveBeenCalledTimes(1);
});

/** Radix 在卸载后才请求回焦。上一窗口的回调可能刚好落在新窗口的子层正在退出时。 */
it("旧弹窗迟到的回焦不能把新窗口的输入焦点拉回标题", async () => {
  const previous = render(
    <TooltipProvider>
      <Modal title="前一窗口" close={vi.fn()}>
        <p>上一条</p>
      </Modal>
    </TooltipProvider>,
  );
  previous.unmount();
  function Next() {
    const [check, setCheck] = useState(false);
    return (
      <Modal title="后一窗口" close={vi.fn()}>
        <input
          aria-label="阶段名称"
          onKeyDown={(event) => {
            if (event.key === "Enter") setCheck(true);
          }}
        />
        {check && (
          <Modal
            title="放弃编辑"
            confirmation="danger"
            close={() => setCheck(false)}
          >
            <button data-initial-focus>继续编辑</button>
          </Modal>
        )}
      </Modal>
    );
  }
  render(
    <TooltipProvider>
      <Next />
    </TooltipProvider>,
  );
  const field = screen.getByLabelText("阶段名称");
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(document.activeElement).toBe(button("继续编辑"));
  fireEvent.keyDown(button("继续编辑"), { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(field));
});
