// @vitest-environment jsdom
/**
 * 按业务区域验证相邻操作的提示内容、状态更新和关闭。使用真实组件和模拟工单，不启动桌面服务。
 * @author ahui
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { toast } from "sonner";
import { BookOpen, ListPlus } from "lucide-react";
import { WindowBar } from "../src/components/WindowBar";
import { Sidebar } from "../src/components/shell/Sidebar";
import { Editor, LibraryView } from "../src/components/Library";
import { OrderedPromptEditor } from "../src/components/ComboEditor";
import { Settings } from "../src/components/settings/Settings";
import { ExportPanel } from "../src/components/transfer/ExportPanel";
import { Composer } from "../src/components/Composer";
import { Picker } from "../src/components/zentao/Picker";
import { QuickAccess } from "../src/components/zentao/QuickAccess";
import { TicketList } from "../src/components/zentao/TicketList";
import { useZentao } from "../src/hooks/useZentao";
import { Modal } from "../src/components/ui";
import { NoticeHost } from "../src/components/ui/NoticeHost";
import { useUpdates } from "../src/hooks/useUpdates";
import * as exportApi from "../src/hooks/useImportExport";
import * as clipboard from "../src/lib/clipboard";
import * as references from "../src/lib/references";
import { defaults } from "../src/data/defaults";
import { promptDetail } from "../src/lib/importPlan";
import { roles } from "../src/lib/workflow";
import { compose } from "../src/lib/prompts";
import type { Ticket } from "../src/lib/zentao";

const button = (name: string) => screen.getByRole("button", { name });
const ticket: Ticket = {
  id: 8,
  kind: "task",
  title: "测试工单",
  link: "https://example.invalid/task-view-8.html",
  status: "",
  deadline: "",
  priority: "",
  project: "",
  product: "",
  execution: "",
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 移入后核对实际气泡文字，再移出并等待浮层卸载，防止把上一个按钮的提示当作本次结果。 */
async function checkTip(node: HTMLElement, tip: string) {
  expect(node.hasAttribute("title")).toBe(false);
  fireEvent.pointerMove(node, { pointerType: "mouse" });
  const text = await screen.findByRole("tooltip");
  expect(text.textContent).toContain(tip);
  fireEvent.pointerLeave(node, { pointerType: "mouse" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
}

it("标题栏、收起侧栏的各按钮均能读到动作，重新展开后移除导航气泡", async () => {
  render(
    <TooltipProvider>
      <WindowBar title="示例" icon={BookOpen} />
      <Sidebar
        actions={[{ label: "提示词库", icon: BookOpen, onClick: vi.fn() }]}
      />
    </TooltipProvider>,
  );
  for (const name of ["最小化", "最大化 / 还原", "关闭窗口", "收起侧栏"])
    await checkTip(button(name), name);
  fireEvent.click(button("收起侧栏"));
  await checkTip(button("展开侧栏"), "展开侧栏");
  await checkTip(button("提示词库"), "提示词库");
  fireEvent.click(button("展开侧栏"));
  expect(button("提示词库").textContent).toBe("提示词库");
});

it("本地列表逐个核实拖动、收藏、使用、复制和更多，收藏状态改变后显示新操作", async () => {
  const view = (star: boolean) => (
    <TooltipProvider>
      <LibraryView
        prompts={[
          { ...defaults.prompts[0], star },
          { ...defaults.prompts[1], star: false },
        ]}
        shortcutIds={[]}
        filter="全部"
        setFilter={vi.fn()}
        toggleShortcut={vi.fn()}
        usePrompt={vi.fn()}
        appendAction={() => ["追加到工作台末尾", ListPlus, vi.fn()]}
        create={vi.fn()}
        edit={vi.fn()}
        remove={vi.fn()}
        move={vi.fn()}
        star={vi.fn()}
        copy={vi.fn()}
        share={vi.fn()}
        importContent={vi.fn()}
        exportContent={vi.fn()}
      />
    </TooltipProvider>
  );
  const { container, rerender } = render(view(false));
  const actions = container.querySelectorAll<HTMLButtonElement>(
    ".sort-row:first-child button.icon",
  );
  const hints = [
    "拖动调整组内顺序",
    "添加到收藏",
    "仅用这条，替换当前组的主提示词和附加片段",
    "复制原文，保留变量占位符",
    "更多操作",
  ];
  expect(actions).toHaveLength(hints.length);
  for (const [index, action] of actions.entries()) {
    expect(action.getAttribute("aria-label")).toBeTruthy();
    await checkTip(action, hints[index]);
  }
  rerender(view(true));
  // 收藏后行移入独立排序分组，不能继续对已卸载的原节点发事件。
  expect(
    button("取消收藏 · " + defaults.prompts[0].name).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  await checkTip(button("取消收藏 · " + defaults.prompts[0].name), "取消收藏");
});

it("提示词库管理分类沿用标准按钮样式，与导入导出操作保持一致", () => {
  const { container } = render(
    <TooltipProvider>
      <LibraryView
        prompts={defaults.prompts.slice(0, 1)}
        organization={defaults.organization}
        manage={vi.fn()}
        shortcutIds={[]}
        filter="全部"
        setFilter={vi.fn()}
        toggleShortcut={vi.fn()}
        usePrompt={vi.fn()}
        appendAction={() => ["追加到工作台末尾", ListPlus, vi.fn()]}
        create={vi.fn()}
        edit={vi.fn()}
        remove={vi.fn()}
        move={vi.fn()}
        star={vi.fn()}
        copy={vi.fn()}
        share={vi.fn()}
        importContent={vi.fn()}
        exportContent={vi.fn()}
      />
    </TooltipProvider>,
  );
  const toolbar = container.querySelector('[aria-label="提示词导入导出"]');
  expect(toolbar).toBeTruthy();
  for (const name of ["管理分类", "导入", "导出提示词及组合"])
    expect(
      within(toolbar as HTMLElement)
        .getByRole("button", { name })
        .classList.contains("btn"),
    ).toBe(true);
});

it("模板说明在表单中可固定和关闭，不误提交。更新所有引用默认聚焦取消，换行符正常显示", async () => {
  const save = vi.fn();
  render(
    <TooltipProvider>
      <Editor
        initial={defaults.prompts[0]}
        shortcut={false}
        references={["测试组合"]}
        close={vi.fn()}
        save={save}
        busy={false}
      />
    </TooltipProvider>,
  );
  const name = screen.getByLabelText("名称");
  expect(document.activeElement).toBe(name);
  fireEvent.change(name, { target: { value: "改名" } });
  const help = button("如何使用模板变量");
  fireEvent.click(help);
  expect(screen.getByRole("tooltip").textContent).toContain("{{名称?}}");
  expect(help.getAttribute("type")).toBe("button");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(save).not.toHaveBeenCalled();
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.click(button("保存提示词"));
  const confirm = screen.getByRole("dialog", {
    name: "提示词被引用，如何保存？",
  });
  expect(document.activeElement).toBe(
    within(confirm).getByRole("button", { name: "取消" }),
  );
  expect(confirm.textContent).not.toContain("\\n");
  expect(save).not.toHaveBeenCalled();
});

it("组合保存提示随缺少名称、未选内容依次变化，禁用时仍不可提交", async () => {
  const save = vi.fn();
  render(
    <TooltipProvider>
      <OrderedPromptEditor
        kind="combo"
        initial={{ name: "", id: "", ids: [], star: false }}
        prompts={defaults.prompts.slice(0, 1)}
        close={vi.fn()}
        busy={false}
        save={save}
      />
    </TooltipProvider>,
  );
  await checkTip(button("保存"), "请先填写组合名称");
  fireEvent.change(screen.getByLabelText("组合名称"), {
    target: { value: "常用组合" },
  });
  await checkTip(button("保存"), "请至少选择一条提示词");
  fireEvent.click(button("保存"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(defaults.prompts[0].name));
  await checkTip(
    button("从组合移除这条提示词 · " + defaults.prompts[0].name),
    "从组合移除这条提示词",
  );
  await checkTip(button("保存"), "保存提示词及顺序到常用组合");
});

it("禅道全页只有一组待办类型和刷新按钮，复制与选择场景提示各自说明作用", async () => {
  const hook = renderHook(() =>
    useZentao({ ...defaults.integration, enabled: false }, vi.fn()),
  );
  const zen = {
    ...hook.result.current,
    data: {
      tasks: [ticket],
      bugs: [],
      task_total: 1,
      bug_total: 0,
      page: 1,
      time: Date.now(),
    },
    session: {
      account: "demo",
      name: "示例",
      server: "https://example.invalid",
      generation: 1,
    },
  };
  const { container } = render(
    <TooltipProvider>
      <QuickAccess
        zen={zen}
        configured
        opened={false}
        full
        open={vi.fn()}
        close={vi.fn()}
        settings={vi.fn()}
      >
        {null}
      </QuickAccess>
      <Picker
        zen={zen}
        data={defaults}
        chosen={[]}
        settings={vi.fn()}
        busy={false}
        reviewFirst={false}
        copy={vi.fn()}
        apply={vi.fn()}
        associate={vi.fn()}
      />
    </TooltipProvider>,
  );
  expect(container.querySelector(".zen-access")).toBeNull();
  expect(
    screen
      .getByRole("group", { name: "待办类型" })
      .classList.contains("stage-list"),
  ).toBe(true);
  await checkTip(button("刷新"), "刷新任务和 Bug");
  await checkTip(button("复制工单链接 · 任务 #8"), "复制工单链接");
  await checkTip(button("复制任务 #8 提示词"), "复制本条提示词");
  await checkTip(button("选择使用场景 · 任务 #8"), "选择使用场景");
  fireEvent.keyDown(window, { altKey: true, code: "Digit2" });
  expect(hook.result.current.kind).toBe("bug");
});

it("同一张工单在面板和工作台提示不同移除范围", async () => {
  const view = (linked: boolean) => (
    <TooltipProvider>
      <TicketList
        items={[ticket]}
        linked={linked}
        change={vi.fn()}
        disabled={false}
        generation={1}
      />
    </TooltipProvider>
  );
  const { rerender } = render(view(false));
  await checkTip(
    button("从面板已选中移除工单 · 任务 #8"),
    "从面板已选中移除工单",
  );
  rerender(view(true));
  await checkTip(
    button("移除此关联工单 · 任务 #8"),
    "移除此关联工单并取消对应勾选",
  );
});

it("冲突对比对所有已支持用途采用中文名称，同时保留原始正文", () => {
  for (const role of roles) {
    const body = "逐字保留\n{{输入}}";
    const detail = promptDetail({ ...defaults.prompts[0], role, body });
    expect(detail).not.toContain(role);
    expect(detail.endsWith(body)).toBe(true);
    expect(detail).not.toContain(" · 通用\n");
  }
});

it("项目规则的问号不随记录重复，错误靠近字段，文件选择迟到不覆盖新编辑", async () => {
  const zen = renderHook(() =>
    useZentao({ ...defaults.integration, enabled: false }, vi.fn()),
  ).result.current;
  const updates = renderHook(useUpdates).result.current;
  render(
    <TooltipProvider>
      <Settings
        data={defaults}
        save={vi.fn()}
        busy={false}
        zen={zen}
        tab="项目规则"
        change={vi.fn()}
        back={vi.fn()}
        clear={vi.fn()}
        updates={updates}
        open={vi.fn()}
        openTransfer={vi.fn()}
        shortcutStatus="active"
        drafts={[]}
        saveDrafts={vi.fn()}
      />
    </TooltipProvider>,
  );
  fireEvent.click(button("新增"));
  fireEvent.click(button("保存规则"));
  const input = screen.getByLabelText("匹配内容");
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute("aria-describedby")).toBe(
    screen.getByRole("alert").id,
  );
  fireEvent.change(input, { target: { value: "项目" } });
  fireEvent.change(screen.getByLabelText("推荐工作区"), {
    target: { value: "示例" },
  });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button("添加资料"));
  let resolve!: (value: references.MaterialSelection[]) => void;
  vi.spyOn(references, "chooseMaterials").mockReturnValue(
    new Promise<references.MaterialSelection[]>((done) => {
      resolve = done;
    }),
  );
  fireEvent.click(button("选择本地资料"));
  const material = screen.getByLabelText("资料路径或链接");
  fireEvent.change(material, { target: { value: "手动修改" } });
  await act(async () => resolve([{ path: "旧选择", kind: "file" }]));
  expect(material).toHaveProperty("value", "手动修改");
  const notify = vi.spyOn(toast, "error").mockReturnValue("mock");
  vi.mocked(references.chooseMaterials).mockRejectedValueOnce("选择资料失败");
  fireEvent.click(button("选择本地资料"));
  await waitFor(() =>
    expect(notify).toHaveBeenCalledExactlyOnceWith("选择资料失败"),
  );
  expect(material).toHaveProperty("value", "手动修改");
  // 前面已触发保存校验，名称仍为空。保留该字段错误，选择失败不能再插入第二条。
  expect(screen.getByRole("alert").textContent).toBe("请填写项目资料名称");
  expect(screen.queryByText(/选择资料失败/)).toBeNull();
  fireEvent.click(button("新增"));
  expect(
    screen.getAllByRole("button", { name: "默认组合如何生效" }),
  ).toHaveLength(1);
});

it("工作台按是否选了附加片段解释移除主项的效果，预览缺必填项时给出原因", async () => {
  const view = (count: number) => {
    const prompts = [
      { ...defaults.prompts[0], body: "{{内容}}" },
      defaults.prompts[1],
    ];
    const chosen = prompts.slice(0, count);
    return (
      <TooltipProvider>
        <Composer
          clear={vi.fn()}
          clearExtras={vi.fn()}
          notesOn
          mode="all"
          setMode={vi.fn()}
          mixed={false}
          editing={false}
          editableText=""
          ticketTail={{ text: "", segments: [] }}
          stale={false}
          updatePreview={vi.fn()}
          prompts={prompts}
          history={[]}
          star={vi.fn()}
          chosen={chosen}
          select={vi.fn()}
          values={{}}
          setField={vi.fn()}
          result={compose(chosen, {})}
          edit={vi.fn()}
          copy={vi.fn()}
          busy={false}
        />
      </TooltipProvider>
    );
  };
  const { rerender } = render(view(1));
  await checkTip(button("移除"), "从本次组合移除主提示词");
  await checkTip(button("编辑预览"), "请先填写必填项");
  rerender(view(2));
  await checkTip(button("移除"), "将首个片段设为主提示词");
  await checkTip(
    button("移除片段 · " + defaults.prompts[1].name),
    "从组合中移除附加片段",
  );
  fireEvent.click(button("任务说明会添加到哪里"));
  expect(screen.getByRole("tooltip").textContent).toContain("{{补充需求}}");
  expect(screen.getByRole("tooltip").textContent).toContain(
    "收尾阶段默认不引用",
  );
});

it("分享明确区分当前结果与全部，清空后恢复未选择状态", async () => {
  render(
    <TooltipProvider>
      <ExportPanel
        data={defaults}
        transfer={{ mode: "export" }}
        busy={false}
        run={vi.fn()}
        close={vi.fn()}
      />
    </TooltipProvider>,
  );
  await checkTip(button("预览分享"), "请先选择要分享的内容");
  await checkTip(button("全部内容"), "包含筛选外的内容");
  fireEvent.click(screen.getByRole("checkbox", { name: /^全选当前结果/ }));
  expect(
    screen.getByRole("checkbox", { name: /^取消全选当前结果/ }),
  ).toHaveProperty("checked", true);
  expect(button("预览分享")).toHaveProperty("disabled", false);
  fireEvent.click(button("清空选择"));
  expect(button("预览分享")).toHaveProperty("disabled", true);
});

it("本地试填仅使用仍存在的变量，改回模板能续填，空正文回到编辑区", () => {
  render(
    <TooltipProvider>
      <Editor
        initial={{ ...defaults.prompts[0], id: "", name: "", body: "  " }}
        shortcut={false}
        references={[]}
        close={vi.fn()}
        save={vi.fn()}
        busy={false}
      />
    </TooltipProvider>,
  );
  const body = screen.getByLabelText("提示词正文");
  fireEvent.click(button("试填预览"));
  expect(document.activeElement).toBe(body);
  expect(screen.queryByText("试填提示词变量")).toBeNull();
  const template = "检查 {{补充需求}} {{范围}}";
  fireEvent.change(body, { target: { value: template } });
  fireEvent.click(button("试填预览"));
  fireEvent.change(screen.getByLabelText("任务说明"), {
    target: { value: "临时说明" },
  });
  fireEvent.change(screen.getByLabelText("范围"), {
    target: { value: "临时范围" },
  });
  expect(document.querySelector(".trial-preview")?.textContent).toContain(
    "临时说明",
  );
  fireEvent.click(button("返回编辑"));
  fireEvent.change(body, { target: { value: "纯文本" } });
  fireEvent.click(button("试填预览"));
  expect(document.querySelector(".trial-preview")?.textContent).toBe("纯文本");
  fireEvent.click(button("返回编辑"));
  fireEvent.change(body, { target: { value: template } });
  fireEvent.click(button("试填预览"));
  expect(screen.getByDisplayValue("临时说明")).toBeTruthy();
  expect(screen.getByDisplayValue("临时范围")).toBeTruthy();
});

it("采用上一版先列出实际覆盖的名称、分类与正文，取消及采用均不直接保存", () => {
  const save = vi.fn();
  const initial = {
    ...defaults.prompts[0],
    name: "已保存名称",
    category: "Bug",
    body: "上次保存",
  };
  const previous = {
    ...initial,
    name: "更早名称",
    category: "需求",
    body: "更早正文",
    star: !initial.star,
  };
  render(
    <TooltipProvider>
      <Editor
        initial={initial}
        previous={previous}
        shortcut={false}
        references={[]}
        close={vi.fn()}
        save={save}
        busy={false}
      />
    </TooltipProvider>,
  );
  const name = screen.getByLabelText("名称");
  fireEvent.change(name, { target: { value: "新填写名称" } });
  fireEvent.click(button("自定义"));
  fireEvent.change(screen.getByLabelText("自定义分类"), {
    target: { value: "临时分类" },
  });
  fireEvent.click(button("上一版"));
  const dialog = screen.getByRole("dialog", { name: "查看并采用上一版" });
  for (const label of [
    "新填写名称",
    "临时分类",
    "更早名称",
    "需求",
    "更早正文",
    "上次保存",
  ])
    expect(dialog.textContent).toContain(label);
  expect(document.activeElement).toBe(button("返回"));
  fireEvent.click(button("返回"));
  expect(name).toHaveProperty("value", "新填写名称");
  expect(screen.getByDisplayValue("临时分类")).toBeTruthy();
  fireEvent.click(button("上一版"));
  fireEvent.click(button("采用上一版"));
  expect(screen.getByLabelText("名称")).toHaveProperty("value", previous.name);
  expect(screen.getByLabelText("提示词正文")).toHaveProperty(
    "value",
    previous.body,
  );
  expect(screen.getByRole("checkbox", { name: "收藏" })).toHaveProperty(
    "checked",
    initial.star,
  );
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button("保存提示词"));
  expect(save.mock.calls[0][0].category).toBe("需求");
});

/** 对比依据实际会保存的字段。旧库省略默认标记、属性顺序不同都不等于用户改动过。 */
it("采用上一版再还原正文不会误报修改，单改收藏不要求更新引用", () => {
  const initial = {
    ...defaults.prompts[0],
    id: "general",
    role: undefined,
    name: "复查名称",
    body: "保留缩进",
    star: false,
  };
  const previous = {
    ...initial,
    body: "更早的正文",
    role: "general" as const,
    constraint: false,
    passive: false,
  };
  const save = vi.fn();
  const close = vi.fn();
  render(
    <TooltipProvider>
      <Editor
        initial={initial}
        previous={previous}
        organization={defaults.organization}
        shortcut={false}
        references={["工作台"]}
        close={close}
        save={save}
        busy={false}
      />
    </TooltipProvider>,
  );
  fireEvent.click(button("上一版"));
  fireEvent.click(button("采用上一版"));
  const body = screen.getByLabelText("提示词正文");
  fireEvent.change(body, { target: { value: "  " + initial.body } });
  expect(button("保存提示词")).toHaveProperty("disabled", false);
  fireEvent.change(body, { target: { value: initial.body } });
  expect(button("保存提示词")).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: " " + initial.name + " " },
  });
  expect(button("保存提示词")).toHaveProperty("disabled", true);
  fireEvent.click(button("取消"));
  expect(close).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("checkbox", { name: "收藏" }));
  fireEvent.click(button("保存提示词"));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toMatchObject({
    star: true,
    id: initial.id,
    body: initial.body,
  });
});

