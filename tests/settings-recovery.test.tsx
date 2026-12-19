// @vitest-environment jsdom
/**
 * 设置页使用模拟回调验证确认流程和快捷键偏好。测试不连接桌面，不创建真实备份或更改用户资料。
 * @author ahui
 */
import { type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { Settings } from "../src/components/settings/Settings";
import { defaults } from "../src/data/defaults";
import type { Zen } from "../src/hooks/useZentao";
import { useUpdates } from "../src/hooks/useUpdates";

type Preferences = ComponentProps<typeof Settings>;
const button = (name: string) => screen.getByRole("button", { name });
const save = vi.fn();
const reset = vi.fn<NonNullable<Preferences["reset"]>>();

/** 只渲染设置自身和公共控件，调用方可替换忙态、当前分组和桌面监听结果。 */
function View(props: Partial<Preferences>) {
  return (
    <TooltipProvider>
      <Settings
        tab="数据"
        data={defaults}
        change={vi.fn()}
        back={vi.fn()}
        clear={vi.fn()}
        save={save}
        updates={useUpdates()}
        busy={false}
        zen={{} as Zen}
        open={vi.fn()}
        openTransfer={vi.fn()}
        shortcutStatus="active"
        drafts={[]}
        saveDrafts={vi.fn()}
        reset={reset}
        {...props}
      />
    </TooltipProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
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

it("统一搜索显示固定的双击 Shift，开关只修改桌面偏好并区分失败和关闭状态", () => {
  const view = render(<View tab="通用" />);
  const row = screen.getByText("统一搜索").closest(".setting-row")!;
  expect(row.textContent).toContain("应用内双击 Shift");
  expect(row.textContent).toContain("全局按住 Ctrl 再双击 Shift");
  const toggle = screen.getByRole("switch", { name: "启用桌面全局搜索" });
  expect(row.contains(toggle)).toBe(true);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(/Ctrl\s*\+\s*K/)).toBeNull();
  fireEvent.click(toggle);
  expect(save).toHaveBeenCalledWith({
    ...defaults,
    globalSearch: { enabled: false },
  });
  view.rerender(<View tab="通用" shortcutStatus="failed" />);
  expect(screen.getByRole("status").textContent).toContain("启用失败");
  expect(screen.getByRole("status").classList.contains("danger")).toBe(true);
  view.rerender(<View tab="通用" shortcutStatus="off" busy />);
  expect(screen.getByRole("status").textContent).toContain("仅在应用内生效");
  expect(toggle.hasAttribute("disabled")).toBe(true);
});

it.each([
  ["恢复默认设置", "settings", "自定义来源、禅道连接和项目规则保持不变"],
  ["恢复内置提示词库", "builtins", "已修改的内置内容会保留副本"],
  ["恢复出厂设置", "factory", "保留 Windows 凭据和自动备份"],
] as const)(
  "%s 必须先确认范围，取消恢复焦点，明确确认才交给工作台",
  async (name, kind, impact) => {
    reset.mockResolvedValue("example.backup");
    render(<View />);
    const trigger = button(name);
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: name + "？" });
    expect(dialog.textContent).toContain(impact);
    expect(dialog.textContent).toContain("备份失败时不会执行恢复");
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(reset).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(button("确认" + name));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(reset).toHaveBeenCalledExactlyOnceWith(kind);
    expect(save).not.toHaveBeenCalled();
  },
);

it("恢复期间锁定确认、关闭和导航，备份失败保留原选择与错误提示，可主动重试", async () => {
  let fail!: (error: Error) => void;
  reset
    .mockReturnValueOnce(
      new Promise<string>((_, reject) => {
        fail = reject;
      }),
    )
    .mockResolvedValueOnce("example.backup");
  render(<View />);
  const back = button("返回");
  fireEvent.click(button("恢复出厂设置"));
  const submit = button("确认恢复出厂设置");
  fireEvent.click(submit);
  fireEvent.click(submit);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(reset).toHaveBeenCalledTimes(1);
  expect(button("关闭").hasAttribute("disabled")).toBe(true);
  expect(button("取消").hasAttribute("disabled")).toBe(true);
  expect(back.hasAttribute("disabled")).toBe(true);
  fail(Error("创建自动备份失败"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "创建自动备份失败",
  );
  expect(reset).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button("确认恢复出厂设置"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(reset).toHaveBeenCalledTimes(2);
  expect(back.hasAttribute("disabled")).toBe(false);
});

it("未接入备份服务或已有写入时，恢复按钮无法发起操作", () => {
  const view = render(<View reset={undefined} />);
  expect(button("恢复默认设置").hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/不支持自动备份/)).toBeTruthy();
  view.rerender(<View busy />);
  for (const name of ["恢复默认设置", "恢复内置提示词库", "恢复出厂设置"]) {
    fireEvent.click(button(name));
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(reset).not.toHaveBeenCalled();
});

it("恢复内置模板时，项目规则映射跟随最新快照，未保存的规则需明确放弃且失败不丢失", async () => {
  const original = defaults.combos[0];
  const copy = { ...original, name: "提交检查副本", id: "my-copy" };
  const rule = {
    name: "项目",
    match: "测试",
    exact: true,
    enabled: true,
    task: original.id,
    bug: original.id,
    materials: [],
  };
  const current = {
    ...defaults,
    integration: { ...defaults.integration, rules: [rule] },
  };
  const next = {
    ...defaults,
    combos: [original, copy],
    integration: {
      ...defaults.integration,
      rules: [{ ...rule, task: copy.id, bug: copy.id }],
    },
  };
  const { rerender, container } = render(
    <View data={current} tab="项目规则" />,
  );
  const blocked = () =>
    container
      .querySelector(".shell.settings")
      ?.getAttribute("data-search-blocked");
  expect(blocked()).toBe("false");
  rerender(<View data={next} tab="项目规则" />);
  expect(
    screen.getByRole("combobox", { name: "任务默认组合" }).textContent,
  ).toContain(copy.name);
  expect(
    screen.getByRole("combobox", { name: "Bug默认组合" }).textContent,
  ).toContain(copy.name);
  expect(blocked()).toBe("false");
  fireEvent.change(screen.getByLabelText("推荐工作区"), {
    target: { value: "未保存名称" },
  });
  expect(blocked()).toBe("true");
  rerender(<View data={next} />);
  fireEvent.click(button("恢复内置提示词库"));
  expect(
    screen.queryByRole("button", { name: "确认恢复内置提示词库" }),
  ).toBeNull();
  expect(button("返回项目规则")).toBeTruthy();
  reset
    .mockRejectedValueOnce(Error("备份未完成"))
    .mockResolvedValueOnce("example.backup");
  fireEvent.click(button("放弃修改并恢复"));
  await screen.findByRole("alert");
  expect(blocked()).toBe("true");
  fireEvent.click(button("取消"));
  rerender(<View tab="项目规则" data={next} />);
  expect(screen.getByDisplayValue("未保存名称")).toBeTruthy();
  rerender(<View data={next} />);
  fireEvent.click(button("恢复内置提示词库"));
  fireEvent.click(button("放弃修改并恢复"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(blocked()).toBe("false");
  rerender(<View tab="项目规则" data={next} />);
  expect(screen.getByDisplayValue(rule.name)).toBeTruthy();
  rerender(<View tab="禅道连接" data={next} />);
  expect(blocked()).toBe("true");
});
