// @vitest-environment jsdom
/**
 * 主窗口的非业务状态不随切页重建。用可控 IPC 验证冷启动顺序、手动接管、重置失效和缩放合并，
 * 不接触 Windows 启动登记、本机数据库、系统剪贴板或真实网络。
 * @author ahui
 */
import { StrictMode } from "react";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import {
  act,
  waitFor,
  renderHook,
  render,
  screen,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { toast } from "sonner";
import { invoke } from "@tauri-apps/api/core";
import { useUpdates } from "../src/hooks/useUpdates";
import { useDesktopKeys } from "../src/hooks/useDesktopKeys";
import {
  diagnostic,
  FrontendErrorBoundary,
  RecoveryScreen,
} from "../src/components/FrontendErrorBoundary";
import { since, WhatsNewDialog } from "../src/components/WhatsNewDialog";
import {
  changeInterface,
  initialPage,
  readPreferences,
  rememberPage,
  resetInterface,
  revealWindow,
  zoomTo,
  stepZoom,
} from "../src/lib/interfacePrefs";
import { InterfaceRows } from "../src/components/settings/InterfaceRows";
import { loadLibrary } from "../src/lib/api";
import { version } from "../package.json";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
vi.mock("sonner", () => ({
  toast: { dismiss: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
const ipc = vi.mocked(invoke);
const newer = {
  version: "1.2.3",
  tag: "v1.2.3",
  newer: true,
  notes: "",
  published: "",
};
function pending() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  ipc.mockReset().mockResolvedValue(true);
  localStorage.clear();
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  ipc.mockReset().mockResolvedValue(true);
  await resetInterface();
  localStorage.clear();
});

it("等主库就绪后延迟一秒，严格模式、手动接管及重复点击共用一次请求", async () => {
  vi.useFakeTimers();
  const request = pending();
  ipc.mockReturnValueOnce(request.promise);
  const { result, rerender } = renderHook(
    (ready: boolean) => useUpdates(ready),
    { initialProps: false, wrapper: StrictMode },
  );
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(ipc).not.toHaveBeenCalled();
  rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(999));
  expect(result.current.busy).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(result.current.busy).toBe(true);
  expect(result.current.manual).toBe(false);
  act(() => {
    result.current.checkWithFeedback();
    result.current.checkWithFeedback();
  });
  expect(result.current.manual).toBe(true);
  await act(async () => request.resolve(newer));
  expect(result.current.release).toEqual(newer);
  expect(ipc.mock.calls).toEqual([["check_update"]]);
  expect(toast.info).toHaveBeenCalledTimes(1);
  expect(toast.warning).not.toHaveBeenCalled();
});

it.each(["false", "broken"])(
  "旧的启动检查偏好为 %s 时仍按固定默认行为检查，手动检查仍有结果",
  async (flag) => {
    vi.useFakeTimers();
    localStorage.setItem("agent-tips.update.on-start", flag);
    ipc.mockResolvedValue(null);
    const { result, rerender } = renderHook(
      (ready: boolean) => useUpdates(ready),
      { initialProps: true },
    );
    rerender(false);
    rerender(true);
    await act(() => vi.runAllTimersAsync());
    expect(ipc).toHaveBeenCalledWith("check_update");
    await act(() => result.current.check());
    expect(result.current.release).toBeNull();
  },
);

it("重置不接纳旧响应，随后手动检查等待旧请求结束再单独执行", async () => {
  vi.useFakeTimers();
  const request = pending(),
    next = pending();
  ipc.mockReturnValueOnce(request.promise).mockReturnValueOnce(next.promise);
  const { result } = renderHook(() => useUpdates(true));
  await act(() => vi.advanceTimersByTimeAsync(1001));
  act(() => result.current.reset());
  expect(result.current.busy).toBe(false);
  act(() => {
    void result.current.check();
    void result.current.check();
  });
  expect(ipc).toHaveBeenCalledTimes(1);
  await act(async () => request.resolve(newer));
  expect(result.current.release).toBeUndefined();
  expect(ipc).toHaveBeenCalledTimes(2);
  await act(async () => next.resolve(null));
  expect(result.current.release).toBeNull();
  expect(result.current.busy).toBe(false);
});

it("启动失败显示提醒，手动失败保留上次有效版本且不泄露异常", async () => {
  vi.useFakeTimers();
  ipc
    .mockRejectedValueOnce("请求超时")
    .mockResolvedValueOnce(newer)
    .mockRejectedValueOnce(Error("内部资料"));
  const { result, rerender, unmount } = renderHook(() => useUpdates(true));
  await act(() => vi.runAllTimersAsync());
  rerender();
  await act(() => vi.runAllTimersAsync());
  expect(toast.warning).toHaveBeenCalledTimes(1);
  await act(() => result.current.check());
  await act(() => result.current.check());
  expect(result.current.release).toEqual(newer);
  expect(result.current.error).toBe("检查更新失败，请稍后重试");
  unmount();
  ipc.mockRejectedValueOnce("GitHub 限制访问");
  const second = renderHook(() => useUpdates(true));
  await act(() => vi.runAllTimersAsync());
  expect(toast.warning).toHaveBeenCalledTimes(2);
  expect(second.result.current.error).toContain("限制访问");
  expect(second.result.current.muted).toBe(false);
});

it("没有可信旧版本只建立起点，降级、预发布或没有变化时不弹", () => {
  expect(since(null, version)).toEqual({ mark: version, entries: [] });
  expect(since("损坏", version)).toEqual({ mark: version, entries: [] });
  expect(since("0.0.9", "0.10.0")).toEqual({ mark: "0.10.0", entries: [] });
  expect(since("0.9.0", "0.10.0")).toEqual({ mark: "0.10.0", entries: [] });
  for (const value of ["0.1.0", "0.2.0", "0.3.0-rc.1"])
    expect(since("0.2.0", value)).toEqual({ mark: null, entries: [] });
  expect(since(version, "0.3.0")).toEqual({ mark: null, entries: [] });
  expect(since(version, version)).toEqual({ mark: null, entries: [] });
  expect(since("1.0.0", "1.1.0", true)).toEqual({
    mark: null,
    entries: [],
  });
});

it.each(["0.1.0", "0.2.0", "0.3.0"])(
  "设备已读 %s，跨版本升级只展示正式发布的内容",
  (seen) => {
    expect(version).toBe("1.2.2");
    const result = since(seen, version);
    expect(result.mark).toBe(version);
    expect(result.entries.map((entry) => entry.version)).toEqual([
      "1.2.2",
      "1.2.1",
      "1.2.0",
      "1.1.0",
      "1.0.0",
    ]);
  },
);

it("初次正式启动仅记下当前版本，不弹升级介绍也不请求网络", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_TEST_PACKAGE", "false");
  vi.resetModules();
  const { WhatsNewDialog: ProductionWhatsNewDialog } =
    await import("../src/components/WhatsNewDialog");
  render(
    <TooltipProvider>
      <ProductionWhatsNewDialog />
    </TooltipProvider>,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("agent-tips.whats-new.seen")).toBe(version);
  expect(ipc).not.toHaveBeenCalled();
});

it("已读记录无法保存时可离线展开回看此前版本，默认聚焦最近一版，完整内容打开发布列表", () => {
  localStorage.setItem("agent-tips.whats-new.seen", "0.2.0");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("只读");
  });
  const first = render(
    <TooltipProvider>
      <WhatsNewDialog />
    </TooltipProvider>,
  );
  expect(screen.queryByText("知道了")).toBeNull();
  first.unmount();
  render(
    <TooltipProvider>
      <WhatsNewDialog manualClose={() => {}} />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: "v1.2.1 详情" })).toBe(
    document.activeElement,
  );
  fireEvent.click(screen.getByText("还有 1 个更早的版本"));
  expect(screen.getByText("v1.0.0")).toBeTruthy();
  expect(screen.queryByText(/^v0\./)).toBeNull();
  expect(screen.getByText(/项目规范/)).toBeTruthy();
  expect(screen.getByText(/团队在线提示词库/)).toBeTruthy();
  expect(screen.getByText(/不会自动把内容发送给 AI/)).toBeTruthy();
  expect(screen.queryByText(/本地预览|尚未发布/)).toBeNull();
  expect(ipc).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "近期更新" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看完整更新内容" }));
  expect(ipc.mock.calls).toEqual([["open_link", { target: "releases" }]]);
  expect(localStorage.getItem("agent-tips.whats-new.seen")).toBe("0.2.0");
});