/** 已绑定的旧分类只按原标识解析。同名重建的分类不能接管历史模板。 */
it.each(["改名", "删除", "停用"])(
  "采用上一版遇到分类%s时，对比和保存指向同一分类并保留来源边界",
  (action) => {
    const save = vi.fn();
    const config = structuredClone(defaults.organization);
    const original = config.categories.find((row) => row.name === "需求")!;
    const current = config.categories.find((row) => row.name === "Bug")!;
    const initial = {
      ...defaults.prompts[0],
      id: "custom",
      name: "自定义模板",
      category: current.name,
      categoryId: current.id,
      role: "general" as const,
      body: "新正文",
      constraint: false,
    };
    const previous = {
      ...initial,
      category: original.name,
      categoryId: original.id,
      role: "commit" as const,
      body: "旧正文",
      constraint: true,
      online: {
        origin: "sample",
        id: crypto.randomUUID(),
        version: 1,
        base: crypto.randomUUID(),
        upstream: crypto.randomUUID(),
      },
    };
    if (action === "改名") original.name = "研发说明";
    if (action === "删除") original.deleted = true;
    if (action === "停用") original.enabled = false;
    else
      config.categories.push({
        id: "new",
        name: previous.category,
        enabled: true,
      });
    const expected = original.deleted
      ? config.categories.find((row) => row.id === config.fallbackId)!
      : original;
    render(
      <TooltipProvider>
        <Editor
          initial={initial}
          previous={previous}
          organization={config}
          shortcut={false}
          references={[]}
          close={vi.fn()}
          save={save}
          busy={false}
        />
      </TooltipProvider>,
    );
    fireEvent.click(button("上一版"));
    const dialog = screen.getByRole("dialog", { name: "查看并采用上一版" });
    expect(dialog.textContent).toContain("分类 · " + expected.name);
    expect(dialog.textContent).toContain("模板用途 · 需求开发");
    expect(dialog.textContent).toContain("模板用途 · Git 收尾");
    expect(dialog.textContent).toContain("约束片段");
    if (action === "停用") expect(dialog.textContent).toContain("已停用");
    if (action === "删除") expect(dialog.textContent).toContain("原分类已失效");
    fireEvent.click(button("采用上一版"));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(button("保存提示词"));
    expect(save.mock.calls[0][0]).toMatchObject({
      id: initial.id,
      category: expected.name,
      categoryId: expected.id,
      role: previous.role,
      body: previous.body,
      constraint: true,
      passive: true,
    });
    expect(save.mock.calls[0][0].online).toBeUndefined();
  },
);

