// @vitest-environment jsdom
/** 回归验证已记住的禅道凭据在登录表单重挂载后由系统凭据入口恢复。@author ahui */
import { type ComponentProps, useState } from "react";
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

function View({ zen, ...props }: Partial<Preferences>) {
  // 复用同一窗口状态，设置子页切换会卸载表单，补救步骤由外层会话持有。
  const [connectionIssue, setConnectionIssue] =
    useState<Zen["connectionIssue"]>();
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
        zen={
          {
            logout: vi.fn(),
            ...zen,
            connectionIssue,
            setConnectionIssue,
          } as Zen
        }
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
    undefined,
    // 偏好错误要在重试旁显示，不能再让工作台发第二条遮住按钮的浮动错误。
    expect.objectContaining({ onFailure: expect.any(Function) }),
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

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "关闭记忆按步骤重试，偏好成功 %s、系统清理成功 %s",
  async (saved, removed) => {
    const save = vi.fn().mockResolvedValueOnce(saved).mockResolvedValue(true);
    render(<View save={save} />);
    const secret = await screen.findByDisplayValue("remembered-secret");
    if (!removed) desktop.mockRejectedValueOnce("系统凭据删除失败");
    fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));
    await waitFor(() =>
      expect(desktop).toHaveBeenCalledWith("zen_forget_credentials", undefined),
    );
    if (!saved || !removed) {
      const retry = await screen.findByRole("button", { name: "重试关闭记忆" });
      if (!saved)
        expect(screen.getByRole("alert").textContent).toContain("偏好未保存");
      if (!removed)
        expect(screen.getByRole("alert").textContent).toContain(
          "系统凭据未删除",
        );
      fireEvent.click(retry);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "重试关闭记忆" }),
        ).toBeNull(),
      );
    }
    expect(save).toHaveBeenCalledTimes(saved ? 1 : 2);
    expect(
      desktop.mock.calls.filter(([cmd]) => cmd === "zen_forget_credentials"),
    ).toHaveLength(removed ? 1 : 2);
    expect(secret).toHaveProperty("value", "remembered-secret");
    expect(desktop.mock.calls.some(([cmd]) => cmd === "zen_login")).toBe(false);
  },
);

it("改地址失焦才提示，原会话保留，补存登录设置不重新提交密码", async () => {
  const original = {
    account: "ahui",
    name: "示例",
    server: data.integration.server,
    generation: 1,
  };
  const next = "https://example.invalid/zentao";
  const login = vi
    .fn()
    .mockResolvedValue({ ...original, server: next, generation: 2, binding });
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  render(
    <View save={save} zen={{ session: original, login } as unknown as Zen} />,
  );
  await screen.findByDisplayValue("remembered-secret");
  const field = screen.getByLabelText("服务器地址");
  for (const invalid of [
    next + "?a",
    next + "#b",
    "https://name@example.invalid",
    "",
  ]) {
    fireEvent.change(field, { target: { value: invalid } });
    expect(field.getAttribute("aria-invalid")).toBe("false");
    fireEvent.blur(field);
    expect(field.getAttribute("aria-describedby")).toBe("zen-server-error");
    expect(screen.getByRole("button", { name: "测试连接" })).toHaveProperty(
      "disabled",
      true,
    );
  }
  expect(screen.getByText(/待办仍来自原会话/)).toBeTruthy();
  fireEvent.change(field, { target: { value: next } });
  expect(field.hasAttribute("aria-describedby")).toBe(false);
  expect(screen.getByLabelText("登录密码")).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "isolated-test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "重新认证" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "重试保存连接设置" }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(login).toHaveBeenCalledOnce();
  expect(save.mock.calls[1][0].integration).toMatchObject({
    server: next,
    binding,
  });
  expect(JSON.stringify(save.mock.calls[1])).not.toContain("isolated-test");
});

/** 记忆失败的补救入口跨设置子页，但用户名和口令输入不得依靠该入口保存。 */
it.each([
  [false, false],
  [true, false],
  [false, true],
])(
  "关闭记忆后切页，只保留失败步骤（偏好已写 %s，凭据已删 %s）",
  async (saved, removed) => {
    const save = vi.fn().mockResolvedValueOnce(saved).mockResolvedValue(true);
    const { rerender } = render(<View save={save} />);
    await screen.findByDisplayValue("remembered-secret");
    if (!removed) desktop.mockRejectedValueOnce("系统清理失败");
    fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));
    const retry = () => screen.getByRole("button", { name: "重试关闭记忆" });
    await waitFor(() => expect(retry().matches(":disabled")).toBe(false));
    const stored = saved
      ? {
          ...data,
          integration: {
            ...data.integration,
            remember: false,
            binding: undefined,
          },
        }
      : data;
    rerender(<View tab="项目规则" data={stored} save={save} />);
    rerender(<View data={stored} save={save} />);
    expect(screen.queryByDisplayValue("remembered-secret")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      saved ? "已关闭本机记忆偏好" : "偏好未保存",
    );
    fireEvent.click(retry());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(save).toHaveBeenCalledTimes(saved ? 1 : 2);
    expect(
      desktop.mock.calls.filter(([cmd]) => cmd === "zen_forget_credentials"),
    ).toHaveLength(removed ? 1 : 2);
    expect(
      desktop.mock.calls.filter(
        ([cmd]) => cmd === "zen_remembered_credentials",
      ),
    ).toHaveLength(1);
  },
);