it("升级介绍等待关键弹窗关闭，同版本重启不重复展示", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_TEST_PACKAGE", "false");
  vi.resetModules();
  const { WhatsNewDialog: ProductionWhatsNewDialog } =
    await import("../src/components/WhatsNewDialog");
  localStorage.setItem("agent-tips.whats-new.seen", "0.1.0");
  const alert = document.createElement("div");
  alert.setAttribute("role", "alertdialog");
  document.body.append(alert);
  const dialog = (
    <TooltipProvider>
      <ProductionWhatsNewDialog />
    </TooltipProvider>
  );
  const first = render(dialog);
  expect(screen.queryByText("知道了")).toBeNull();
  alert.remove();
  const acknowledge = await screen.findByText("知道了");
  const summary = screen.getByRole("dialog", { name: "已更新到 v" + version });
  expect(summary.querySelectorAll("svg.lucide-sparkles")).toHaveLength(1);
  expect(screen.getByText("自 v0.1.0 以来的更新")).toBeTruthy();
  expect(
    Array.from(summary.querySelectorAll("h3"), (n) => n.textContent),
  ).toEqual(["v1.2.2", "v1.2.1", "v1.2.0"]);
  fireEvent.click(screen.getByText("还有 2 个更早的版本"));
  expect(
    Array.from(summary.querySelectorAll("h3"), (n) => n.textContent),
  ).toEqual(["v1.2.2", "v1.2.1", "v1.2.0", "v1.1.0", "v1.0.0"]);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "v1.1.0 详情" }),
    ),
  );
  expect(
    Array.from(
      summary.querySelectorAll(".buttons button"),
      (n) => n.textContent,
    ),
  ).toEqual(["查看完整更新内容", "知道了"]);
  fireEvent.keyDown(acknowledge, { key: "Escape", repeat: true });
  expect(acknowledge.isConnected).toBe(true);
  fireEvent.click(acknowledge);
  first.unmount();
  render(dialog);
  expect(screen.queryByText("知道了")).toBeNull();
  expect(localStorage.getItem("agent-tips.whats-new.seen")).toBe(version);
});

