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
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { BookOpen } from "lucide-react";
import { WindowBar } from "../src/components/WindowBar";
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
    enabled: true,
    factory: false,
  });
  await resetWindowPreferences(true);
  expect(ipc).toHaveBeenCalledWith("tray_preference", {
    enabled: true,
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
  expect(ipc).not.toHaveBeenCalledWith("desktop_reveal_close");
  ipc.mockRejectedValueOnce("托盘不可用").mockResolvedValue(false);
  expect(await close()).toBe(true);
  expect(guard).not.toHaveBeenCalled();
  expect(await close()).toBe(true);
  expect(guard).toHaveBeenCalledTimes(1);
  expect(ipc).toHaveBeenLastCalledWith("desktop_reveal_close");
  allow.current = true;
  expect(await close()).toBe(false);
  expect(allow.current).toBe(false);
  guard.mockReturnValue(false);
  expect(await close()).toBe(false);
  expect(ipc).toHaveBeenLastCalledWith("desktop_close");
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

it("取消桌面全局快捷键监听，应用内双击 Shift 仍保持启用状态", async () => {
  const listen = vi.mocked(listenGlobal);
  const open = vi.fn();
  const { result } = renderHook(() =>
    useSearchShortcut(true, () => true, open),
  );
  await waitFor(() => expect(result.current).toBe("active"));
  expect(listen).not.toHaveBeenCalledWith(
    "agent-tips:double-shift",
    expect.any(Function),
  );
});

/** 缩放贴靠和任务栏还原不经过页头按钮，应采用操作系统最新一次回执，不能直接反转布尔值。 */
it("标题栏读回真实最大化状态，按钮互斥，迟到结果和监听不跨窗口", async () => {
  let resize!: () => void;
  let first!: (max: boolean) => void;
  let end!: () => void;
  const off = vi.fn();
  const isMaximized = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        first = resolve;
      }),
    )
    .mockResolvedValueOnce(true)
    .mockResolvedValue(false);
  const toggleMaximize = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        end = resolve;
      }),
  );
  target.mockReturnValue({
    isMaximized,
    toggleMaximize,
    onResized: async (listener: () => void) => {
      resize = listener;
      return off;
    },
  } as unknown as DesktopWindow);
  const app = render(
    <TooltipProvider>
      <WindowBar title="检查" icon={BookOpen} />
    </TooltipProvider>,
  );
  await waitFor(() => expect(resize).toBeTypeOf("function"));
  await act(async () => resize());
  const restore = await screen.findByRole("button", { name: "还原" });
  await act(async () => first(false));
  expect(screen.getByRole("button", { name: "还原" })).toBe(restore);
  fireEvent.click(restore);
  fireEvent.click(restore);
  expect(toggleMaximize).toHaveBeenCalledTimes(1);
  await act(async () => end());
  await screen.findByRole("button", { name: "最大化" });
  app.unmount();
  expect(off).toHaveBeenCalledTimes(1);
  const before = isMaximized.mock.calls.length;
  resize();
  expect(isMaximized).toHaveBeenCalledTimes(before);
});

it("窗口按钮状态未核实不猜测，组件卸载后释放迟到的监听句柄", async () => {
  const off = vi.fn();
  let complete!: (fn: () => void) => void;
  const isMaximized = vi.fn().mockRejectedValue(Error("窗口不可用"));
  target.mockReturnValue({
    isMaximized,
    onResized: () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  } as unknown as DesktopWindow);
  const app = render(
    <TooltipProvider>
      <WindowBar title="检查" icon={BookOpen} />
    </TooltipProvider>,
  );
  await waitFor(() => expect(isMaximized).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: "最大化 / 还原" })).toBeTruthy();
  app.unmount();
  await act(async () => complete(off));
  expect(off).toHaveBeenCalledTimes(1);
});

