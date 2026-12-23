// @vitest-environment jsdom
/** 原生端负责只读重试，页面只接收一次恢复结果。@author ahui */
import { StrictMode } from "react";
import { toast } from "sonner";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { defaults } from "../src/data/defaults";
import { useZentao } from "../src/hooks/useZentao";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));

const desktop = vi.mocked(invoke);
const config = {
  ...defaults.integration,
  enabled: true,
  server: "https://zentao.example.invalid",
  remember: true,
  binding: "9b3f83e0-b87c-4ac5-a460-cf9fd7a5fdd2",
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(toast, "error").mockReturnValue("mock");
  desktop.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("原生校验最终失败只提示一次，严格模式也不重复整笔登录", async () => {
  desktop.mockRejectedValue("连接暂时失败");
  const { result } = renderHook(() => useZentao(config, vi.fn()), {
    wrapper: StrictMode,
  });

  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(result.current.error).toBe("连接暂时失败");
  expect(toast.error).toHaveBeenCalledExactlyOnceWith("连接暂时失败");

  expect(desktop).toHaveBeenCalledTimes(1);
  expect(desktop).toHaveBeenCalledWith("zen_login", {
    input: expect.objectContaining({ restore: true, server: config.server }),
  });
});

it("已授权的 HTTP 账号由原生端恢复，页面不提供口令或假定授权", async () => {
  const server = "http://example.invalid:83/zentao";
  desktop.mockResolvedValueOnce({
    account: "ahui",
    name: "ahui",
    server,
    generation: 1,
  });
  const { result } = renderHook(() =>
    useZentao({ ...config, server }, vi.fn()),
  );

  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(result.current.session?.account).toBe("ahui");

  expect(desktop).toHaveBeenCalledTimes(1);
  expect(desktop).toHaveBeenCalledWith("zen_login", {
    input: {
      server,
      binding: config.binding,
      remember: true,
      restore: true,
      allow_http: false,
      account: "",
      password: "",
    },
  });
  expect(result.current.error).toBe("");
  expect(toast.error).not.toHaveBeenCalled();
});

it("主动退出后旧恢复结果不再回填或重复提示", async () => {
  let finish!: (value: unknown) => void;
  desktop
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(undefined);
  const { result } = renderHook(() => useZentao(config, vi.fn()));
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  await act(async () => {
    await result.current.logout(true);
    finish({ account: "demo", server: config.server, generation: 1 });
  });
  expect(result.current.session).toBeUndefined();
  expect(result.current.error).toBe("");
  expect(toast.error).not.toHaveBeenCalled();
  expect(desktop.mock.calls.map(([command]) => command)).toEqual([
    "zen_login",
    "zen_sign_out",
  ]);
});
