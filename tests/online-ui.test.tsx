// @vitest-environment jsdom
/** @author ahui 仅本地验证组件，不访问系统凭据及网络。 */
import { beforeEach, afterEach, it, vi, expect } from "vitest";
import {
  act,
  fireEvent,
  screen,
  render,
  cleanup,
  within,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { PromptLibraryPage } from "../src/components/prompts/PromptLibraryPage";
import { PromptDiffDialog } from "../src/components/prompts/PromptDiffDialog";
import { requestFor } from "../src/lib/online/import";
import { defaults } from "../src/data/defaults";
import { parseCatalog, type OnlineStatus } from "../src/lib/online/catalog";
import type { OnlineLibrary } from "../src/hooks/useOnlinePrompts";

// 仅替换桌面 IPC，菜单、帮助去重、焦点和详情试填均使用生产组件与真实目录解析。
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

// 测试数据内联生成，避免依赖本地构建目录和远端最新内容。最后一条只供组合依赖，不单独展示。
const common = {
  version: 1,
  category: "复核",
  author: "demo",
  tags: ["API", "兼容性"],
  description: "核实实际变化",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
const prompts = ["接口变更影响检查", "最小范围修复", "回归步骤"].map(
  (name, i) => ({
    ...common,
    name,
    id: "00000000-0000-4000-8000-00000000000" + i,
    body: i === 0 ? "请检查 {{检查范围}}\n{{补充需求?}}" : name,
    ...(i === 2 ? { dependencyOnly: true } : {}),
  }),
);
const catalog = parseCatalog({
  schemaVersion: 1,
  revision: "demo",
  updatedAt: "2026-01-01",
  prompts,
  combinations: [
    {
      ...common,
      name: "线上 Bug 定位与回归",
      id: "00000000-0000-4000-8000-000000000005",
      ids: prompts.map((p) => p.id),
    },
  ],
});
const source = {
  id: "official",
  name: "官方精选",
  url: "https://example.org/catalog.json",
  auth: "none" as const,
  hasToken: false,
  home: "https://example.org/",
  feedback: "https://example.org/feedback",
};
const team = {
  id: "team",
  name: "研发组",
  url: "https://team.example.org/catalog.json",
  auth: "bearer" as const,
  hasToken: true,
};
const settings = {
  enabled: true,
  autoRefresh: true,
  current: "official",
  sources: [source, team],
};
const config = {
  settings,
  views: new Map(),
  source,
  catalog,
  refresh: vi.fn(),
  configure: vi.fn(),
  saveSource: vi.fn().mockResolvedValue(settings),
  deleteSource: vi.fn(),
  testSource: vi.fn(),
  cancelTest: vi.fn(),
  errorKind: undefined,
  open: vi.fn(),
  busy: false,
  loading: false,
  refreshing: false,
  preview: true,
  checkedAt: 0,
  error: undefined,
};
const work = {
  save: vi.fn(),
  copy: vi.fn(),
  useItems: vi.fn(),
  viewLocal: vi.fn(),
  onCheckUpdate: vi.fn(),
  busy: false,
};
function View({
  cfg = config,
  state = "添加",
  scope,
  hasMain,
}: {
  scope?: string;
  hasMain?: boolean;
  cfg?: OnlineLibrary;
  state?: OnlineStatus;
}) {
  const [active, setActive] = useState(false);
  return (
    <TooltipProvider>
      <PromptLibraryPage
        active={active}
        setActive={setActive}
        online={cfg}
        scope={scope}
        hasMain={hasMain}
        status={() => state}
        {...work}
      >
        <input placeholder="local" />
      </PromptLibraryPage>
    </TooltipProvider>
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
const click = (el: HTMLElement) => fireEvent.click(el);
const input = (node: HTMLElement, value: string) =>
  fireEvent.change(node, { target: { value } });
/** 使用真实 Radix 菜单的键盘路径，覆盖从抽屉行进入下一层时的焦点交接。 */
async function sourceAction(name: string) {
  const trigger = button("研发组的更多操作");
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  const entry = await screen.findByRole("menuitem", { name });
  entry.focus();
  fireEvent.keyDown(entry, { key: "Enter" });
}
beforeEach(() => {
  config.views.clear();
  vi.clearAllMocks();
  invoke.mockResolvedValue(undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("offline");
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
/** 从用户可访问的菜单触发器进入，确保当前来源变化会销毁旧菜单及绑定的操作。 */
async function openSourceMenu() {
  const trigger = button("当前来源的更多操作");
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  return within(await screen.findByRole("menu"));
}
const internal: OnlineLibrary = {
  ...config,
  source: team,
  settings: { ...settings, current: team.id },
  preview: false,
};
it("同一在线行逐个鼠标经过与移出，提示准确且状态变化不沿用旧文案", async () => {
  const app = render(<View />);
  click(tab("在线提示词库"));
  const row = within(
    screen.getByRole("group", { name: "接口变更影响检查的操作" }),
  );
  const tips = [
    "更换工作台主提示词，保留其他片段",
    "保留当前内容，追加到组合末尾",
    "保存一份可独立编辑的本地副本",
    "更多操作",
  ];
  const buttons = row.getAllByRole("button");
  expect(buttons).toHaveLength(tips.length);
  for (const [index, control] of buttons.entries()) {
    expect(control.hasAttribute("title")).toBe(false);
    if (!control.textContent)
      expect(control.getAttribute("aria-label")).toBeTruthy();
    fireEvent.pointerMove(control, { pointerType: "mouse" });
    await waitFor(() =>
      expect(screen.getByRole("tooltip").textContent).toBe(tips[index]),
    );
    fireEvent.pointerLeave(control);
    expect(screen.queryByRole("tooltip")).toBeNull();
  }
  const save = buttons[2];
  fireEvent.pointerMove(save, { pointerType: "mouse" });
  await screen.findByRole("tooltip");
  for (const [state, text] of [
    ["已添加", "查看已保存的本地版本"],
    ["有更新", "对比在线版本和本地版本"],
    ["本地已修改", "本地副本已修改，查看差异"],
    ["存在差异", "在线和本地均有变化，查看差异"],
  ] as const) {
    app.rerender(<View state={state} />);
    expect(
      row.getByRole("button", { name: state + " · 接口变更影响检查" }),
    ).toBe(save);
    expect(screen.getByRole("tooltip").textContent).toBe(text);
  }
  app.unmount();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("停用在线库只保留一个来源管理入口，可在无网络时继续打开添加表单", () => {
  render(
    <View cfg={{ ...config, settings: { ...settings, enabled: false } }} />,
  );
  click(tab("在线提示词库"));
  expect(screen.getByText("在线提示词库已关闭")).toBeTruthy();
  click(button("管理来源"));
  click(button("添加来源"));
  expect(document.activeElement).toBe(screen.getByLabelText("目录文件地址"));
  expect(config.refresh).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("顶部官方菜单独立于条目操作，贡献帮助只传固定目标，搜索内容不外送", async () => {
  render(<View />);
  expect(
    screen.queryByRole("button", { name: "当前来源的更多操作" }),
  ).toBeNull();
  click(tab("在线提示词库"));
  input(screen.getByRole("textbox"), "内部查询示例");
  expect(invoke).not.toHaveBeenCalled();
  const menu = await openSourceMenu();
  expect(menu.getAllByRole("menuitem").map((row) => row.textContent)).toEqual([
    "如何贡献提示词",
    "查看来源仓库",
    "反馈问题",
  ]);
  click(menu.getByText("如何贡献提示词"));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  expect(invoke).toHaveBeenCalledWith("open_help", { target: "contribute" });
  expect(config.open).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("内部查询示例")).toBeTruthy();
});

it("帮助菜单和抽屉用外链图标标示去向，展开时不自动联网", async () => {
  render(<View />);
  click(tab("在线提示词库"));
  const menu = await openSourceMenu();
  expect(menu.getByText("如何贡献提示词").querySelector("svg")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  click(button("管理来源"));
  const example = await screen.findByRole("button", { name: "查看并下载示例" });
  expect(example.querySelector("svg")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  click(example);
  expect(invoke).toHaveBeenCalledWith("open_help", { target: "example" });
  expect(fetch).not.toHaveBeenCalled();
});

it("切换来源使旧外链操作失效，企业来源无外链时隐藏菜单", async () => {
  const v = render(<View />);
  click(tab("在线提示词库"));
  const old = (await openSourceMenu()).getByText("查看来源仓库");
  v.rerender(<View cfg={internal} />);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  click(old);
  expect(config.open).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "当前来源的更多操作" }),
  ).toBeNull();
  expect(button("接口变更影响检查的更多操作")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  ["home", "查看来源仓库"],
  ["feedback", "反馈问题"],
] as const)(
  "企业只展示已配置的 %s，操作按当前来源身份打开",
  async (kind, label) => {
    const current = { ...team, [kind]: "https://team.example.org/share" };
    const cfg = {
      ...internal,
      source: current,
      settings: { ...settings, current: team.id, sources: [source, current] },
    };
    render(<View cfg={cfg} />);
    click(tab("在线提示词库"));
    const menu = await openSourceMenu();
    expect(
      menu.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([label]);
    click(menu.getByRole("menuitem", { name: label }));
    expect(config.open).toHaveBeenCalledWith(kind);
    expect(invoke).not.toHaveBeenCalled();
  },
);

it("认证失败后不可见私有内容，编辑来源直接定位原配置，不回显凭据", async () => {
  const cfg = {
    ...internal,
    catalog: undefined,
    errorKind: "AUTH",
    error: "请重新验证令牌",
  };
  render(<View cfg={cfg} />);
  click(tab("在线提示词库"));
  expect(screen.queryByText(/上次成功/)).toBeNull();
  expect(screen.queryByText("接口变更影响检查")).toBeNull();
  expect(screen.queryByRole("button", { name: "重新获取" })).toBeNull();
  click(button("如何申请令牌"));
  expect(invoke).toHaveBeenCalledWith("open_help", { target: "bearer" });
  click(button("编辑来源"));
  const dialog = within(screen.getByRole("dialog", { name: "编辑来源" }));
  expect(document.activeElement).toBe(dialog.getByDisplayValue(team.url));
  expect(dialog.getByDisplayValue(team.name)).toBeTruthy();
  expect(
    (dialog.getByLabelText("只读访问令牌") as HTMLInputElement).value,
  ).toBe("");
  expect(config.configure).not.toHaveBeenCalled();
});

it("临时网络故障保留有效缓存，重试不自动打开来源；官方配置无编辑入口", () => {
  const cfg = { ...internal, errorKind: "NETWORK", error: "暂时无法访问目录" };
  const v = render(<View cfg={cfg} />);
  click(tab("在线提示词库"));
  expect(screen.getByText(/正在显示上次成功获取的内容/)).toBeTruthy();
  expect(screen.getByText("接口变更影响检查")).toBeTruthy();
  const old = button("编辑来源");
  click(button("重新获取"));
  expect(config.refresh).toHaveBeenCalledTimes(1);
  v.rerender(
    <View
      cfg={{
        ...config,
        errorKind: "NETWORK",
        error: "读取失败",
        catalog: undefined,
      }}
    />,
  );
  expect(screen.queryByText(/上次成功/)).toBeNull();
  expect(screen.queryByRole("button", { name: "编辑来源" })).toBeNull();
  click(old);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(config.configure).not.toHaveBeenCalled();
});

it.each([
  ["FORMAT", "格式说明"],
  ["SIZE", "格式说明"],
  ["HTTP", "了解接入要求"],
] as const)(
  "来源错误 %s 的恢复操作限定为针对性帮助和编辑",
  (errorKind, help) => {
    render(
      <View
        cfg={{
          ...internal,
          errorKind,
          error: "需要调整来源配置",
          catalog: undefined,
        }}
      />,
    );
    click(tab("在线提示词库"));
    expect(button(help)).toBeTruthy();
    expect(button("编辑来源")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新获取" })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  },
);

it("目录整体不兼容时仅主动检查更新，局部不兼容时仍显示其余有效项目", () => {
  const v = render(
    <View
      cfg={{
        ...internal,
        errorKind: "VERSION",
        error: "版本不兼容",
        catalog: undefined,
      }}
    />,
  );
  click(tab("在线提示词库"));
  expect(work.onCheckUpdate).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "编辑来源" })).toBeNull();
  expect(screen.queryByRole("button", { name: "重新获取" })).toBeNull();
  click(button("检查更新"));
  expect(work.onCheckUpdate).toHaveBeenCalledTimes(1);
  const partial = parseCatalog({
    ...catalog,
    prompts: [
      ...catalog.prompts,
      {
        ...prompts[0],
        name: "新版专用",
        id: "00000000-0000-4000-8000-000000000009",
        role: "future-role",
      },
    ],
  });
  v.rerender(<View cfg={{ ...internal, catalog: partial }} />);
  expect(screen.getByText(/当前版本暂不支持 1 项/)).toBeTruthy();
  expect(screen.getByText("共 3 项")).toBeTruthy();
  expect(work.onCheckUpdate).toHaveBeenCalledTimes(1);
  click(button("检查更新"));
  expect(work.onCheckUpdate).toHaveBeenCalledTimes(2);
});

it.each([
  ["本地已修改", "你的本地副本已修改"],
  ["有更新", "已保存的本地内容保持不变"],
  ["存在差异", "在线和本地均有变化"],
] as const)(
  "详情状态「%s」提示版本归属并使用当前在线内容，不自动更新本地",
  (state, message) => {
    render(<View state={state} />);
    click(tab("在线提示词库"));
    click(screen.getByText(prompts[0].name));
    const box = within(screen.getByRole("dialog"));
    expect(box.getByText(new RegExp(message))).toBeTruthy();
    input(box.getByLabelText("检查范围"), "服务边界");
    click(box.getByRole("button", { name: "使用" }));
    expect(work.useItems.mock.calls[0][0]).toEqual([catalog.prompts[0]]);
    expect(work.save).not.toHaveBeenCalled();
    if (state === "本地已修改") {
      click(box.getByRole("button", { name: "查看本地版本" }));
      expect(work.viewLocal).toHaveBeenCalledWith(catalog.prompts[0]);
    }
    click(box.getByRole("button", { name: "查看差异" }));
    expect(work.save.mock.calls[0][0]).toEqual(catalog.prompts[0]);
  },
);

it.each(["已添加", "同名提示词", "添加"] as const)(
  "状态「%s」不误报版本差异，已添加时只查看本地",
  (state) => {
    render(<View state={state} />);
    click(tab("在线提示词库"));
    click(screen.getByText(prompts[0].name));
    const box = within(screen.getByRole("dialog"));
    expect(
      box.queryByText(/本地副本已修改|在线和本地均有变化|本地内容保持不变/),
    ).toBeNull();
    if (state === "已添加") {
      click(box.getByRole("button", { name: "查看本地版本" }));
      expect(work.viewLocal).toHaveBeenCalledWith(catalog.prompts[0]);
    }
    expect(work.save).not.toHaveBeenCalled();
    expect(work.useItems).not.toHaveBeenCalled();
  },
);

/** 通过真实在线页打开一份详情，所有新目录都经过正式解析，避免直接改变已打开的快照。 */
function trial(start = catalog, combo = false) {
  const tree = (current: typeof catalog) => (
    <View cfg={{ ...config, catalog: current }} />
  );
  const v = render(tree(start));
  click(tab("在线提示词库"));
  click(
    screen.getByText(
      combo ? start.combinations[0].name : start.prompts[0].name,
    ),
  );
  const box = within(screen.getByRole("dialog"));
  const action = (name: string) => box.getByRole("button", { name });
  const field = (name: string) =>
    box.getByLabelText(name) as HTMLTextAreaElement;
  return {
    box,
    action,
    field,
    reload: (current: typeof catalog) =>
      v.rerender(tree(parseCatalog(current))),
    replace: v.rerender,
  };
}

it.each([false, true])(
  "写入成功后保留详情、试填值和查看入口（组合 %s）",
  (combo) => {
    const { box, action, field, replace } = trial(catalog, combo);
    input(field("检查范围"), "不能丢失的填写");
    click(action(combo ? "添加到常用组合" : "添加到本地提示词库"));
    const [submitted, completed] = work.save.mock.calls[0];
    expect(submitted).toEqual(
      combo ? catalog.combinations[0] : catalog.prompts[0],
    );
    const view = vi.fn();
    const message = combo ? "已保存到常用组合" : "已添加到本地提示词库";
    expect(box.queryByText(message)).toBeNull();
    act(() => completed(message, view));
    replace(<View state="已添加" />);
    expect(box.getByText(message)).toBeTruthy();
    expect(field("检查范围").value).toBe("不能丢失的填写");
    click(action("查看本地版本"));
    expect(view).toHaveBeenCalledOnce();
    expect(work.viewLocal).not.toHaveBeenCalled();
    input(field("检查范围"), "修改后仍能复制");
    click(action("复制结果"));
    expect(work.copy.mock.calls[0][1]).toContain("修改后仍能复制");
    click(action("使用"));
    expect(work.useItems.mock.calls[0][2]).toEqual({
      检查范围: "修改后仍能复制",
    });
  },
);

it("模态内查看入口支持鼠标和键盘交替阅读，两者离开后短暂保留，再自动清理", () => {
  const { box, action, replace } = trial();
  replace(<View state="本地已修改" />);
  click(action("查看差异"));
  const completed = work.save.mock.calls[0][1];
  vi.useFakeTimers();
  try {
    act(() => completed("已添加到本地提示词库", vi.fn()));
    const view = action("查看新副本");
    fireEvent.mouseEnter(view);
    act(() => vi.advanceTimersByTime(8000));
    expect(view.isConnected).toBe(true);
    act(() => view.focus());
    fireEvent.mouseLeave(view);
    act(() => vi.advanceTimersByTime(8000));
    expect(document.activeElement).toBe(view);
    act(() => view.blur());
    act(() => vi.advanceTimersByTime(7000));
    expect(view.isConnected).toBe(true);
    act(() => vi.advanceTimersByTime(600));
    expect(box.queryByText("查看新副本")).toBeNull();
    expect(action("查看差异")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

/** 片段不依赖主项未填的字段。复制不覆盖试填状态，切换成员后不能重放旧范围。 */
it("在线组合仅复制已选片段，重新计算检查区间且不解除输入保护", () => {
  const { box, field } = trial(catalog, true);
  const segment = box.getByRole("button", { name: /复制本段 · 附加片段 1/ });
  click(segment);
  const [, text, done, source] = work.copy.mock.calls[0];
  expect(text).toBe(prompts[1].body);
  expect(done).toBeUndefined();
  expect(source.segments).toHaveLength(1);
  expect(source.segments[0]).toMatchObject({ start: 0, end: text.length });
  expect(source.matches()).toBe(true);
  input(field("检查范围"), "另一次填写");
  expect(source.matches()).toBe(false);
  click(box.getAllByRole("checkbox")[2]);
  expect(
    box.queryByRole("button", { name: /复制本段.*最小范围修复/ }),
  ).toBeNull();
  expect(field("检查范围").value).toBe("另一次填写");
});

it("部分勾选只用于复制及工作台，查看差异和另存按整套提交，成功定位新副本", () => {
  const { box, action, field, replace } = trial(catalog, true);
  replace(<View state="存在差异" />);
  input(field("检查范围"), "保留选择");
  click(box.getAllByRole("checkbox")[2]);
  click(action("复制所选原文"));
  expect(work.copy.mock.calls[0][1]).toContain("{{检查范围}}");
  expect(work.copy.mock.calls[0][1]).not.toContain(prompts[1].body);
  click(action("复制所选"));
  expect(work.copy.mock.calls[1][1]).toContain("保留选择");
  expect(work.copy.mock.calls[1][1]).not.toContain(prompts[1].body);
  click(action("查看整套差异"));
  const [submitted, completed] = work.save.mock.calls[0];
  expect(submitted).toEqual(catalog.combinations[0]);
  const view = vi.fn();
  act(() => completed("已保存到常用组合", view));
  click(action("查看新副本"));
  expect(view).toHaveBeenCalledOnce();
  expect(work.viewLocal).not.toHaveBeenCalled();
  expect(field("检查范围").value).toBe("保留选择");
  click(action("追加所选"));
  expect(work.useItems.mock.calls[0][0]).toEqual([
    catalog.prompts[0],
    catalog.prompts[2],
  ]);
});

it("无可填变量的提示词保留原文复制，不重复提供试填或两次相同的复制操作", async () => {
  render(<View />);
  click(tab("在线提示词库"));
  const more = button("最小范围修复的更多操作");
  fireEvent.keyDown(more, { key: "Enter" });
  const menu = await screen.findByRole("menu");
  expect(within(menu).queryByText("试填预览")).toBeNull();
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  click(screen.getByText("最小范围修复"));
  const box = within(screen.getByRole("dialog"));
  expect(box.getAllByRole("button", { name: /复制/ })).toHaveLength(1);
  click(box.getByRole("button", { name: "复制" }));
  expect(work.copy.mock.calls[0][1]).toBe(catalog.prompts[1].body);
});

it("无关条目刷新或仅变更目录 revision 不打断试填，切换新版重新验证新旧必填约束", () => {
  const base = structuredClone(catalog);
  base.prompts[0].body = "范围 {{检查范围}}，{{补充说明?}}\n{{补充需求}}";
  const { box, action, field, reload } = trial(base);
  input(field("检查范围"), "订单模块");
  input(field("任务说明"), "约束说明");
  const next = structuredClone(base);
  next.revision = "next";
  next.prompts[1].body = "其他更新";
  reload(next);
  expect(box.queryByText("查看新版")).toBeNull();
  expect(field("检查范围").value).toBe("订单模块");
  expect(action("复制结果").hasAttribute("disabled")).toBe(false);
  next.prompts[0].body =
    "新版 {{检查范围?}}，{{补充说明}}\n{{补充需求}}\n{{交付范围}}";
  reload(next);
  expect(action("使用").hasAttribute("disabled")).toBe(true);
  expect(action("追加到组合").hasAttribute("disabled")).toBe(true);
  expect(box.queryByLabelText("交付范围")).toBeNull();
  click(action("查看新版"));
  expect(field("检查范围").value).toBe("订单模块");
  expect(field("任务说明").value).toBe("约束说明");
  expect(field("检查范围").getAttribute("aria-required")).toBe("false");
  expect(field("补充说明").getAttribute("aria-required")).toBe("true");
  expect(field("交付范围").getAttribute("aria-required")).toBe("true");
  expect(box.getByText(/尚缺必填项.*补充说明.*交付范围/)).toBeTruthy();
  expect(action("复制结果").hasAttribute("disabled")).toBe(false);
  click(action("复制结果"));
  expect(document.activeElement).toBe(field("补充说明"));
  expect(field("补充说明").getAttribute("aria-invalid")).toBe("true");
  expect(work.copy).not.toHaveBeenCalled();
  input(field("补充说明"), "回归验证");
  input(field("交付范围"), "变更清单");
  click(action("复制结果"));
  const result = work.copy.mock.calls[0][1];
  expect(result).toContain("新版");
  expect(result).toContain("订单模块");
  expect(result).toContain("约束说明");
  expect(work.useItems).not.toHaveBeenCalled();
  expect(work.save).not.toHaveBeenCalled();
});

it("切换新版保留链接、路径和特殊补充需求，重新校验无效链接", () => {
  const base = structuredClone(catalog);
  base.prompts[0].body =
    "原版 {{禅道链接}}，参考 {{说明文档路径}}。\n{{补充需求}}";
  const { action, field, reload } = trial(base);
  input(field("任务链接"), "invalid");
  input(field("说明文档路径"), "docs/guide.md");
  input(field("任务说明"), "附加内容");
  const next = structuredClone(base);
  next.prompts[0].body = "新版 {{禅道链接}}\n{{说明文档路径?}}\n{{补充需求?}}";
  reload(next);
  click(action("查看新版"));
  expect(field("任务链接").value).toBe("invalid");
  expect(field("说明文档路径").value).toBe("docs/guide.md");
  expect(field("任务说明").value).toBe("附加内容");
  expect(action("复制结果").hasAttribute("disabled")).toBe(false);
  click(action("复制结果"));
  expect(document.activeElement).toBe(field("任务链接"));
  expect(field("任务链接").getAttribute("aria-invalid")).toBe("true");
  expect(work.copy).not.toHaveBeenCalled();
  input(field("任务链接"), "https://issues.example/bug-7.html");
  click(action("复制结果"));
  const result = work.copy.mock.calls[0][1];
  expect(result).toContain("https://issues.example/bug-7.html");
  expect(result).toContain("docs/guide.md");
  expect(result.match(/附加内容/g)).toHaveLength(1);
});

it("删除有值变量必须确认，取消保留原填写，确认后使用只带入仍有效的字段", async () => {
  const { box, action, field, reload } = trial();
  input(field("检查范围"), "保留字段");
  input(field("任务说明"), "不应进入新版");
  const next = structuredClone(catalog);
  next.prompts[0].body = "版本二 {{检查范围}}";
  reload(next);
  click(action("查看新版"));
  expect(document.activeElement).toBe(button("保留当前内容"));
  click(button("保留当前内容"));
  await waitFor(() => expect(field("任务说明").value).toBe("不应进入新版"));
  click(action("查看新版"));
  reload(next);
  expect(button("切换到新版")).toBeTruthy();
  click(button("切换到新版"));
  expect(box.queryByLabelText("任务说明")).toBeNull();
  expect(field("检查范围").value).toBe("保留字段");
  click(action("使用"));
  expect(work.useItems.mock.calls[0][2]).toEqual({ 检查范围: "保留字段" });
  expect(work.useItems.mock.calls[0][0][0].body).toBe("版本二 {{检查范围}}");
});

it("确认过程中目录再次变更，旧操作不能复用到下一次切换", () => {
  const { action, field, reload } = trial();
  input(field("检查范围"), "待保留");
  const next = structuredClone(catalog);
  next.prompts[0].body = "替代内容";
  reload(next);
  click(action("查看新版"));
  const previous = button("切换到新版");
  next.prompts[0].body = "第三版 {{检查范围}}";
  reload(next);
  expect(screen.queryByText("切换到新版")).toBeNull();
  click(previous);
  expect(field("检查范围").value).toBe("待保留");
  click(action("查看新版"));
  expect(field("检查范围").value).toBe("待保留");
  expect(work.save).not.toHaveBeenCalled();
  expect(work.useItems).not.toHaveBeenCalled();
});

it("在线条目移除时明确保留原试填，不能使用、追加或保存已不存在的版本", () => {
  const { box, action, field, reload } = trial();
  input(field("检查范围"), "暂存值");
  reload({ ...catalog, prompts: [], combinations: [] });
  expect(box.getByText(/最新目录中已不存在/)).toBeTruthy();
  expect(box.queryByText("查看新版")).toBeNull();
  expect(box.queryByText("添加到本地提示词库")).toBeNull();
  expect(action("使用").hasAttribute("disabled")).toBe(true);
  expect(action("追加到组合").hasAttribute("disabled")).toBe(true);
  expect(field("检查范围").value).toBe("暂存值");
  click(action("复制结果"));
  expect(work.copy.mock.calls[0][1]).toContain("暂存值");
});

it("部分选中组合更新后保持稳定成员意图，新增不勾选、移除成员明确告知，按新版顺序追加", () => {
  const { box, action, field, reload } = trial(catalog, true);
  input(field("检查范围"), "保留部分选择");
  click(box.getAllByRole("checkbox")[2]);
  const next = structuredClone(catalog);
  const added = {
    ...next.prompts[2],
    id: "00000000-0000-4000-8000-000000000008",
    name: "交接步骤",
    body: "新增依赖",
  };
  next.prompts.push(added);
  next.prompts[2].body = "新的回归步骤";
  next.combinations[0].ids = [prompts[2].id, added.id, prompts[0].id];
  reload(next);
  expect(box.getByText(/此组合已有新版本/)).toBeTruthy();
  expect(box.queryByText("交接步骤")).toBeNull();
  click(action("查看新版"));
  click(button("切换到新版"));
  const items = box.getAllByRole("checkbox") as HTMLInputElement[];
  expect(items.slice(1).map((item) => item.checked)).toEqual([
    true,
    false,
    true,
  ]);
  expect(
    box.getByText(/新增 1 个成员.*暂未勾选.*已移除 1 个成员/),
  ).toBeTruthy();
  expect(field("检查范围").value).toBe("保留部分选择");
  expect(action("添加到常用组合").hasAttribute("disabled")).toBe(true);
  click(action("追加所选"));
  const [picked, append, values] = work.useItems.mock.calls[0];
  expect(append).toBe(true);
  expect(picked).toEqual([next.prompts[2], next.prompts[0]]);
  expect(values).toEqual({ 检查范围: "保留部分选择" });
});

it("全选组合的新增成员与依赖变化只在主动查看新版后生效", () => {
  const { box, action, field, reload } = trial(catalog, true);
  input(field("检查范围"), "组合范围");
  const next = structuredClone(catalog);
  next.prompts[2].body = "新版隐藏依赖";
  reload(next);
  expect(box.queryByText(/新版隐藏依赖/)).toBeNull();
  click(action("查看新版"));
  expect(box.getAllByText(/新版隐藏依赖/).length).toBeGreaterThan(0);
  const added = {
    ...next.prompts[2],
    id: "00000000-0000-4000-8000-000000000008",
    name: "补充细则",
    body: "新增 {{交接细则}}",
  };
  next.prompts.push(added);
  next.combinations[0].ids = [
    prompts[1].id,
    prompts[0].id,
    prompts[2].id,
    added.id,
  ];
  reload(next);
  click(action("查看新版"));
  expect(box.getByText(/新增 1 个成员.*已按新版顺序选中/)).toBeTruthy();
  expect(field("检查范围").value).toBe("组合范围");
  expect(box.getByText(/尚缺必填项.*交接细则/)).toBeTruthy();
  expect(action("复制结果").hasAttribute("disabled")).toBe(false);
  click(action("复制结果"));
  expect(document.activeElement).toBe(field("交接细则"));
  expect(field("交接细则").getAttribute("aria-invalid")).toBe("true");
  expect(work.copy).not.toHaveBeenCalled();
  expect(work.save).not.toHaveBeenCalled();
  expect(work.useItems).not.toHaveBeenCalled();
});

it.each(["切换来源", "关闭在线库", "撤销认证"] as const)(
  "%s立即清理旧详情和试填内容，恢复后不带回旧值",
  (cause) => {
    const { field, replace } = trial();
    input(field("检查范围"), "敏感试填占位");
    const cfg =
      cause === "切换来源"
        ? internal
        : cause === "关闭在线库"
          ? { ...config, settings: { ...settings, enabled: false } }
          : {
              ...config,
              catalog: undefined,
              errorKind: "AUTH",
              error: "凭据失效",
            };
    replace(<View cfg={cfg} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue("敏感试填占位")).toBeNull();
    replace(<View />);
    click(screen.getByText(prompts[0].name));
    expect(
      (screen.getByLabelText("检查范围") as HTMLTextAreaElement).value,
    ).toBe("");
    expect(work.save).not.toHaveBeenCalled();
    expect(work.useItems).not.toHaveBeenCalled();
  },
);

it("搜索数量包含未渲染页，不计隐藏依赖，分类与关键字组合后仍能清除筛选", () => {
  const more = Array.from({ length: 42 }, (_, i) => ({
    ...catalog.prompts[1],
    id: "10000000-0000-4000-8000-" + String(i).padStart(12, "0"),
    category: "规范",
    name: "团队规范 " + i,
  }));
  const many = parseCatalog({
    ...catalog,
    prompts: [...catalog.prompts, ...more],
  });
  const v = render(<View cfg={{ ...config, catalog: many }} />);
  click(tab("在线提示词库"));
  expect(screen.getByText("共 45 项 · 预览目录")).toBeTruthy();
  const rendered = () =>
    v.container.querySelectorAll(".online-records .online-row").length;
  expect(rendered()).toBe(40);
  input(
    screen.getByPlaceholderText("搜索提示词、组合、标签或贡献者"),
    "团队规范",
  );
  expect(screen.getByText(/匹配 42 项，共 45 项/)).toBeTruthy();
  expect(rendered()).toBe(40);
  click(screen.getByText("显示更多"));
  expect(rendered()).toBe(42);
  const filters = within(screen.getByRole("group", { name: "在线提示词分类" }));
  click(filters.getByRole("button", { name: "复核" }));
  expect(screen.getByText(/匹配 0 项，共 45 项/)).toBeTruthy();
  click(screen.getByText("清除筛选"));
  expect(screen.getByText("共 45 项 · 预览目录")).toBeTruthy();
  expect(rendered()).toBe(40);
  expect(fetch).not.toHaveBeenCalled();
});
/** jsdom 缺少 Radix Select 用于定位当前选项的浏览器方法，只在打开下拉的用例中补充。 */
async function withSelect(run: () => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
  });
  try {
    await run();
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
}

it("类型筛选与排序组合时数量准确，空目录、无匹配和加载失败有独立提示", () =>
  withSelect(async () => {
    const v = render(<View cfg={{ ...internal, checkedAt: 1 }} />);
    click(tab("在线提示词库"));
    const choose = async (label: string, name: string) => {
      const trigger = screen.getByRole("combobox", { name: label });
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      const option = await screen.findByRole("option", { name });
      option.focus();
      fireEvent.keyDown(option, { key: "Enter" });
      await waitFor(() => expect(trigger.textContent).toBe(name));
    };
    expect(
      document.querySelector(".online-filter [role=status]")?.textContent,
    ).toMatch(/共 3 项 · 上次检查/);
    await choose("内容类型", "组合");
    expect(screen.getByText(/匹配 1 项，共 3 项/)).toBeTruthy();
    await choose("排序方式", "最近更新");
    expect(screen.getByText(/匹配 1 项，共 3 项/)).toBeTruthy();
    await choose("内容类型", "提示词");
    expect(screen.getByText(/匹配 2 项，共 3 项/)).toBeTruthy();
    input(screen.getByRole("textbox"), "回归步骤");
    expect(screen.getByText(/匹配 0 项，共 3 项/)).toBeTruthy();
    expect(screen.getByText("没有匹配的内容")).toBeTruthy();
    click(button("清除筛选"));
    v.rerender(
      <View
        cfg={{
          ...internal,
          catalog: parseCatalog({ ...catalog, prompts: [], combinations: [] }),
        }}
      />,
    );
    expect(screen.getByText("当前来源暂无内容")).toBeTruthy();
    expect(screen.queryByText("清除筛选")).toBeNull();
    v.rerender(
      <View
        cfg={{
          ...internal,
          catalog: undefined,
          errorKind: "NETWORK",
          error: "未连接到来源",
        }}
      />,
    );
    expect(screen.getByText("暂时无法获取目录")).toBeTruthy();
    expect(screen.queryByText("当前来源暂无内容")).toBeNull();
  }));

it("页签完整保留筛选和输入，在线搜索不发送请求", async () => {
  render(<View />);
  expect(tab("本地提示词库").getAttribute("aria-selected")).toBe("true");
  input(screen.getByPlaceholderText("local"), "甲乙丙");
  fireEvent.keyDown(tab("本地提示词库"), { key: "ArrowRight" });
  expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
    tab("在线提示词库").id,
  );
  expect(screen.getByText("共 3 项 · 预览目录")).toBeTruthy();
  input(screen.getByRole("textbox"), "API 兼容性");
  expect(screen.getByText(/接口变更影响检查/)).toBeTruthy();
  fireEvent.keyDown(tab("在线提示词库"), { key: "Home" });
  expect(screen.getByDisplayValue("甲乙丙")).toBeTruthy();
  click(tab("在线提示词库"));
  expect(screen.getByDisplayValue("API 兼容性")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});
it("精选组合在首屏按组穿插，隐藏依赖只在组合中查找", () => {
  render(<View />);
  click(tab("在线提示词库"));
  const titles = () =>
    screen
      .getAllByRole("group", { name: /的操作$/ })
      .map((el) => el.getAttribute("aria-label"));
  expect(titles()).toEqual([
    "接口变更影响检查的操作",
    "线上 Bug 定位与回归的操作",
    "最小范围修复的操作",
  ]);
  input(screen.getByRole("textbox"), "@demo 回归步骤");
  expect(titles()).toEqual(["线上 Bug 定位与回归的操作"]);
});
it("试填值独立，复制保留特殊字符及用户选择", () => {
  render(<View />);
  click(tab("在线提示词库"));
  click(screen.getByText("接口变更影响检查"));
  const detail = within(screen.getByRole("dialog"));
  const filled = detail.getByRole("button", { name: "复制结果" });
  // 鼠标和 Ctrl+Enter 都能定位缺项，不能因允许定位就绕过实际复制校验。
  const target = detail.getByLabelText("检查范围");
  expect(target.getAttribute("aria-required")).toBe("true");
  expect(target.getAttribute("aria-invalid")).toBe("false");
  fireEvent.blur(target);
  expect(target.getAttribute("aria-invalid")).toBe("false");
  expect(filled.hasAttribute("disabled")).toBe(false);
  click(filled);
  expect(document.activeElement).toBe(target);
  expect(target.getAttribute("aria-invalid")).toBe("true");
  expect(work.copy).not.toHaveBeenCalled();
  input(target, "已更正");
  expect(target.getAttribute("aria-invalid")).toBe("false");
  input(target, "");
  expect(target.getAttribute("aria-invalid")).toBe("false");
  fireEvent.keyDown(target, { key: "Enter", ctrlKey: true });
  expect(target.getAttribute("aria-invalid")).toBe("true");
  expect(work.copy).not.toHaveBeenCalled();
  input(target, "<address>临时输入$&");
  input(detail.getByLabelText("任务说明"), "追加项");
  expect(filled.hasAttribute("disabled")).toBe(false);
  click(filled);
  expect(work.copy.mock.calls[0][1]).toContain("<address>临时输入$&");
  expect(work.copy.mock.calls[0][1]).toContain("追加项");
  click(detail.getByRole("button", { name: "复制原文" }));
  expect(work.copy.mock.calls[1][1]).toContain("{{检查范围}}");
  click(detail.getByRole("button", { name: "追加到组合" }));
  expect(work.useItems.mock.calls[0][1]).toBe(true);
  expect(work.useItems.mock.calls[0][2]).toMatchObject({
    检查范围: "<address>临时输入$&",
    补充需求: "追加项",
  });
  expect(work.save).not.toHaveBeenCalled();
});
it("组合选择去除成员后，操作保留目录顺序", () => {
  render(<View />);
  click(tab("在线提示词库"));
  click(screen.getByText("线上 Bug 定位与回归"));
  const box = within(screen.getByRole("dialog"));
  const rows = box.getAllByRole("checkbox");
  click(rows[0]);
  expect(
    box.getByRole("button", { name: "使用所选" }).hasAttribute("disabled"),
  ).toBe(true);
  click(rows[3]);
  click(rows[1]);
  expect(
    box
      .getByRole("button", { name: "添加到常用组合" })
      .hasAttribute("disabled"),
  ).toBe(true);
  click(box.getByRole("button", { name: "使用所选" }));
  const ids = catalog.combinations[0].ids;
  expect(
    work.useItems.mock.calls[0][0].map((p: { id: string }) => p.id),
  ).toEqual([ids[0], ids[2]]);
});
it("控制来源、令牌及保存范围", async () => {
  render(<View />);
  click(button("管理来源"));
  await sourceAction("编辑来源");
  const token = screen.getByPlaceholderText("留空沿用已保存的令牌");
  expect((token as HTMLInputElement).value).toBe("");
  input(token, "temporary-field");
  input(
    screen.getByLabelText(/目录文件地址/),
    "https://new.example.org/prompts.json",
  );
  const changed = screen.getByPlaceholderText("请输入只读令牌");
  expect((changed as HTMLInputElement).value).toBe("");
  click(button("保存并选择"));
  expect(config.saveSource).not.toHaveBeenCalled();
  input(changed, "test-value");
  config.testSource.mockResolvedValue({
    prompts: 12,
    combinations: 0,
    skipped: 0,
    updatedAt: "2026-01-01",
  });
  click(button("测试连接"));
  await screen.findByText(/连接成功/);
  click(button("保存并选择"));
  await waitFor(() => expect(config.saveSource).toHaveBeenCalledTimes(1));
  const [data, secret] = config.saveSource.mock.calls[0];
  expect(data.url).toBe("https://new.example.org/prompts.json");
  expect(data).not.toHaveProperty("token");
  expect(secret).toBe("test-value");
});
it("关闭配置二次确认和取消删除不会污染来源", async () => {
  render(<View />);
  click(button("管理来源"));
  click(button("添加来源"));
  input(screen.getByLabelText(/来源名称/), "示例");
  click(button("取消"));
  click(button("继续编辑"));
  expect(screen.getByDisplayValue("示例")).toBeTruthy();
  click(button("取消"));
  click(button("放弃修改"));
  await sourceAction("删除来源");
  click(button("取消"));
  expect(config.deleteSource).not.toHaveBeenCalled();
  expect(config.saveSource).not.toHaveBeenCalled();
});
it("同一来源切换后恢复检索状态", () => {
  const v = render(<View />);
  click(tab("在线提示词库"));
  input(screen.getByRole("textbox"), "不存在的查询");
  expect(screen.getByText("没有匹配的内容")).toBeTruthy();
  v.rerender(<View cfg={{ ...config, source: team }} />);
  expect(screen.getByText("共 3 项 · 预览目录")).toBeTruthy();
  v.rerender(<View />);
  expect(screen.getByDisplayValue("不存在的查询")).toBeTruthy();
});
it("修改已有来源后误关抽屉，继续编辑保留未保存输入，确认放弃才关闭", async () => {
  render(<View />);
  click(button("管理来源"));
  await sourceAction("编辑来源");
  input(screen.getByLabelText(/来源名称/), "变更中的配置");
  click(button("关闭来源管理"));
  click(button("继续编辑"));
  expect(screen.getByDisplayValue("变更中的配置")).toBeTruthy();
  click(button("关闭来源管理"));
  click(button("放弃修改"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(config.saveSource).not.toHaveBeenCalled();
});
it("关闭在线功能后仍允许本地配置，不允许发送测试请求", () => {
  render(
    <View cfg={{ ...config, settings: { ...settings, enabled: false } }} />,
  );
  click(button("管理来源"));
  click(button("添加来源"));
  expect(button("测试连接").hasAttribute("disabled")).toBe(true);
  expect(config.testSource).not.toHaveBeenCalled();
});
it("刷新相同条目但内容变化时不混用版本，保留用户的试填结果", () => {
  const v = render(<View />);
  click(tab("在线提示词库"));
  click(screen.getByText("接口变更影响检查"));
  const pane = within(screen.getByRole("dialog"));
  input(pane.getByLabelText("检查范围"), "尚未提交");
  const next = structuredClone(catalog);
  next.prompts[0].body += "新版";
  v.rerender(<View cfg={{ ...config, catalog: next }} />);
  expect(
    pane.getByRole("button", { name: "使用" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(pane.getByDisplayValue("尚未提交")).toBeTruthy();
});

it("抽屉和详情关闭时将键盘焦点还给发起操作的按钮", async () => {
  render(<View />);
  const open = button("管理来源");
  open.focus();
  click(open);
  click(button("完成"));
  await waitFor(() => expect(document.activeElement).toBe(open));
  click(tab("在线提示词库"));
  const summary = screen.getByText("接口变更影响检查").closest("button")!;
  summary.focus();
  click(summary);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(summary));
});

it("键盘从更多菜单进入试填，直接编辑首个变量，退出时回到菜单按钮", async () => {
  render(<View />);
  click(tab("在线提示词库"));
  const menu = button("接口变更影响检查的更多操作");
  menu.focus();
  fireEvent.keyDown(menu, { key: "Enter" });
  const trial = await screen.findByRole("menuitem", { name: "试填预览" });
  trial.focus();
  fireEvent.keyDown(trial, { key: "Enter" });
  const first = await screen.findByLabelText("检查范围");
  await waitFor(() => expect(document.activeElement).toBe(first));
  fireEvent.keyDown(first, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(menu));
});

it("来源表单选字期间不保存，提交中重复回车或按 Esc 不会重复写入或取消", async () => {
  render(<View />);
  click(button("管理来源"));
  click(button("添加来源"));
  const name = screen.getByLabelText(/来源名称/);
  const form = name.closest("form")!;
  input(name, "内网");
  input(
    screen.getByLabelText(/目录文件地址/),
    "https://example.invalid/library.json",
  );
  fireEvent.compositionStart(name);
  fireEvent.submit(form);
  expect(config.saveSource).not.toHaveBeenCalled();
  fireEvent.compositionEnd(name);
  let complete!: () => void;
  config.saveSource.mockReturnValueOnce(
    new Promise<typeof settings>((resolve) => {
      complete = () => resolve(settings);
    }),
  );
  fireEvent.submit(form);
  fireEvent.submit(form);
  fireEvent.keyDown(name, { key: "Escape" });
  expect(config.saveSource).toHaveBeenCalledTimes(1);
  expect(button("保存中…").hasAttribute("disabled")).toBe(true);
  complete();
  await screen.findByRole("button", { name: "完成" });
});

it("差异保存期间禁止修改决策、关闭和重复确认，写入完成后才恢复交互", () => {
  const close = vi.fn();
  const save = vi.fn();
  const item = { ...catalog.prompts[0], name: defaults.prompts[0].name };
  const request = requestFor(item, source.id, [item], catalog.revision);
  const dialog = (busy: boolean) => (
    <TooltipProvider>
      <PromptDiffDialog
        busy={busy}
        close={close}
        save={save}
        data={defaults}
        active={[]}
        request={request}
      />
    </TooltipProvider>
  );
  const view = render(dialog(true));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(button("关闭").hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("combobox").hasAttribute("disabled")).toBe(true);
  expect(button("取消").hasAttribute("disabled")).toBe(true);
  expect(close).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  view.rerender(dialog(false));
  expect(screen.getByRole("combobox").hasAttribute("disabled")).toBe(false);
  click(button("取消"));
  expect(close).toHaveBeenCalledTimes(1);
});

it.each(["createdAt", "updatedAt"])(
  "时间排序 %s 优先于关键词得分，清除筛选不重置排序",
  (sort) => {
    const newer = {
      ...prompts[1],
      body: "检查",
      createdAt: "2026-02-01",
      updatedAt: "2026-02-01",
    };
    const result = parseCatalog({
      ...catalog,
      prompts: [prompts[0], newer],
      combinations: [],
    });
    config.views.set("official", {
      sort,
      kind: "all",
      category: "全部",
      query: "检查",
      top: 0,
      limit: 40,
    });
    const view = render(<View cfg={{ ...config, catalog: result }} />);
    click(tab("在线提示词库"));
    expect(view.container.querySelector(".online-row")?.textContent).toContain(
      newer.name,
    );
    input(
      screen.getByPlaceholderText("搜索提示词、组合、标签或贡献者"),
      "无此结果",
    );
    click(screen.getByText("清除筛选"));
    expect(config.views.get("official")).toMatchObject({
      sort,
      query: "",
      top: 0,
    });
    expect(view.container.querySelector(".online-row")?.textContent).toContain(
      newer.name,
    );
  },
);
it("所有条目均不兼容时仅给出升级途径，不同时报告空目录", () => {
  expect(() =>
    parseCatalog({
      ...catalog,
      prompts: [{ ...prompts[0], role: "future-role" }],
      combinations: [],
    }),
  ).toThrow(/^VERSION:/);
  render(
    <View
      cfg={{
        ...config,
        catalog: undefined,
        errorKind: "VERSION",
        error: "当前版本不支持该目录中的模板用途，请更新软件",
      }}
    />,
  );
  click(tab("在线提示词库"));
  expect(button("检查更新")).toBeTruthy();
  expect(screen.queryByText("当前来源暂无内容")).toBeNull();
});

it("有缓存时刷新沿用上次检查时间和同一筛选行，不用忙碌文字替换", () => {
  const tree = (refreshing: boolean) => (
    <View cfg={{ ...config, preview: false, checkedAt: 1000, refreshing }} />
  );
  const v = render(tree(false));
  click(tab("在线提示词库"));
  const heading = document.querySelector(".online-filter")!;
  const text = heading.textContent;
  expect(text).toContain("上次检查");
  v.rerender(tree(true));
  expect(heading.textContent).toBe(text);
  expect(button("正在刷新").getAttribute("aria-busy")).toBe("true");
  v.rerender(tree(false));
  expect(heading.textContent).toBe(text);
});

it("在线目录用现有摘要解释正文末尾和标签命中，不带试填数据或更换匹配顺序", () => {
  const sample = structuredClone(catalog);
  sample.prompts[0].body = "普通内容".repeat(50) + "冷链检查清单";
  sample.prompts[0].tags = ["复测尾差"];
  render(<View cfg={{ ...config, catalog: sample }} />);
  click(tab("在线提示词库"));
  const find = screen.getByPlaceholderText("搜索提示词、组合、标签或贡献者");
  for (const word of ["冷链检查清单", "复测尾差", "冷链检查清单 复测尾差"]) {
    input(find, word);
    const summary = document.querySelector(".online-description")?.textContent;
    for (const token of word.split(" ")) expect(summary).toContain(token);
  }
  input(find, "");
  expect(document.querySelector(".online-description")?.textContent).toBe(
    sample.prompts[0].description,
  );
});

it("在线列表和详情共享工作台作用范围，空组首项成为主项，部分选择分别解释每个动作", () => {
  const app = render(<View hasMain={false} scope="禅道 Bug 组" />);
  click(tab("在线提示词库"));
  const name = catalog.combinations[0].name;
  const row = within(screen.getByRole("group", { name: name + "的操作" }));
  const action = (label: string) =>
    row.getByRole("button", { name: label + " · " + name });
  expect(action("追加到组合").getAttribute("aria-description")).toMatch(
    /禅道 Bug 组.*主提示词/,
  );
  expect(action("使用").getAttribute("aria-description")).toContain(
    "禅道 Bug 组",
  );
  expect(action("添加到常用组合").getAttribute("aria-description")).toContain(
    "整套",
  );
  app.rerender(<View hasMain scope="禅道任务组" />);
  expect(action("使用").getAttribute("aria-description")).toMatch(
    /替换禅道任务组/,
  );
  click(screen.getByText(name));
  const box = within(screen.getByRole("dialog"));
  const desc = (label: string) =>
    box.getByRole("button", { name: label }).getAttribute("aria-description");
  click(box.getAllByRole("checkbox")[2]);
  expect(desc("使用所选")).toMatch(/所选 2 项.*替换禅道任务组/);
  expect(desc("追加所选")).toMatch(/所选 2 项.*禅道任务组/);
  expect(desc("复制所选")).toContain("检查范围");
  expect(desc("添加到常用组合")).toContain("先全选");
  click(box.getAllByRole("checkbox")[3]);
  expect(desc("使用所选")).toMatch(
    /所选 1 项.*禅道任务组主提示词.*保留其他片段/,
  );
  input(screen.getByLabelText("检查范围"), "不会透露试填");
  expect(desc("复制所选")).toContain("不修改工作台");
  expect(desc("复制所选")).not.toContain("不会透露试填");
  click(box.getAllByRole("checkbox")[1]);
  for (const label of ["复制所选", "使用所选", "追加所选"]) {
    expect(desc(label)).toContain("至少选择");
    expect(box.getByRole("button", { name: label })).toHaveProperty(
      "disabled",
      true,
    );
  }
});

it("同名在线模板、组合按当前筛选后的行区分，打开详情仍使用原身份", () => {
  const sample = structuredClone(catalog);
  sample.prompts[0].name = sample.combinations[0].name = "同名入口";
  sample.prompts[0].body = "筛选专用词 {{检查范围}}";
  render(<View cfg={{ ...config, catalog: sample }} />);
  click(tab("在线提示词库"));
  for (const i of [1, 2]) {
    const label = "同名入口 · 第 " + i + " 项";
    const row = within(screen.getByRole("group", { name: label + "的操作" }));
    expect(row.getByRole("button", { name: "使用 · " + label })).toBeTruthy();
    expect(
      row.getByRole("button", { name: label + "的更多操作" }),
    ).toBeTruthy();
    click(row.getByRole("button", { name: "追加到组合 · " + label }));
    expect(work.useItems.mock.calls.at(-1)?.[0]).toHaveLength(i === 1 ? 1 : 3);
  }
  input(
    screen.getByPlaceholderText("搜索提示词、组合、标签或贡献者"),
    sample.prompts[1].name,
  );
  expect(button("使用 · 同名入口")).toBeTruthy();
  click(button("查看详情 · 同名入口"));
  expect(
    screen.getByRole("dialog").querySelectorAll(".prompt-member"),
  ).toHaveLength(4);
});

it("同时命中目录描述、标签、组合分类和长正文两端时保留每一处依据", () => {
  const sample = structuredClone(catalog);
  sample.prompts[0].body = "货物入库" + "模拟".repeat(120) + "发货追踪";
  sample.combinations[0].description = "收货确认";
  sample.combinations[0].tags = ["冷链"];
  sample.combinations[0].category = "规范";
  render(<View cfg={{ ...config, catalog: sample }} />);
  click(tab("在线提示词库"));
  const search = screen.getByPlaceholderText("搜索提示词、组合、标签或贡献者");
  const terms = ["收货确认", "冷链", "货物入库", "发货追踪", "规范"];
  for (const query of [terms.join(" "), [...terms].reverse().join(" ")]) {
    input(search, query);
    const description = document.querySelector(
      ".online-description",
    )!.textContent;
    for (const term of terms) expect(description).toContain(term);
  }
  // 超过高亮长度仍然按全量关键词查找，不能因为末尾不匹配就返回命中。
  input(search, "收货确认 ".repeat(60) + "发货追踪");
  expect(document.querySelectorAll(".online-row")).toHaveLength(1);
  input(search, "收货确认 ".repeat(60) + "没有的词");
  expect(document.querySelectorAll(".online-row")).toHaveLength(0);
});

it("在线精选按相关度，同日同分保持目录顺序，日期模式先用所选日期再比较得分", () =>
  withSelect(async () => {
    const feed = structuredClone(catalog);
    feed.combinations = [];
    feed.prompts = Array.from({ length: 3 }, (_, i) => ({
      ...catalog.prompts[0],
      id: catalog.prompts[i].id,
      name: i === 0 ? "首条精确内容" : "顺序 " + i,
      updatedAt: i === 0 ? "2026-01-02" : "2026-01-03",
      body: "精确内容",
    }));
    render(<View cfg={{ ...config, catalog: feed }} />);
    click(tab("在线提示词库"));
    const names = () =>
      Array.from(
        document.querySelectorAll(".online-summary strong"),
        (s) => s.textContent,
      );
    const field = screen.getByPlaceholderText("搜索提示词、组合、标签或贡献者");
    input(field, "精确内容");
    expect(names()).toEqual(["首条精确内容", "顺序 1", "顺序 2"]);
    const sort = screen.getByRole("combobox", { name: "排序方式" });
    fireEvent.keyDown(sort, { key: "Enter" });
    const latest = await screen.findByRole("option", { name: "最近更新" });
    latest.focus();
    fireEvent.keyDown(latest, { key: "Enter" });
    await waitFor(() =>
      expect(names()).toEqual(["顺序 1", "顺序 2", "首条精确内容"]),
    );
    input(field, "");
    expect(names()).toEqual(["顺序 1", "顺序 2", "首条精确内容"]);
  }));

it("在线试填只在当前选择内标记首个缺项，隐藏再选回后重新校验", () => {
  const base = structuredClone(catalog);
  base.prompts[1].body = "提交 {{交付范围}}";
  const { box, action, field } = trial(base, true);
  const rows = box.getAllByRole("checkbox");
  input(field("检查范围"), "接口");
  click(action("复制结果"));
  expect(document.activeElement).toBe(field("交付范围"));
  expect(field("交付范围").getAttribute("aria-invalid")).toBe("true");
  click(rows[2]);
  expect(box.queryByLabelText("交付范围")).toBeNull();
  click(rows[2]);
  expect(field("交付范围").getAttribute("aria-invalid")).toBe("false");
  expect(work.copy).not.toHaveBeenCalled();
  expect(action("使用").hasAttribute("disabled")).toBe(false);
});

/** 成员详情是独立阅读层，退出不能应用、复制或重置仍在填写的组合。 */
it("查看组合成员后回到该行，保持部分选择和试填", async () => {
  const { box, field } = trial(catalog, true);
  input(field("检查范围"), "已有填写");
  const check = box.getAllByRole("checkbox")[2];
  click(check);
  const inspect = box.getByRole("button", { name: "查看最小范围修复" });
  inspect.focus();
  click(inspect);
  const dialog = screen.getByRole("dialog", { name: "最小范围修复" });
  expect(document.activeElement).toBe(within(dialog).getByRole("heading"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(inspect));
  expect(check).toHaveProperty("checked", false);
  expect(field("检查范围").value).toBe("已有填写");
  expect(work.useItems).not.toHaveBeenCalled();
  expect(work.copy).not.toHaveBeenCalled();
});
