// @vitest-environment jsdom
/**
 * 窗口控制及系统登记均使用模拟 IPC，测试不会触碰当前用户注册表或真实托盘。
 * @author ahui
 */
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  getCurrentWindow,
  CloseRequestedEvent,
  type Window as DesktopWindow,
} from "@tauri-apps/api/window";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen as listenGlobal } from "@tauri-apps/api/event";
import { WindowPreferences } from "../src/components/settings/WindowPreferences";
import { useDesktopClose } from "../src/hooks/useDesktopClose";
import { useSearchShortcut } from "../src/hooks/useSearchShortcut";
import {
  resetWindowPreferences,
  showDesktop,
  setDesktopZoom,
} from "../src/lib/windowPreferences";

vi.mock("@tauri-apps/api/window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/window")>()),
  getCurrentWindow: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
  isTauri: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/event")>()),
  listen: vi.fn(),
}));
const ipc = vi.mocked(invoke);
const target = vi.mocked(getCurrentWindow);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isTauri).mockReturnValue(true);
});
afterEach(() => cleanup());

it("首显与运行中缩放分离，启用托盘后重启也显示窗口", async () => {
  await showDesktop(125);
  await setDesktopZoom(90);
  expect(ipc.mock.calls).toEqual([
    ["desktop_zoom", { zoom: 125, show: true }],
    ["desktop_zoom", { zoom: 90, show: false }],
  ]);
});

it("旧启动项只能主动修复，权限失败不伪造状态，用户在系统中禁用后不自动重新启用", async () => {
  let current = "moved";
  let canWrite = false;
  ipc.mockImplementation(async (name, args) => {
    const { enabled } = args as { enabled?: boolean };
    if (name === "tray_preference") return false;
    if (enabled !== undefined) {
      if (!canWrite) throw "当前用户无权限";
      current = enabled ? "enabled" : "off";
    }
    return current;
  });
  render(<WindowPreferences busy={false} />);
  const button = await screen.findByRole("button", { name: "改用当前程序" });
  expect(ipc).not.toHaveBeenCalledWith("auto_launch", { enabled: true });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("无权限");
  expect(screen.getByRole("button", { name: "改用当前程序" })).toBeTruthy();
  canWrite = true;
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByText("改用当前程序")).toBeNull());
  const toggle = screen.getByRole("switch", { name: "开机自动启动" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  current = "disabled";
  fireEvent.focus(window);
  await screen.findByText(/已停用该启动项/);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "移除登记" }));
  await waitFor(() => expect(current).toBe("off"));
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
});

it("托盘开关重复点击只写一次，图标失败后保留关闭状态", async () => {
  let deny!: (reason: string) => void;
  ipc.mockImplementation(async (name, args) => {
    if (name === "auto_launch") return "off";
    if ((args as { enabled?: boolean }).enabled)
      return new Promise((_, reject) => {
        deny = reject;
      });
    return false;
  });
  render(<WindowPreferences busy={false} />);
  const toggle = screen.getByRole("switch", { name: "关闭到系统托盘" });
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(
    ipc.mock.calls.filter(
      ([name, args]) =>
        name === "tray_preference" && (args as { enabled?: boolean }).enabled,
    ),
  ).toHaveLength(1);
  deny("托盘不可用");
  expect((await screen.findByRole("alert")).textContent).toBe("托盘不可用");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it("恢复默认设置和出厂设置都移除启动项，部分失败需报告", async () => {
  ipc.mockRejectedValueOnce("无法清理启动项").mockResolvedValue(false);
  await expect(resetWindowPreferences(false)).rejects.toThrow("无法清理启动项");
  expect(ipc).toHaveBeenCalledWith("tray_preference", {
    enabled: false,
    factory: false,
  });
  await resetWindowPreferences(true);
  expect(ipc).toHaveBeenCalledWith("tray_preference", {
    enabled: false,
    factory: true,
  });
  expect(
    ipc.mock.calls.filter(([name]) => name === "auto_launch"),
  ).toHaveLength(2);
});

it("关闭到托盘时保留表单，真正退出经过保护，重复关闭和托盘失败不会误销毁", async () => {
  const subscribe = vi
    .fn<DesktopWindow["onCloseRequested"]>()
    .mockResolvedValue(vi.fn());
  target.mockReturnValue({
    onCloseRequested: subscribe,
  } as unknown as DesktopWindow);
  const allow = { current: false };
  const guard = vi.fn(() => true);
  renderHook(() => useDesktopClose(allow, guard));
  const close = async () => {
    const event = new CloseRequestedEvent({
      event: "tauri://close-requested",
      payload: null,
      id: 1,
    });
    await subscribe.mock.calls[0][0](event);
    return event.isPreventDefault();
  };
  let done!: (hidden: boolean) => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const first = close();
  expect(await close()).toBe(true);
  done(true);
  expect(await first).toBe(true);
  expect(guard).not.toHaveBeenCalled();
  ipc.mockRejectedValueOnce("托盘不可用").mockResolvedValue(false);
  expect(await close()).toBe(true);
  expect(guard).not.toHaveBeenCalled();
  expect(await close()).toBe(true);
  expect(guard).toHaveBeenCalledTimes(1);
  allow.current = true;
  expect(await close()).toBe(false);
  expect(allow.current).toBe(false);
  guard.mockReturnValue(false);
  expect(await close()).toBe(false);
});

it("关闭全局按键监听后仍可主动从托盘打开搜索，弹窗独占焦点", async () => {
  const listen = vi.fn<DesktopWindow["listen"]>().mockResolvedValue(vi.fn());
  target.mockReturnValue({ listen } as unknown as DesktopWindow);
  const open = vi.fn();
  const clear = vi.fn(() => false);
  renderHook(() => useSearchShortcut(false, clear, open));
  expect(listen).toHaveBeenCalledWith(
    "agent-tips:tray-search",
    expect.any(Function),
  );
  const emit = () =>
    listen.mock.calls[0][1]({
      event: "agent-tips:tray-search",
      id: 1,
      payload: null,
    });
  await act(async () => {
    emit();
  });
  expect(open).not.toHaveBeenCalled();
  clear.mockReturnValue(true);
  await act(async () => {
    emit();
  });
  expect(open).toHaveBeenCalledTimes(1);
  expect(ipc).not.toHaveBeenCalled();
});

it("从托盘唤回受保护的编辑流程只显示窗口，卸载后的唤起不再抢焦点", async () => {
  const listen = vi.mocked(listenGlobal).mockResolvedValue(vi.fn());
  const unminimize = vi.fn().mockResolvedValue(undefined);
  const show = vi.fn().mockResolvedValue(undefined);
  const setFocus = vi.fn().mockResolvedValue(undefined);
  target.mockReturnValue({
    unminimize,
    show,
    setFocus,
  } as unknown as DesktopWindow);
  const open = vi.fn();
  const { result, unmount } = renderHook(() =>
    useSearchShortcut(true, () => false, open),
  );
  await waitFor(() => expect(result.current).toBe("active"));
  const activate = () =>
    listen.mock.calls[0][1]({
      event: "agent-tips:double-shift",
      id: 1,
      payload: null,
    });
  await act(async () => {
    activate();
    activate();
  });
  expect(show).toHaveBeenCalledTimes(1);
  expect(setFocus).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  expect(ipc).not.toHaveBeenCalledWith("capture_search_focus");
  let complete!: () => void;
  unminimize.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      complete = resolve;
    }),
  );
  activate();
  unmount();
  await act(async () => complete());
  expect(show).toHaveBeenCalledTimes(1);
  expect(setFocus).toHaveBeenCalledTimes(1);
});
