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
import { BookOpen } from "lucide-react";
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
import { useUpdates } from "../src/hooks/useUpdates";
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
    "仅使用这条提示词，替换当前组合",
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
  expect(button("取消收藏").getAttribute("aria-pressed")).toBe("true");
  await checkTip(button("取消收藏"), "取消收藏");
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
  await checkTip(button("从组合移除这条提示词"), "从组合移除这条提示词");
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
  await checkTip(button("复制工单链接"), "复制工单链接");
  await checkTip(button("复制任务 #8 提示词"), "复制本条提示词");
  await checkTip(button("选择使用场景"), "选择使用场景");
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
  await checkTip(button("从面板已选中移除工单"), "从面板已选中移除工单");
  rerender(view(true));
  await checkTip(button("移除此关联工单"), "移除此关联工单");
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
  await checkTip(button("移除片段"), "从组合中移除附加片段");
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