it("新认证的连接偏好写入失败后，切页仍能补存，显式关闭记忆也能清理本次授权", async () => {
  const start = {
    ...data,
    integration: { ...data.integration, remember: false, binding: undefined },
  };
  const login = vi.fn().mockResolvedValue({
    server: data.integration.server,
    account: "demo",
    generation: 2,
    binding,
  });
  const target = { login } as unknown as Zen;
  const save = vi.fn().mockResolvedValue(false);
  const { rerender } = render(<View zen={target} data={start} save={save} />);
  fireEvent.change(screen.getByLabelText("登录账号"), {
    target: { value: "demo" },
  });
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "demo-input" },
  });
  const remember = () => screen.getByRole("switch", { name: "记住账号和密码" });
  fireEvent.click(remember());
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  const retry = () => screen.getByRole("button", { name: "重试保存连接设置" });
  await waitFor(() => expect(retry().matches(":disabled")).toBe(false));
  rerender(<View tab="项目规则" zen={target} data={start} save={save} />);
  rerender(<View zen={target} data={start} save={save} />);
  expect(retry().matches(":disabled")).toBe(false);
  expect(screen.getByLabelText("登录密码")).toHaveProperty("value", "");
  expect(remember().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(remember());
  await waitFor(() =>
    expect(desktop).toHaveBeenCalledWith("zen_forget_credentials", undefined),
  );
  expect(save).toHaveBeenCalledOnce();
  expect(login).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "重试保存连接设置" })).toBeNull();
});

it("自动回填后只关闭记忆，不把保留下来的显示值误判成新输入", async () => {
  const back = vi.fn();
  render(<View back={back} />);
  const field = await screen.findByDisplayValue("remembered-secret");
  fireEvent.click(screen.getByRole("switch", { name: "记住账号和密码" }));
  await waitFor(() => expect(field.matches(":disabled")).toBe(false));
  expect(field).toHaveProperty("value", "remembered-secret");
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(back).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("停用集成写入失败，保留手填口令并说明已结束的会话", async () => {
  const logout = vi.fn().mockResolvedValue(undefined);
  const save = vi.fn().mockResolvedValue(false);
  render(
    <View
      data={{ ...data, integration: { ...data.integration, remember: false } }}
      save={save}
      zen={
        {
          logout,
          session: { account: "示例", server: data.integration.server },
        } as unknown as Zen
      }
    />,
  );
  const secret = screen.getByLabelText("登录密码");
  fireEvent.change(secret, { target: { value: "synthetic-input" } });
  fireEvent.click(screen.getByRole("switch", { name: "启用禅道集成" }));
  await screen.findByText(/已结束.*停用设置未保存/);
  expect(secret).toHaveProperty("value", "synthetic-input");
  expect(logout).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).not.toContain(
    "synthetic-input",
  );
});

/** 退出会清除未记忆的本次手填口令，必须先走同一个已有风险确认，取消不能发送注销。 */
it("未记忆时退出登录会先保护本次手工输入，取消不清空也不注销", () => {
  const logout = vi.fn();
  const guard = vi.fn();
  render(
    <View
      data={{ ...data, integration: { ...data.integration, remember: false } }}
      guardSession={guard}
      zen={
        {
          session: { account: "demo", server: data.integration.server },
          logout,
        } as unknown as Zen
      }
    />,
  );
  const field = screen.getByLabelText("登录密码");
  fireEvent.change(field, { target: { value: "temporary-input" } });
  fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
  expect(guard).toHaveBeenCalledWith(
    expect.any(Function),
    expect.stringContaining("尚未提交的口令"),
  );
  expect(logout).not.toHaveBeenCalled();
  expect(field).toHaveProperty("value", "temporary-input");
});

it("测试连接只向当前地址请求一次，失败就地保留，修正后移除旧错误", async () => {
  render(<View />);
  await screen.findByDisplayValue("remembered-secret");
  desktop.mockRejectedValueOnce("站点暂不可访问");
  const button = screen.getByRole("button", { name: "测试连接" });
  fireEvent.click(button);
  fireEvent.click(button);
  const error = await screen.findByRole("alert");
  expect(error.textContent).toContain("站点暂不可访问");
  expect(error.closest("fieldset")).toBe(button.closest("fieldset"));
  expect(desktop.mock.calls.filter(([cmd]) => cmd === "zen_test")).toEqual([
    ["zen_test", { server: data.integration.server }],
  ]);
  fireEvent.change(screen.getByLabelText("服务器地址"), {
    target: { value: "https://example.invalid/zt" },
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

/** 与自动回填区分，未提交的手填内容在设置目录切换前需要保护。 */
it("手填口令切换设置子页时取消回原入口，确认才切换", async () => {
  const change = vi.fn();
  render(<View change={change} />);
  const field = await screen.findByDisplayValue("remembered-secret");
  fireEvent.change(field, { target: { value: "edited-example" } });
  const tab = screen.getByRole("button", { name: "通用" });
  tab.focus();
  fireEvent.click(tab);
  const cancel = screen.getByRole("button", { name: "继续编辑" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.keyDown(cancel, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(tab));
  expect(field).toHaveProperty("value", "edited-example");
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(tab);
  fireEvent.click(screen.getByRole("button", { name: "放弃并切换" }));
  expect(change).toHaveBeenCalledExactlyOnceWith("通用");
});
