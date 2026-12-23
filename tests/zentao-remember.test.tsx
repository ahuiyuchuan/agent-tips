// @vitest-environment jsdom
/** 回归验证已记住的禅道凭据在登录表单重挂载后由系统凭据入口恢复。@author ahui */
import { type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { invoke } from "@tauri-apps/api/core";
import { Settings } from "../src/components/settings/Settings";
import { defaults } from "../src/data/defaults";
import type { Zen } from "../src/hooks/useZentao";
import { useUpdates } from "../src/hooks/useUpdates";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));

type Preferences = ComponentProps<typeof Settings>;
const desktop = vi.mocked(invoke);
const binding = "d2719d2b-5578-4c51-bcc4-d8fac1984420";
const data = {
  ...defaults,
  integration: {
    ...defaults.integration,
    enabled: true,
    server: "https://zentao.example.invalid",
    remember: true,
    binding,
  },
};

function View(props: Partial<Preferences>) {
  return (
    <TooltipProvider>
      <Settings
        tab="任务来源"
        data={data}
        change={vi.fn()}
        back={vi.fn()}
        clear={vi.fn()}
        save={vi.fn().mockResolvedValue(true)}
        updates={useUpdates()}
        busy={false}
        zen={{ logout: vi.fn() } as unknown as Zen}
        open={vi.fn()}
        openTransfer={vi.fn()}
        shortcutStatus="active"
        drafts={[]}
        saveDrafts={vi.fn()}
        {...props}
      />
    </TooltipProvider>
  );
}

beforeEach(() => {
  desktop.mockReset().mockResolvedValue({
    account: "ahui",
    password: "remembered-secret",
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("记忆开启时从绑定的系统凭据恢复账号和密码输入", async () => {
  render(<View />);
  expect(screen.queryByRole("button", { name: "退出登录" })).toBeNull();
  await waitFor(() => {
    expect(screen.getByLabelText("登录账号")).toHaveProperty("value", "ahui");
    expect(screen.getByLabelText("登录密码")).toHaveProperty(
      "value",
      "remembered-secret",
    );
  });
  expect(desktop).toHaveBeenCalledWith("zen_remembered_credentials", {
    server: data.integration.server,
    binding,
  });
});

it("关闭账号密码记忆时只删除持久凭据，保留当前表单输入", async () => {
  const save = vi.fn().mockResolvedValue(true);
  render(<View save={save} />);
  await waitFor(() => {
    expect(screen.getByLabelText("登录账号")).toHaveProperty("value", "ahui");
    expect(screen.getByLabelText("登录密码")).toHaveProperty(
      "value",
      "remembered-secret",
    );
  });

  fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));

  await waitFor(() =>
    expect(desktop).toHaveBeenCalledWith("zen_forget_credentials", undefined),
  );
  expect(screen.getByLabelText("登录账号")).toHaveProperty("value", "ahui");
  expect(screen.getByLabelText("登录密码")).toHaveProperty(
    "value",
    "remembered-secret",
  );
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      integration: expect.objectContaining({
        remember: false,
        binding: undefined,
      }),
    }),
  );
});

it("关闭记忆后，迟到的系统凭据读取不能覆盖用户当前输入", async () => {
  let resolveCredentials!: (value: {
    account: string;
    password: string;
  }) => void;
  desktop.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveCredentials = resolve;
    }) as ReturnType<typeof invoke>,
  );
  render(<View />);

  const account = screen.getByLabelText("登录账号");
  const password = screen.getByLabelText("登录密码");
  fireEvent.change(account, { target: { value: "current-account" } });
  fireEvent.change(password, { target: { value: "current-password" } });
  fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));

  resolveCredentials({ account: "stale-account", password: "stale-password" });
  await waitFor(() =>
    expect(desktop).toHaveBeenCalledWith("zen_forget_credentials", undefined),
  );
  expect(account).toHaveProperty("value", "current-account");
  expect(password).toHaveProperty("value", "current-password");
});