it("延迟保存时锁定编辑字段及排序，失败恢复原草稿继续填写", () => {
  const save = vi.fn();
  const initial = defaults.prompts[0];
  const edit = (busy: boolean) => (
    <TooltipProvider>
      <Editor
        initial={initial}
        shortcut={false}
        references={[]}
        close={vi.fn()}
        save={save}
        busy={busy}
      />
    </TooltipProvider>
  );
  const view = render(edit(false));
  fireEvent.change(screen.getByLabelText("提示词正文"), {
    target: { value: "待保存" },
  });
  fireEvent.click(button("保存提示词"));
  view.rerender(edit(true));
  for (const field of ["提示词正文", "名称"])
    expect(screen.getByLabelText(field).matches(":disabled")).toBe(true);
  expect(button("自定义变量").matches(":disabled")).toBe(true);
  view.rerender(edit(false));
  expect(screen.getByLabelText("提示词正文")).toHaveProperty("value", "待保存");
  expect(save).toHaveBeenCalledOnce();
  const group = (busy: boolean) => (
    <TooltipProvider>
      <OrderedPromptEditor
        kind="combo"
        initial={{ id: "", name: "", ids: [initial.id], star: false }}
        prompts={defaults.prompts}
        save={save}
        close={vi.fn()}
        busy={busy}
      />
    </TooltipProvider>
  );
  view.rerender(group(false));
  const field = screen.getByLabelText("组合名称");
  fireEvent.change(field, { target: { value: "临时组合" } });
  fireEvent.click(button("保存"));
  view.rerender(group(true));
  expect(field.matches(":disabled")).toBe(true);
  expect(
    screen.getByRole("button", { name: /从组合移除/ }).matches(":disabled"),
  ).toBe(true);
  view.rerender(group(false));
  expect(field).toHaveProperty("value", "临时组合");
  expect(save).toHaveBeenCalledTimes(2);
});