it("界面偏好损坏时采用紧凑默认值，保存失败不改变设备记录，关闭模块回退到工作台", () => {
  localStorage.setItem("agent-tips.interface", "null");
  expect(readPreferences()).toEqual({
    density: "compact",
    zoom: 100,
    resume: false,
  });
  changeInterface({ resume: true, density: "comfortable" });
  expect(document.documentElement.dataset.density).toBe("comfortable");
  rememberPage("我的禅道", false);
  expect(initialPage(false).page).toBe("快捷组合");
  expect(initialPage(true).page).toBe("我的禅道");
  rememberPage("提示词库", true);
  expect(initialPage(true)).toEqual({ page: "提示词库", online: true });
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw Error();
  });
  changeInterface({ density: "compact" });
  expect(readPreferences().density).toBe("comfortable");
  expect(toast.error).toHaveBeenCalledTimes(1);
});
it("异步缩放应用期间反复选择，以最后一个目标为准，原生失败回到有效档位", async () => {
  const first = pending();
  ipc.mockReturnValueOnce(first.promise);
  const sync = zoomTo(90);
  await Promise.resolve();
  void zoomTo(110);
  void zoomTo(125);
  first.resolve(undefined);
  await sync;
  expect(ipc.mock.calls).toEqual([
    ["desktop_zoom", { zoom: 90, show: false }],
    ["desktop_zoom", { zoom: 125, show: false }],
  ]);
  expect(readPreferences().zoom).toBe(125);
  ipc.mockRejectedValueOnce("failure");
  await zoomTo(100);
  expect(readPreferences().zoom).toBe(125);
  await resetInterface();
  expect(readPreferences().zoom).toBe(100);
});