/** 两个读取共用一个重试入口，但未知和已关闭需要分别可读。旧的重试不能压过新的系统激活。 */
it("两项未知分别说明，手动重读合并，激活时更新不等待旧响应", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  ipc
    .mockRejectedValueOnce("登记不可访问")
    .mockRejectedValueOnce("托盘不可访问")
    .mockImplementationOnce(async () => {
      await gate;
      return "off";
    })
    .mockImplementationOnce(async () => {
      await gate;
      return false;
    })
    .mockResolvedValueOnce("enabled")
    .mockResolvedValueOnce(true);
  render(
    <TooltipProvider>
      <WindowPreferences busy={false} />
    </TooltipProvider>,
  );
  const alert = await screen.findByRole("alert");
  const startup = screen.getByRole("switch", { name: "开机自动启动" });
  const tray = screen.getByRole("switch", { name: "关闭到系统托盘" });
  for (const [button, reason] of [
    [startup, "登记不可访问"],
    [tray, "托盘不可访问"],
  ] as const) {
    expect(alert.textContent).toContain(reason);
    const label = document.getElementById(
      button.getAttribute("aria-describedby")!,
    );
    expect(label?.textContent).toContain("未读取");
    expect(label?.textContent).toContain(reason);
    expect(button.hasAttribute("disabled")).toBe(true);
  }
  const retry = screen.getByRole("button", { name: "重新读取" });
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(ipc).toHaveBeenCalledTimes(4);
  expect(retry.getAttribute("aria-busy")).toBe("true");
  fireEvent.focus(window);
  await waitFor(() => expect(tray.getAttribute("aria-checked")).toBe("true"));
  expect(ipc).toHaveBeenCalledTimes(6);
  await act(async () => release());
  for (const button of [startup, tray]) {
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-checked")).toBe("true");
  }
  expect(screen.queryByRole("alert")).toBeNull();
});
it("一项未知时保留可用开关，保存后的核实优先于迟到重读", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  ipc
    .mockResolvedValueOnce("enabled")
    .mockRejectedValueOnce("暂时不可读")
    .mockImplementationOnce(async () => {
      await gate;
      return "enabled";
    })
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce("off")
    .mockResolvedValueOnce("off")
    .mockResolvedValueOnce(true);
  render(
    <TooltipProvider>
      <WindowPreferences busy={false} />
    </TooltipProvider>,
  );
  const first = await screen.findByRole("alert");
  expect(first.textContent).toContain("关闭到系统托盘");
  const startup = screen.getByRole("switch", { name: "开机自动启动" });
  expect(startup.hasAttribute("disabled")).toBe(false);
  expect(startup.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  fireEvent.click(screen.getByText("开机自动启动", { selector: "strong" }));
  await waitFor(() =>
    expect(startup.getAttribute("aria-checked")).toBe("false"),
  );
  await act(async () => release());
  expect(ipc).toHaveBeenCalledTimes(7);
  expect(ipc).toHaveBeenNthCalledWith(5, "auto_launch", { enabled: false });
  expect(startup.getAttribute("aria-checked")).toBe("false");
  expect(
    screen
      .getByRole("switch", { name: "关闭到系统托盘" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

it.each([
  ["moved", "改用当前程序"],
  ["disabled", "移除登记"],
])("曾读到 %s 但本轮失败，不能据旧值操作系统启动项", async (initial, label) => {
  ipc
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce("系统登记暂不可读")
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce("off")
    .mockResolvedValueOnce(true);
  render(
    <TooltipProvider>
      <WindowPreferences busy={false} />
    </TooltipProvider>,
  );
  expect(await screen.findByRole("button", { name: label })).toHaveProperty(
    "disabled",
    false,
  );
  fireEvent.focus(window);
  await screen.findByText(/系统登记暂不可读/);
  const old = screen.queryByRole("button", { name: label });
  if (old) {
    expect(old).toHaveProperty("disabled", true);
    fireEvent.click(old);
  }
  expect(ipc).toHaveBeenCalledTimes(4);
  expect(screen.getByRole("switch", { name: "关闭到系统托盘" })).toHaveProperty(
    "disabled",
    false,
  );
  const retry = screen.getByRole("button", { name: "重新读取" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  const startup = screen.getByRole("switch", { name: "开机自动启动" });
  expect(startup.getAttribute("aria-checked")).toBe("false");
  expect(document.activeElement).toBe(startup);
});

it.each([true, false])(
  "切开其他设置再回到通用，等待已经发给系统的托盘选择，结果 %s",
  async (success) => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    let enabled = false;
    ipc.mockImplementation(async (name, args) => {
      if (name === "auto_launch") return "off";
      if ((args as { enabled?: boolean }).enabled !== undefined) {
        await gate;
        if (!success) throw "托盘保存失败";
        enabled = true;
      }
      return enabled;
    });
    const view = (
      <TooltipProvider>
        <WindowPreferences busy={false} />
      </TooltipProvider>
    );
    const first = render(view);
    const tray = () => screen.getByRole("switch", { name: "关闭到系统托盘" });
    await waitFor(() => expect(tray()).toHaveProperty("disabled", false));
    fireEvent.click(tray());
    first.unmount();
    render(view);
    const before = ipc.mock.calls.length;
    await act(async () => finish());
    expect(before).toBe(3);
    await waitFor(() => expect(tray()).toHaveProperty("disabled", false));
    expect(ipc).toHaveBeenCalledTimes(5);
    expect(tray().getAttribute("aria-checked")).toBe(String(success));
    if (!success)
      expect(screen.getByRole("alert").textContent).toContain("托盘保存失败");
  },
);