it("同一次分享中增减模板和依赖后保留路径转换，冲突不导出，副本与预览一致", async () => {
  const file = "D:\\资料\\合同.md";
  const source = structuredClone(defaults);
  source.prompts[0].body = [file, file].join("\n");
  source.prompts[1].body = "补充 {{约定名称}}\nD:\\客户\\合同.md";
  source.prompts[2].body = "`【" + file + "】`\nD:\\资料\\核对.md";
  source.combos = [
    { id: "selected", name: "审查材料", ids: [source.prompts[2].id] },
  ];
  const copy = vi.spyOn(clipboard, "writeClipboardText").mockResolvedValue();
  const save = vi.spyOn(exportApi, "saveLocal").mockResolvedValue(true);
  const view = (
    <TooltipProvider>
      <ExportPanel
        data={source}
        transfer={{ mode: "export" }}
        busy={false}
        run={(action) => void action()}
        close={vi.fn()}
      />
    </TooltipProvider>
  );
  const page = render(view);
  const pick = (index: number) =>
    fireEvent.click(
      document
        .querySelectorAll(".transfer-list label")
        [index].querySelector("input")!,
    );
  const edit = () => screen.getByLabelText("路径变量 " + file);
  const toggle = () => screen.getByRole("checkbox", { name: /将可转换/ });
  pick(0);
  fireEvent.click(button("预览分享"));
  fireEvent.click(toggle());
  fireEvent.change(edit(), { target: { value: "约定名称" } });
  fireEvent.click(button("返回选择"));
  pick(1);
  fireEvent.click(button("预览分享"));
  expect(toggle()).toHaveProperty("checked", true);
  expect(edit()).toHaveProperty("value", "约定名称");
  expect(screen.getByRole("alert").textContent).toContain("重名");
  expect(button("导出文件")).toHaveProperty("disabled", true);
  fireEvent.change(edit(), { target: { value: "合同原件" } });
  await act(async () => fireEvent.click(button("复制分享内容")));
  await act(async () => fireEvent.click(button("导出文件")));
  const raw = copy.mock.calls[0][0];
  expect(raw).toBe(save.mock.calls[0][1]);
  expect(JSON.parse(raw).prompts[0].body).toBe("{{合同原件}}\n{{合同原件}}");
  expect(raw).not.toContain(JSON.stringify(file));
  expect(source.prompts[0].body).toBe(file + "\n" + file);
  fireEvent.click(button("返回选择"));
  pick(1);
  fireEvent.click(screen.getByText(/^常用组合 0/));
  pick(0);
  fireEvent.click(screen.getByRole("checkbox", { name: /包含所选提示词/ }));
  fireEvent.click(button("预览分享"));
  expect(edit()).toHaveProperty("value", "合同原件");
  expect(screen.getByText(/部分位置保留原文/)).toBeTruthy();
  fireEvent.click(toggle());
  fireEvent.click(button("返回选择"));
  fireEvent.click(button("全部内容"));
  fireEvent.click(button("预览分享"));
  expect(toggle()).toHaveProperty("checked", false);
  fireEvent.click(toggle());
  fireEvent.click(button("返回选择"));
  fireEvent.click(button("清空选择"));
  fireEvent.click(screen.getByText(/^提示词 0/));
  pick(0);
  fireEvent.click(button("预览分享"));
  expect(edit()).not.toHaveProperty("value", "合同原件");
  page.unmount();
  render(view);
  pick(0);
  fireEvent.click(button("预览分享"));
  expect(toggle()).toHaveProperty("checked", false);
});