it("搜索定位顶层可用输入，菜单、密码、输入法和重复事件不切走页面，Esc 不穿透", () => {
  const general = vi.fn(),
    back = vi.fn();
  renderHook(() => useDesktopKeys(general, back));
  const { rerender } = render(
    <>
      <input type="search" />
      <div role="dialog">
        <input type="search" aria-label="上层" />
      </div>
    </>,
  );
  const key = (key: string, extra: KeyboardEventInit = {}) =>
    fireEvent.keyDown(window, { key, ctrlKey: key !== "Escape", ...extra });
  key("f");
  expect(document.activeElement).toBe(screen.getByLabelText("上层"));
  key("Escape");
  key(",");
  rerender(<div role="menu" />);
  key(",");
  key("Escape");
  rerender(<input type="password" aria-label="口令" />);
  fireEvent.keyDown(screen.getByLabelText("口令"), { key: ",", ctrlKey: true });
  key(",", { isComposing: true });
  key(",", { repeat: true });
  key(",", { keyCode: 229 });
  expect(general).not.toHaveBeenCalled();
  expect(back).not.toHaveBeenCalled();
  key("，", { code: "Comma" });
  key("Escape");
  expect(general).toHaveBeenCalledTimes(1);
  expect(back).toHaveBeenCalledTimes(1);
});
it("WebView2 遗失逗号按下时只接续同一窗口的 Ctrl，常规组合不重复", () => {
  const general = vi.fn();
  const { unmount } = renderHook(() => useDesktopKeys(general));
  const control = () =>
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
  const comma = { key: ",", ctrlKey: true, keyCode: 188 };
  const release = () => fireEvent.keyUp(window, comma);
  release();
  expect(general).not.toHaveBeenCalled();
  control();
  release();
  release();
  expect(general).toHaveBeenCalledTimes(1);
  control();
  fireEvent.keyDown(window, comma);
  release();
  expect(general).toHaveBeenCalledTimes(2);
  for (const cancel of [
    () => fireEvent.blur(window),
    () => fireEvent.pointerDown(document.body),
    () => fireEvent.compositionStart(document.body),
    () => fireEvent.keyDown(window, { ...comma, isComposing: true }),
    () =>
      fireEvent.keyDown(window, {
        key: "Shift",
        shiftKey: true,
        ctrlKey: true,
      }),
    () => fireEvent.keyUp(window, { key: "Control" }),
    () => fireEvent.keyUp(window, { ...comma, keyCode: 229 }),
    () => fireEvent.keyUp(window, { ...comma, repeat: true }),
  ]) {
    control();
    cancel();
    release();
  }
  control();
  unmount();
  release();
  expect(general).toHaveBeenCalledTimes(2);
});
it("小键盘缩放不越界，Ctrl+0 始终可恢复", async () => {
  renderHook(() => useDesktopKeys(vi.fn()));
  const press = async (code: string) =>
    act(async () => {
      fireEvent.keyDown(window, { ctrlKey: true, key: "Unidentified", code });
    });
  for (const [code, zoom] of [
    ["NumpadAdd", 110],
    ["NumpadAdd", 125],
    ["NumpadAdd", 125],
    ["Numpad0", 100],
    ["NumpadSubtract", 90],
    ["NumpadSubtract", 90],
    ["Numpad0", 100],
  ] as const) {
    await press(code);
    expect(readPreferences().zoom).toBe(zoom);
  }
  expect(ipc).toHaveBeenCalledTimes(5);
});
it("渲染异常只提供脱敏摘要，重新加载由用户主动选择", async () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  function Broken(): never {
    throw Error("不应显示的工单内容");
  }
  render(
    <TooltipProvider>
      <FrontendErrorBoundary>
        <Broken />
      </FrontendErrorBoundary>
    </TooltipProvider>,
  );
  expect(screen.getByRole("alert").textContent).not.toContain("工单内容");
  expect(screen.getByRole("alert").textContent).toContain("尚未保存");
  fireEvent.click(screen.getByText("复制错误信息"));
  await screen.findByText("已复制版本、运行环境和错误类别");
  expect(ipc.mock.calls).toEqual([
    ["desktop_zoom", { zoom: 100, show: true }],
    ["write_clipboard_text", { text: diagnostic("render") }],
  ]);
  expect(diagnostic("render")).not.toContain("工单内容");
  expect(spy).toHaveBeenCalled();
});
it("未来版本和内容损坏停止读取，修订号很大仍是正常数据。启动失败只能主动重试", async () => {
  ipc
    .mockResolvedValueOnce({ content: '{"version":2}', revision: 1 })
    .mockResolvedValueOnce({ content: "{", revision: 2 })
    .mockResolvedValueOnce({ content: null, revision: 0 });
  await expect(loadLibrary()).rejects.toBe("future");
  await expect(loadLibrary()).rejects.toBe("invalid");
  const data = await loadLibrary();
  ipc.mockResolvedValueOnce({
    content: JSON.stringify(data.data),
    revision: 1000000,
  });
  expect((await loadLibrary()).revision).toBe(1000000);
  expect(ipc.mock.calls.every(([cmd]) => cmd === "load_library")).toBe(true);
  const retry = vi.fn();
  render(
    <TooltipProvider>
      <RecoveryScreen kind="library" error="future" retry={retry} />
    </TooltipProvider>,
  );
  expect(screen.getByRole("alert").textContent).toContain("兼容");
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("重新加载"));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("手动看多版不改已读记录，详情留在摘要，完整内容打开发布列表", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_TEST_PACKAGE", "false");
  vi.resetModules();
  const { WhatsNewDialog: ProductionWhatsNewDialog } =
    await import("../src/components/WhatsNewDialog");
  localStorage.setItem("agent-tips.whats-new.seen", "1.0.0");
  const close = vi.fn();
  render(
    <TooltipProvider>
      <ProductionWhatsNewDialog manualClose={close} />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByText("还有 2 个更早的版本"));
  const release = screen.getByRole("button", { name: "v1.1.0 详情" });
  const request = pending();
  ipc.mockReturnValueOnce(request.promise);
  fireEvent.click(release);
  fireEvent.click(release);
  expect(close).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByText("查看完整更新内容")));
  expect(ipc.mock.calls).toEqual([
    ["open_link", { target: "release", tag: "v1.1.0" }],
    ["open_link", { target: "releases" }],
  ]);
  expect(close).toHaveBeenCalledOnce();
  expect(localStorage.getItem("agent-tips.whats-new.seen")).toBe("1.0.0");
  await act(async () => request.resolve(true));
});

