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
import { librarySchema } from "../src/lib/prompts";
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

it("统一搜索文案使用双击 Shift，Esc 和 Ctrl 逗号仍由默认快捷键处理", () => {
  const view = render(<View tab="通用" />);
  const row = screen.getByText("统一搜索").closest(".setting-row")!;
  expect(row.textContent).toContain("双击 Shift");
  expect(row.textContent).not.toContain("全局按住 Ctrl 再双击 Alt");
  expect(screen.queryByRole("switch", { name: "启用桌面全局搜索" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(/Ctrl\s*\+\s*K/)).toBeNull();
  view.rerender(<View tab="通用" shortcutStatus="failed" />);
  expect(
    screen.getByText("统一搜索").closest(".setting-row")?.textContent,
  ).toContain("双击 Shift");
});

it.each([
  ["恢复默认设置", "settings", "自定义来源、任务来源和项目规则保持不变"],
  ["恢复内置提示词库", "builtins", "保留已有正文、名称、排序和关联"],
  ["恢复出厂设置", "factory", "保留 Windows 凭据和自动备份"],
] as const)(
  "%s 必须先确认范围，取消恢复焦点，明确确认才交给工作台",
  async (name, kind, impact) => {
    reset.mockResolvedValue("example.backup");
    // 只有真实存在缺项时才有内置恢复确认，其余两种重置的确认边界保持不变。
    const source =
      kind === "builtins"
        ? { ...defaults, shortcutIds: defaults.shortcutIds.slice(1) }
        : defaults;
    render(<View data={source} />);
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
    if (kind === "builtins")
      expect(reset).toHaveBeenCalledExactlyOnceWith(
        kind,
        expect.objectContaining({
          source,
          changed: true,
          data: expect.objectContaining({
            shortcutIds: [...source.shortcutIds, defaults.shortcutIds[0]],
          }),
        }),
      );
    else expect(reset).toHaveBeenCalledExactlyOnceWith(kind);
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
  // 危险确认不提供重复的关闭叉。保存期间 Esc 和唯一取消入口都不可绕过提交锁。
  expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
  expect(button("取消").hasAttribute("disabled")).toBe(true);
  expect(back.hasAttribute("disabled")).toBe(true);
  // 原生按钮被禁用会让提交焦点离开。在失败后应安全回到取消，不能默认再执行恢复。
  button("取消").blur();
  fail(Error("创建自动备份失败"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "创建自动备份失败",
  );
  expect(document.activeElement).toBe(button("取消"));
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
    shortcutIds: defaults.shortcutIds.slice(1),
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
  rerender(<View tab="任务来源" data={next} />);
  expect(blocked()).toBe("true");
});

it("缺项为零时只显示结果，不要求放弃尚未保存的规则，也不调用重置", async () => {
  const view = render(<View tab="项目规则" />);
  fireEvent.click(button("新增"));
  fireEvent.change(screen.getByLabelText("匹配内容"), {
    target: { value: "保留这个匹配" },
  });
  view.rerender(<View />);
  fireEvent.click(button("恢复内置提示词库"));
  const modal = screen.getByRole("dialog");
  expect(modal.textContent).toContain("内置内容已齐全");
  expect(modal.textContent).not.toContain("放弃");
  expect(modal.textContent).not.toContain("将先在本机备份");
  expect(document.activeElement).toBe(button("知道了"));
  fireEvent.click(button("知道了"));
  expect(reset).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  view.rerender(<View tab="项目规则" />);
  expect(screen.getByDisplayValue("保留这个匹配")).toBeTruthy();
});
it("确认补齐前数据已变化，不向最新库套用旧计划", async () => {
  const view = render(
    <View data={{ ...defaults, shortcutIds: defaults.shortcutIds.slice(1) }} />,
  );
  fireEvent.click(button("恢复内置提示词库"));
  expect(screen.getByRole("dialog").textContent).toContain("快捷追问 · ");
  view.rerender(
    <View data={{ ...defaults, shortcutIds: defaults.shortcutIds.slice(2) }} />,
  );
  expect(screen.getByRole("dialog").textContent).toContain("已变化");
  expect(
    screen.queryByRole("button", { name: "确认恢复内置提示词库" }),
  ).toBeNull();
  fireEvent.click(button("知道了"));
  expect(reset).not.toHaveBeenCalled();
});

/** 旧库和恢复文件不承诺不同规则里的资料 ID 全局唯一，编辑不能靠单个 ID 猜测行。 */
it("旧资料重复标识时，冲突回焦、编辑和移除仅作用于当前规则的实际行", () => {
  const data = structuredClone(defaults);
  const id = crypto.randomUUID();
  data.integration.rules = ["甲", "乙"].map((name, index) => ({
    name,
    match: name,
    enabled: true,
    exact: true,
    task: "",
    bug: "",
    materials: Array.from({ length: index + 1 }, (_, i) => ({
      id,
      name: name + i,
      variable: "资料",
      value: "D:\\合成\\" + name + i,
    })),
  }));
  render(<View tab="项目规则" data={data} />);
  const fields = screen.getAllByLabelText("对应变量");
  expect(new Set(fields.map((el) => el.id)).size).toBe(3);
  fireEvent.click(button("保存规则"));
  expect(save).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(fields[1]);
  expect(screen.getByRole("alert").textContent).toMatch(/乙0.*乙1/);
  fireEvent.change(fields[2], { target: { value: "其他说明" } });
  expect(fields[1]).toHaveProperty("value", "资料");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(screen.getAllByLabelText("资料名称")[1], {
    target: { value: "更名" },
  });
  fireEvent.change(screen.getAllByLabelText("资料路径或链接")[1], {
    target: { value: "示例新正文" },
  });
  fireEvent.click(button("移除项目资料 · 规则 2 第 1 条 · 更名"));
  expect(screen.getAllByLabelText("对应变量")).toHaveLength(2);
  expect(document.activeElement).toHaveProperty("value", "乙1");
  fireEvent.click(button("保存规则"));
  expect(
    save.mock.calls[0][0].integration.rules.map(
      (r: (typeof data.integration.rules)[number]) => r.materials,
    ),
  ).toEqual([
    data.integration.rules[0].materials,
    [{ ...data.integration.rules[1].materials[1], variable: "其他说明" }],
  ]);
});

it("保存规则期间整组等待，失败恢复原填写与新增删除入口", () => {
  const page = render(<View tab="项目规则" />);
  fireEvent.click(button("新增"));
  const name = screen.getByLabelText("推荐工作区");
  fireEvent.change(name, { target: { value: "工作区甲" } });
  fireEvent.change(screen.getByLabelText("匹配内容"), {
    target: { value: "甲" },
  });
  fireEvent.click(button("保存规则"));
  page.rerender(<View tab="项目规则" busy />);
  const actions = [
    name,
    button("新增"),
    button("添加资料"),
    screen.getByRole("button", { name: /移除这条项目规则/ }),
    button("保存规则"),
  ];
  expect(actions.every((el) => el.matches(":disabled"))).toBe(true);
  page.rerender(<View tab="项目规则" />);
  expect(name).toHaveProperty("value", "工作区甲");
  expect(actions.every((el) => !el.matches(":disabled"))).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
});

it("编辑已有资料时允许连续输入词间空格，仅首尾空白不触发放弃确认", () => {
  const back = vi.fn();
  const data = structuredClone(defaults);
  data.integration.rules = [
    {
      name: "示例",
      match: "项目",
      enabled: true,
      exact: true,
      task: "",
      bug: "",
      materials: [
        {
          id: crypto.randomUUID(),
          name: "说明",
          variable: "API",
          value: "示例资料",
        },
      ],
    },
  ];
  render(<View tab="项目规则" data={librarySchema.parse(data)} back={back} />);
  const variable = screen.getByLabelText("对应变量");
  fireEvent.change(variable, { target: { value: "API " } });
  expect(variable).toHaveProperty("value", "API ");
  fireEvent.change(variable, { target: { value: "API 文档" } });
  expect(variable).toHaveProperty("value", "API 文档");
  fireEvent.change(variable, { target: { value: "  API  " } });
  fireEvent.click(button("返回"));
  expect(back).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});