/** 分享路径是普通必填字段，用任务说明或链接作为名称会改变接收方的填写语义。 */
it.each(["补充需求", "任务链接", "禅道链接"])(
  "分享的路径变量不得变成 %s，修正后才能导出正常的必填项",
  async (reserved) => {
    const source = structuredClone(defaults);
    const file = "D:\\合成目录\\对照表.md";
    source.prompts[0].body = file;
    const write = vi
      .spyOn(clipboard, "writeClipboardText")
      .mockRejectedValueOnce(new Error("不可用"))
      .mockResolvedValue();
    render(
      <TooltipProvider>
        <ExportPanel
          data={source}
          transfer={{
            mode: "export",
            selection: {
              prompts: [source.prompts[0].id],
              combos: [],
              shortcuts: [],
            },
          }}
          busy={false}
          run={(action) => void action()}
          close={vi.fn()}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /将可转换/ }));
    await act(async () => fireEvent.click(button("复制分享内容")));
    expect(screen.getByRole("alert").textContent).toContain("剪贴板不可用");
    const variable = screen.getByLabelText("路径变量 " + file);
    fireEvent.change(variable, { target: { value: " " + reserved + " " } });
    expect(button("导出文件")).toHaveProperty("disabled", true);
    expect(button("复制分享内容")).toHaveProperty("disabled", true);
    const issue = screen.getByRole("alert");
    expect(issue.textContent).toContain("专用");
    expect(variable.getAttribute("aria-invalid")).toBe("true");
    expect(variable.getAttribute("aria-describedby")).toBe(issue.id);
    expect(screen.queryByText(/转换 1 条/)).toBeNull();
    expect(screen.getByLabelText("可导入的分享内容")).toHaveProperty(
      "value",
      "",
    );
    fireEvent.change(variable, { target: { value: "对照表路径" } });
    expect(variable.getAttribute("aria-invalid")).not.toBe("true");
    await act(async () => fireEvent.click(button("复制分享内容")));
    expect(write).toHaveBeenCalledTimes(2);
    const prompt = JSON.parse(write.mock.calls[1][0]).prompts[0];
    expect(prompt.body).toBe("{{对照表路径}}");
    expect(
      compose([{ ...source.prompts[0], body: prompt.body }], {}).missing,
    ).toEqual(["对照表路径"]);
  },
);