it("从上次已读正式版本升级时只展示后续内容，打开失败仍能在原处重试", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_TEST_PACKAGE", "false");
  vi.resetModules();
  const { WhatsNewDialog: ProductionWhatsNewDialog } =
    await import("../src/components/WhatsNewDialog");
  localStorage.setItem("agent-tips.whats-new.seen", "1.2.1");
  render(
    <TooltipProvider>
      <ProductionWhatsNewDialog />
    </TooltipProvider>,
  );
  expect(screen.getByText("自 v1.2.1 以来的更新")).toBeTruthy();
  expect(screen.queryByText("v1.2.1")).toBeNull();
  expect(screen.getByText(/已关联工单移出待办后/)).toBeTruthy();
  const full = screen.getByText("查看完整更新内容");
  ipc.mockRejectedValueOnce("浏览器不可用");
  await act(async () => fireEvent.click(full));
  expect(full.isConnected).toBe(true);
  await act(async () => fireEvent.click(full));
  expect(ipc.mock.calls).toEqual(
    Array(2).fill(["open_link", { target: "release", tag: "v1.2.2" }]),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("缩放四档为一次点选，首次应用失败可重试同档，成功后不重复写", async () => {
  await zoomTo(125);
  ipc
    .mockClear()
    .mockRejectedValueOnce("无法应用窗口缩放，请更新 WebView2 后重试。");
  await revealWindow();
  render(
    <TooltipProvider>
      <InterfaceRows busy={false} />
    </TooltipProvider>,
  );
  const group = screen.getByRole("group", { name: "界面缩放" });
  expect(group.querySelectorAll("button")).toHaveLength(4);
  expect(screen.getByRole("combobox", { name: "启动页面" })).toBeTruthy();
  const current = screen.getByRole("button", { name: "125%" });
  expect(current.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/125%.*未应用/)).toBeTruthy();
  ipc.mockClear();
  await act(async () => {
    current.focus();
    fireEvent.click(current);
    fireEvent.click(current);
  });
  expect(document.activeElement).toBe(current);
  expect(ipc).toHaveBeenCalledExactlyOnceWith("desktop_zoom", {
    zoom: 125,
    show: false,
  });
  expect(screen.queryByText(/125%.*未应用/)).toBeNull();
  await act(async () => {
    fireEvent.click(current);
  });
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(readPreferences().zoom).toBe(125);
});
it.each(["无法显示主窗口，请重新打开程序。", "托盘不可用"])(
  "首显出现其他错误时重选同档不误报倍率失败 %s",
  async (reason) => {
    await zoomTo(110);
    ipc.mockClear().mockRejectedValueOnce(reason);
    await revealWindow();
    render(
      <TooltipProvider>
        <InterfaceRows busy={false} />
      </TooltipProvider>,
    );
    ipc.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "110%" }));
    });
    expect(ipc).not.toHaveBeenCalled();
    expect(screen.queryByText(/未应用/)).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(reason);
  },
);
it("只在本次生效和应用失败使用不同提示，快捷键未持久化也能继续恢复", async () => {
  render(
    <TooltipProvider>
      <InterfaceRows busy={false} />
    </TooltipProvider>,
  );
  const save = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw Error("只读");
    });
  await act(async () => zoomTo(110));
  expect(screen.getByText(/仅在本次使用中生效/)).toBeTruthy();
  expect(readPreferences().zoom).toBe(100);
  expect(
    screen.getByRole("button", { name: "110%" }).getAttribute("aria-pressed"),
  ).toBe("true");
  save.mockRestore();
  await act(async () => zoomTo(100));
  expect(screen.queryByText(/仅在本次使用中生效/)).toBeNull();
  expect(readPreferences().zoom).toBe(100);
});

