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
  zoomTo,
} from "../src/lib/interfacePrefs";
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
  act(() => {
    result.current.setAuto(false);
  });
  await act(async () => request.resolve(newer));
  expect(result.current.release).toEqual(newer);
  expect(ipc.mock.calls).toEqual([["check_update"]]);
  expect(toast.info).toHaveBeenCalledTimes(1);
  expect(toast.warning).not.toHaveBeenCalled();
});

it.each(["false", "broken"])(
  "偏好为 %s，启动与重复切页都不联网，手动检查仍有结果",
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
    expect(ipc).not.toHaveBeenCalled();
    await act(() => result.current.check());
    expect(result.current.release).toBeNull();
  },
);

it.each(["关闭", "恢复"])(
  "%s不接纳旧响应，随后手动检查等待旧请求结束再单独执行",
  async (mode) => {
    vi.useFakeTimers();
    const request = pending(),
      next = pending();
    ipc.mockReturnValueOnce(request.promise).mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => useUpdates(true));
    await act(() => vi.advanceTimersByTimeAsync(1001));
    act(() => {
      if (mode === "恢复") result.current.reset();
      else result.current.setAuto(false);
    });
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
  },
);

it("启动失败只提醒一次，可静音和恢复。手动失败保留上次有效版本且不泄露异常", async () => {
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
  const action = vi.mocked(toast.warning).mock.calls[0][1]?.action;
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw Error("缺少静音操作");
  render(<button onClick={action.onClick}>{action.label}</button>);
  fireEvent.click(screen.getByText("关闭此类提醒"));
  expect(result.current.muted).toBe(true);
  await act(() => result.current.check());
  await act(() => result.current.check());
  expect(result.current.release).toEqual(newer);
  expect(result.current.error).toBe("检查更新失败，请稍后重试");
  unmount();
  ipc.mockRejectedValueOnce("GitHub 限制访问");
  const second = renderHook(() => useUpdates(true));
  await act(() => vi.runAllTimersAsync());
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(second.result.current.error).toContain("限制访问");
  act(() => {
    second.result.current.setMuted(false);
  });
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
});

it.each(["0.1.0", "0.2.0", "0.3.0"])(
  "设备已读 %s，跨版本升级只展示正式发布的内容",
  (seen) => {
    expect(version).toBe("1.0.0");
    const result = since(seen, version);
    expect(result.mark).toBe(version);
    expect(result.entries.map((entry) => entry.version)).toEqual(["1.0.0"]);
  },
);

it("初次打开仅在本机记下当前版本，不弹升级介绍也不请求网络", () => {
  render(
    <TooltipProvider>
      <WhatsNewDialog />
    </TooltipProvider>,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("agent-tips.whats-new.seen")).toBe(version);
  expect(ipc).not.toHaveBeenCalled();
});

it("已读记录无法保存时可离线回看首发内容，点击完整更新日志才打开发布列表", () => {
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
  expect(screen.getByText("v1.0.0")).toBeTruthy();
  expect(screen.queryByText(/^v0\./)).toBeNull();
  expect(screen.getByText(/项目规范/)).toBeTruthy();
  expect(screen.getByText(/团队在线提示词库/)).toBeTruthy();
  expect(screen.getByText(/不会自动把内容发送给 AI/)).toBeTruthy();
  expect(screen.queryByText(/本地预览|尚未发布/)).toBeNull();
  expect(ipc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "完整更新日志" }));
  expect(ipc.mock.calls).toEqual([["open_link", { target: "releases" }]]);
  expect(localStorage.getItem("agent-tips.whats-new.seen")).toBe("0.2.0");
});

it("升级介绍等待关键弹窗关闭，同版本重启不重复展示", async () => {
  localStorage.setItem("agent-tips.whats-new.seen", "0.1.0");
  const alert = document.createElement("div");
  alert.setAttribute("role", "alertdialog");
  document.body.append(alert);
  const dialog = (
    <TooltipProvider>
      <WhatsNewDialog />
    </TooltipProvider>
  );
  const first = render(dialog);
  expect(screen.queryByText("知道了")).toBeNull();
  alert.remove();
  fireEvent.click(await screen.findByText("知道了"));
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