/** 快速浏览时先终止无操作成功提示，错误、查看和可恢复操作仍然可达。 */
it("历史滚动时首帧只撤下普通成功提示，保留撤销和失败", async () => {
  render(
    <>
      <NoticeHost dark={false} />
      <div className="library-records" aria-label="记录列表" />
    </>,
  );
  toast.success("刚刚复制");
  toast.success("可恢复的删除", {
    action: { label: "撤销", onClick: vi.fn() },
  });
  toast.error("未能保存记录");
  const success = (await screen.findByText("刚刚复制")).closest(
    "[data-sonner-toast]",
  )!;
  const recover = (await screen.findByText("可恢复的删除")).closest(
    "[data-sonner-toast]",
  )!;
  const error = (await screen.findByText("未能保存记录")).closest(
    "[data-sonner-toast]",
  )!;
  fireEvent.scroll(screen.getByLabelText("记录列表"));
  expect(success.hasAttribute("data-retiring")).toBe(true);
  expect(recover.hasAttribute("data-retiring")).toBe(false);
  expect(error.hasAttribute("data-retiring")).toBe(false);
  expect(
    within(recover as HTMLElement).getByRole("button", { name: "撤销" }),
  ).toBeTruthy();
});

it.each(["保存失败", "主动滚动", "再次选择"])(
  "收藏后%s，后续列表重排不应抢回原条目",
  async (reason) => {
    let resolve!: (value: boolean) => void;
    const saving = new Promise<boolean>((done) => (resolve = done));
    const view = (star: boolean) => (
      <TooltipProvider>
        <LibraryView
          prompts={[
            { ...defaults.prompts[0], star },
            { ...defaults.prompts[1], star: false },
          ]}
          shortcutIds={[]}
          filter="全部"
          setFilter={vi.fn()}
          toggleShortcut={vi.fn()}
          usePrompt={vi.fn()}
          appendAction={() => ["追加", ListPlus, vi.fn()]}
          create={vi.fn()}
          edit={vi.fn()}
          remove={vi.fn()}
          move={vi.fn()}
          star={() => saving}
          copy={vi.fn()}
          share={vi.fn()}
          importContent={vi.fn()}
          exportContent={vi.fn()}
        />
      </TooltipProvider>
    );
    const { rerender } = render(view(false));
    const origin = button("收藏 · " + defaults.prompts[0].name);
    origin.focus();
    fireEvent.click(origin);
    if (reason === "主动滚动") fireEvent.wheel(origin, { deltaY: 100 });
    if (reason === "再次选择")
      button("收藏 · " + defaults.prompts[1].name).focus();
    await act(async () => resolve(reason !== "保存失败"));
    rerender(view(true));
    expect(document.activeElement).not.toBe(
      button("取消收藏 · " + defaults.prompts[0].name),
    );
  },
);