it("恢复页同一目录只打开一次，旧结果不能清掉新错误，失败后按入口重试", async () => {
  const data = pending(),
    reload = pending();
  ipc.mockReturnValueOnce(data.promise).mockRejectedValueOnce("无访问权限");
  const retry = vi.fn(() => reload.promise);
  render(
    <TooltipProvider>
      <RecoveryScreen kind="library" error="future" retry={retry} />
    </TooltipProvider>,
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  click("打开数据目录");
  click("打开数据目录");
  expect(ipc.mock.calls).toEqual([["backup_open", { target: "data" }]]);
  click("查看本机备份");
  expect((await screen.findByRole("status")).textContent).toContain("备份目录");
  await act(async () => data.resolve(undefined));
  expect(screen.getByRole("status").textContent).toContain("备份目录");
  expect(screen.getByRole("alert").textContent).toContain("兼容的版本");
  ipc.mockRejectedValueOnce("无默认程序");
  click("下载兼容版本");
  await screen.findByText(/默认浏览器/);
  ipc.mockResolvedValueOnce(false);
  click("复制错误信息");
  await screen.findByText(/剪贴板/);
  await act(async () => click("复制错误信息"));
  expect(screen.getByRole("status").textContent).toContain("已复制版本");
  click("重新加载");
  click("重新加载");
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => reload.resolve(undefined));
  expect(screen.queryByText(/已复制版本/)).toBeNull();
  expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual([
    "backup_open",
    "backup_open",
    "open_link",
    "write_clipboard_text",
    "write_clipboard_text",
  ]);
});
it("异常页目录失败不显示原始路径，离开后复制拒绝不再走兼容写入", async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn(),
    request = pending();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  try {
    ipc.mockRejectedValueOnce("内部信息").mockReturnValueOnce(request.promise);
    const view = render(
      <TooltipProvider>
        <RecoveryScreen kind="render" retry={vi.fn()} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByText("打开数据目录"));
    expect((await screen.findByRole("status")).textContent).toContain(
      "数据目录",
    );
    expect(screen.getByRole("status").textContent).not.toContain("内部信息");
    expect(screen.getByRole("alert").textContent).toContain("尚未保存");
    fireEvent.click(screen.getByText("复制错误信息"));
    view.unmount();
    await act(async () => request.resolve(false));
    expect(writeText).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("缩放快速换档只保存最后一次实际生效的值，途中成功后最终失败也能核实", async () => {
  const first = pending();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  ipc.mockReturnValueOnce(first.promise);
  const save = zoomTo(90);
  await Promise.resolve();
  void zoomTo(125);
  first.resolve(undefined);
  await save;
  const writes = () =>
    storage.mock.calls
      .filter(([key]) => key === "agent-tips.interface")
      .map(([, value]) => JSON.parse(value).zoom);
  expect(writes()).toEqual([125]);
  const second = pending();
  ipc.mockReturnValueOnce(second.promise).mockRejectedValueOnce("模拟无法应用");
  const last = zoomTo(110);
  await Promise.resolve();
  void zoomTo(100);
  second.resolve(undefined);
  await last;
  expect(writes()).toEqual([125, 110]);
  expect(readPreferences().zoom).toBe(110);
  expect(ipc.mock.calls.map(([, args]) => args)).toEqual(
    [90, 125, 110, 100].map((zoom) => ({ zoom, show: false })),
  );
});

it("缩放仅偏好保存失败，同档只补保存，不再次请求原生缩放", async () => {
  render(
    <TooltipProvider>
      <InterfaceRows busy={false} />
    </TooltipProvider>,
  );
  ipc.mockClear();
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw Error("只读");
    });
  await act(async () => zoomTo(125));
  expect(readPreferences().zoom).toBe(100);
  const button = screen.getByRole("button", { name: "125%" });
  expect(screen.getByText(/仅在本次使用中生效/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(readPreferences().zoom).toBe(125);
  expect(screen.queryByText(/仅在本次使用中生效/)).toBeNull();
  expect(storage).toHaveBeenCalledTimes(2);
  expect(ipc).toHaveBeenCalledExactlyOnceWith("desktop_zoom", {
    zoom: 125,
    show: false,
  });
});

it.each([90, 125] as const)(
  "首显 %s%% 失败后越界快捷键不重试，主动重试才发起",
  async (zoom) => {
    await zoomTo(zoom);
    ipc
      .mockClear()
      .mockRejectedValueOnce("无法应用窗口缩放，请更新 WebView2 后重试。");
    await revealWindow();
    stepZoom(zoom === 90 ? -1 : 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(ipc).toHaveBeenCalledExactlyOnceWith("desktop_zoom", {
      zoom,
      show: true,
    });
    await zoomTo(zoom);
    expect(ipc).toHaveBeenNthCalledWith(2, "desktop_zoom", {
      zoom,
      show: false,
    });
  },
);