it("已保存凭据回填后直接离开，不提示放弃口令编辑", async () => {
  const back = vi.fn();
  render(<View back={back} />);
  await waitFor(() =>
    expect(screen.getByLabelText("登录密码")).toHaveProperty(
      "value",
      "remembered-secret",
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "返回" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(back).toHaveBeenCalledOnce();
});

it("已保存凭据回填后切换设置页，不提示放弃口令编辑", async () => {
  const change = vi.fn();
  render(<View change={change} />);
  await waitFor(() =>
    expect(screen.getByLabelText("登录密码")).toHaveProperty(
      "value",
      "remembered-secret",
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "通用" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(change).toHaveBeenCalledWith("通用");
});

it("记忆关闭时不读取或恢复凭据", async () => {
  render(
    <View
      data={{
        ...data,
        integration: { ...data.integration, remember: false },
      }}
    />,
  );
  await waitFor(() => expect(desktop).not.toHaveBeenCalled());
  expect(screen.getByLabelText("登录账号")).toHaveProperty("value", "");
  expect(screen.getByLabelText("登录密码")).toHaveProperty("value", "");
});

it("记住账号密码重新认证成功后保留掩码并可直接返回", async () => {
  const back = vi.fn();
  const login = vi.fn().mockResolvedValue({
    account: "ahui",
    name: "ahui",
    server: data.integration.server,
    generation: 2,
    binding,
  });
  desktop.mockResolvedValueOnce({
    account: "ahui",
    password: "remembered-secret",
  });
  render(
    <View
      back={back}
      zen={
        { login, session: { account: "ahui", name: "示例" } } as unknown as Zen
      }
    />,
  );

  await waitFor(() =>
    expect(screen.getByLabelText("登录密码")).toHaveProperty(
      "value",
      "remembered-secret",
    ),
  );
  const field = screen.getByLabelText("登录密码");
  fireEvent.change(field, { target: { value: "edited-example" } });
  fireEvent.click(screen.getByRole("button", { name: "重新认证" }));
  await waitFor(() => expect(field.matches(":disabled")).toBe(false));
  expect(field).toHaveProperty("value", "edited-example");

  fireEvent.click(screen.getByRole("button", { name: "返回" }));

  expect(login).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(back).toHaveBeenCalledOnce();
});

it("手动修改已回填口令且认证失败时仍保护输入，恢复原值后不再拦截", async () => {
  const back = vi.fn();
  const login = vi.fn().mockRejectedValue("连接失败");
  render(<View back={back} zen={{ login } as unknown as Zen} />);
  const field = await screen.findByDisplayValue("remembered-secret");
  fireEvent.change(field, { target: { value: "edited-example" } });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await waitFor(() => expect(field.matches(":disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(back).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
  expect(field).toHaveProperty("value", "edited-example");
  fireEvent.change(field, { target: { value: "remembered-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(back).toHaveBeenCalledOnce();
});

it("HTTP 已登录回填后可返回，切换站点和账号不借用原目标口令", async () => {
  const server = "http://zentao.example.invalid";
  const back = vi.fn();
  render(
    <View
      back={back}
      data={{ ...data, integration: { ...data.integration, server } }}
      zen={
        { session: { account: "ahui", name: "示例", server } } as unknown as Zen
      }
    />,
  );
  const field = await screen.findByDisplayValue("remembered-secret");
  const account = screen.getByLabelText("登录账号");
  const address = screen.getByLabelText("服务器地址");
  fireEvent.change(account, { target: { value: "other" } });
  expect(field).toHaveProperty("value", "");
  fireEvent.change(account, { target: { value: "ahui" } });
  fireEvent.change(address, { target: { value: server + "/other" } });
  expect(field).toHaveProperty("value", "");
  fireEvent.change(address, { target: { value: server } });
  expect(field).toHaveProperty("value", "remembered-secret");
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(back).toHaveBeenCalledOnce();
});