it("同名组合成员按当前可见顺序区分拖动和移除，移除第二行只保留第一条", () => {
  const prompts = defaults.prompts.slice(0, 2).map((p) => ({
    ...p,
    name: "同名规范",
    body: "不可写入操作名的正文" + p.id,
  }));
  const submit = vi.fn();
  render(
    <TooltipProvider>
      <OrderedPromptEditor
        kind="combo"
        initial={{
          id: "combo",
          name: "检查",
          ids: prompts.map((p) => p.id),
          star: false,
        }}
        prompts={prompts}
        close={vi.fn()}
        busy={false}
        save={submit}
      />
    </TooltipProvider>,
  );
  for (const number of [1, 2]) {
    const label = "同名规范 · 第 " + number + " 项";
    const row = button("排序 " + label).closest<HTMLElement>(".sort-row")!;
    expect(
      within(row).getByRole("button", {
        name: "从组合移除这条提示词 · " + label,
      }),
    ).toBeTruthy();
    expect(row.textContent).not.toContain("不可写入操作名的正文");
  }
  fireEvent.click(button("从组合移除这条提示词 · 同名规范 · 第 2 项"));
  expect(button("排序 同名规范")).toBeTruthy();
  fireEvent.click(button("保存"));
  expect(submit.mock.calls[0][0].ids).toEqual([prompts[0].id]);
});

it("补记操作出现时旧成功立即退场，错误和撤销仍保留", async () => {
  const view = (recoveryBar?: HTMLElement) => (
    <>
      <NoticeHost dark={false} recoveryBar={recoveryBar} />
      <div className="history-feedback" role="status">
        本次未记入历史
      </div>
    </>
  );
  const { rerender } = render(view());
  toast.success("上一笔已复制");
  toast.success("临时移除", { action: { label: "撤销", onClick: vi.fn() } });
  toast.error("其他保存失败");
  const previous = (await screen.findByText("上一笔已复制")).closest(
    "[data-sonner-toast]",
  )!;
  const undo = (await screen.findByText("临时移除")).closest(
    "[data-sonner-toast]",
  )!;
  const failure = (await screen.findByText("其他保存失败")).closest(
    "[data-sonner-toast]",
  )!;
  rerender(view(screen.getByText("本次未记入历史")));
  expect(previous.hasAttribute("data-retiring")).toBe(true);
  expect(undo.hasAttribute("data-retiring")).toBe(false);
  expect(failure.hasAttribute("data-retiring")).toBe(false);
});

it("分享预览从顶部开始，返回选择保留两层滚动和当前查询，禁止直接聚焦复制", () => {
  render(
    <TooltipProvider>
      <ExportPanel
        data={defaults}
        transfer={{ mode: "export" }}
        busy={false}
        run={(action) => void action()}
        close={vi.fn()}
      />
    </TooltipProvider>,
  );
  const criteria = screen.getByPlaceholderText("搜索分享内容");
  fireEvent.change(criteria, { target: { value: "通用" } });
  fireEvent.click(document.querySelector(".transfer-list input")!);
  const outer = criteria.closest<HTMLElement>(".transfer")!;
  outer.scrollTop = 35;
  outer.querySelector<HTMLElement>(".transfer-list")!.scrollTop = 128;
  fireEvent.click(button("预览分享"));
  expect(outer.scrollTop).toBe(0);
  expect(document.activeElement).toBe(outer.querySelector(".transfer-summary"));
  fireEvent.click(button("返回选择"));
  expect(outer.scrollTop).toBe(35);
  expect(outer.querySelector(".transfer-list")?.scrollTop).toBe(128);
  expect(screen.getByPlaceholderText("搜索分享内容")).toHaveProperty(
    "value",
    "通用",
  );
  expect(document.activeElement).toBe(button("预览分享"));
});

it("进入下一次输入时原成功不再盖住编辑区，保留上次失败和撤销", async () => {
  render(
    <>
      <NoticeHost dark={false} />
      <textarea aria-label="另一项说明" />
    </>,
  );
  toast.success("已成功关联");
  toast.success("可以撤销", { action: { label: "撤销", onClick: vi.fn() } });
  toast.error("前一操作未完成");
  const previous = (await screen.findByText("已成功关联")).closest(
    "[data-sonner-toast]",
  )!;
  const recover = (await screen.findByText("可以撤销")).closest(
    "[data-sonner-toast]",
  )!;
  const failure = (await screen.findByText("前一操作未完成")).closest(
    "[data-sonner-toast]",
  )!;
  expect(previous.hasAttribute("data-retiring")).toBe(false);
  fireEvent.input(screen.getByLabelText("另一项说明"), {
    target: { value: "下一项" },
  });
  expect(previous.hasAttribute("data-retiring")).toBe(true);
  expect(recover.hasAttribute("data-retiring")).toBe(false);
  expect(failure.hasAttribute("data-retiring")).toBe(false);
});

/** 成功、错误和可操作通知共享一个底部队列，换页和工具栏尺寸不参与定位。 */
it("工作台与弹窗共用底部居中的通知，缩放、切页和主题切换不重建队列", async () => {
  const scene = (dialog: boolean) => (
    <>
      <NoticeHost dark={dialog} />
      {dialog ? (
        <div className="modal" role="dialog">
          <button>保存阶段</button>
        </div>
      ) : (
        <div className="workspace">
          <button>复制组合</button>
        </div>
      )}
    </>
  );
  const { rerender } = render(scene(false));
  toast.success("组合已复制");
  const host = (await screen.findByText("组合已复制")).closest(
    "[data-sonner-toaster]",
  )!;
  expect(host.getAttribute("data-x-position")).toBe("center");
  expect(host.getAttribute("data-y-position")).toBe("bottom");
  expect(host.getAttribute("data-sonner-theme")).toBe("light");
  fireEvent.scroll(button("复制组合").parentElement!);
  rerender(scene(true));
  button("保存阶段").focus();
  fireEvent(window, new Event("resize"));
  toast.success("阶段已更新");
  toast.error("另一次保存失败");
  for (const text of ["阶段已更新", "另一次保存失败"]) {
    expect(
      (await screen.findByText(text)).closest("[data-sonner-toaster]"),
    ).toBe(host);
  }
  expect(host.getAttribute("data-sonner-theme")).toBe("dark");
  expect(document.querySelectorAll("[data-sonner-toaster]")).toHaveLength(1);
  expect(document.activeElement).toBe(button("保存阶段"));
});

/** 列表恢复焦点可能先于首条通知入列。滚动不应改变位置，也不能重派操作。 */
it("列表回焦和滚动后撤销仍可用，关闭相邻提示不触发撤销", async () => {
  render(
    <>
      <NoticeHost dark={false} />
      <div data-notice-region>
        <button>返回记录</button>
        <button>相邻操作</button>
      </div>
    </>,
  );
  const trigger = button("返回记录");
  trigger.focus();
  const undo = vi.fn();
  toast.success("已移除记录", { action: { label: "撤销删除", onClick: undo } });
  const action = await screen.findByRole("button", { name: "撤销删除" });
  const host = action.closest("[data-sonner-toaster]")!;
  const offset = host.getAttribute("style");
  fireEvent.scroll(trigger.parentElement!);
  expect(host.getAttribute("style")).toBe(offset);
  expect(document.activeElement).toBe(trigger);
  toast.info("记录列表已刷新");
  const card = (await screen.findByText("记录列表已刷新")).closest<HTMLElement>(
    "[data-sonner-toast]",
  )!;
  fireEvent.click(within(card).getByRole("button", { name: "关闭提示" }));
  expect(undo).not.toHaveBeenCalled();
  fireEvent.click(action);
  expect(undo).toHaveBeenCalledOnce();
});

/** 点击通知关闭叉不能被弹窗当成点击遮罩，也不能让操作焦点离开当前表单。 */
it("关闭阶段保存通知不会一并关闭弹窗，遮罩仍能单独关闭", async () => {
  const close = vi.fn();
  render(
    <TooltipProvider>
      <NoticeHost dark={false} />
      <Modal title="管理阶段" close={close}>
        <input aria-label="阶段名称" />
      </Modal>
    </TooltipProvider>,
  );
  toast.success("已更新阶段");
  const message = (await screen.findByText("已更新阶段")).closest<HTMLElement>(
    "[data-sonner-toast]",
  )!;
  const dismiss = within(message).getByRole("button", { name: "关闭提示" });
  // jsdom 不实现浏览器的指针捕获，保留其余完整的按下、抬起和点击事件。
  dismiss.setPointerCapture = vi.fn();
  const current = document.activeElement;
  fireEvent.pointerDown(dismiss);
  fireEvent.pointerUp(dismiss);
  fireEvent.click(dismiss);
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(current);
  const shade = document.querySelector(".shade")!;
  fireEvent.pointerDown(shade);
  fireEvent.pointerUp(shade);
  fireEvent.click(shade);
  expect(close).toHaveBeenCalledOnce();
});
