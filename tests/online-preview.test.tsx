// @vitest-environment jsdom
/**
 * 使用合成工单和虚拟路径验证在线正文保护。文件检查 Hook 被替身拦截，测试不访问本机路径。
 * @author ahui
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  Composer,
  Preview,
  isPassivePreview,
} from "../src/components/Composer";
import {
  TicketPrompt,
  type TicketCopy,
} from "../src/components/zentao/TicketPrompt";
import { Picker } from "../src/components/zentao/Picker";
import { BatchPreview } from "../src/components/zentao/BatchPreview";
import { defaults } from "../src/data/defaults";
import { useReferences } from "../src/hooks/useReferences";
import type { Zen } from "../src/hooks/useZentao";
import { renderBatch, type Ticket } from "../src/lib/zentao";
import { compose, type Prompt } from "../src/lib/prompts";

vi.mock("../src/hooks/useReferences", () => ({
  // 复制摘要只是订阅已展示路径，不得在离线正文上引入检查。
  useReferenceSnapshot: () => ({
    states: new Map(),
    pending: false,
    limited: false,
    error: "",
  }),
  useReferences: vi.fn(() => ({ paths: [], states: new Map() })),
}));
const task: Ticket = {
  kind: "task",
  id: 1,
  title: "任务",
  link: "https://example.invalid/task-view-1.html",
  status: "待处理",
  priority: "1",
  project: "",
  product: "",
  execution: "",
  deadline: "",
};
const bug: Ticket = {
  ...task,
  kind: "bug",
  title: "缺陷",
  link: "https://example.invalid/bug-view-1.html",
};
const local: Prompt = {
  id: "develop",
  name: "本地任务",
  body: "本地【D:/example/local.md】",
  category: "需求",
  star: false,
};
const online: Prompt = {
  id: "fix",
  name: "在线缺陷",
  body: "在线【D:/example/remote.md】",
  category: "Bug",
  star: false,
  online: {
    origin: "example",
    id: crypto.randomUUID(),
    version: 1,
    base: crypto.randomUUID(),
    upstream: crypto.randomUUID(),
  },
};
const library = [local, online];
const batch = { items: [task, bug], secondary: [online.id] };
const zen = {
  selected: [],
  supplement: "",
  data: { tasks: [task], bugs: [bug], task_total: 1, bug_total: 1 },
} as unknown as Zen;
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** 既不交给路径探测，也不生成可操作的本地链接。 */
function expectPlainText(withCopy = false) {
  expect(vi.mocked(useReferences).mock.calls.length).toBeGreaterThan(0);
  expect(vi.mocked(useReferences).mock.calls.every(([text]) => !text)).toBe(
    true,
  );
  const preview = document.querySelector("div.preview-text");
  expect(preview?.textContent).toContain(online.body);
  // 分段复制只取生成文本。禁止把路径变为链接或在正文内添加其他操作。
  expect(preview?.querySelector("button:not(.preview-copy),a")).toBeNull();
  const buttons = preview?.querySelectorAll(".preview-copy");
  if (withCopy) {
    expect(buttons?.length).toBeGreaterThan(0);
    buttons?.forEach((button) => expect(button.textContent).toBe(""));
  } else expect(buttons).toHaveLength(0);
}

it("行内资料、工单和说明使用同一链接样式，受保护内容只有着色且逐字保留", () => {
  const result = compose(
    [{ ...online, body: "规范：{{规范参考资料}}\n{{禅道链接}}\n{{补充需求}}" }],
    {
      规范参考资料: "D:/example/spec.md",
      禅道链接: task.link,
      补充需求: "【D:/example/note.md】",
    },
  );
  const view = render(
    <TooltipProvider>
      <Preview text={result.text} segments={result.segments} passive />
    </TooltipProvider>,
  );
  const preview = view.container.querySelector(".preview-text")!;
  expect(preview.textContent).toBe(result.text);
  expect(
    [...preview.querySelectorAll(".preview-link")].map(
      (node) => node.textContent,
    ),
  ).toEqual(["D:/example/spec.md", task.link, "D:/example/note.md"]);
  expect(preview.querySelector("button,a")).toBeNull();
  expect(vi.mocked(useReferences).mock.calls.every(([text]) => !text)).toBe(
    true,
  );
});

it("只判断实际参与输出的模板，脱离来源和无法核实的在线快照保持保护", () => {
  const result = (mode: "all" | "task" | "bug") =>
    renderBatch([local], {}, batch, library, mode).segments;
  expect(isPassivePreview(result("task"), library)).toBe(false);
  expect(isPassivePreview(result("bug"), library)).toBe(true);
  expect(isPassivePreview(result("all"), [local])).toBe(true);
  expect(
    isPassivePreview(result("all"), [
      local,
      { ...online, online: undefined, passive: true },
    ]),
  ).toBe(true);
});

it.each([false, true])(
  "工作台合并及展开预览仍保护在线 Bug 组，手改状态为 %s",
  (editing) => {
    const result = renderBatch([local], {}, batch, library, "all");
    render(
      <TooltipProvider>
        <Composer
          prompts={library}
          chosen={[local]}
          result={editing ? { ...result, segments: [] } : result}
          mode="all"
          mixed
          editableText={result.text}
          ticketTail={{ text: "", segments: [] }}
          values={{}}
          history={[]}
          notesOn={false}
          stale={false}
          editing={editing}
          passive={editing || undefined}
          busy={false}
          clear={vi.fn()}
          clearExtras={vi.fn()}
          setMode={vi.fn()}
          updatePreview={vi.fn()}
          star={vi.fn()}
          select={vi.fn()}
          setField={vi.fn()}
          edit={vi.fn()}
          copy={vi.fn()}
        />
      </TooltipProvider>,
    );
    if (!editing) expectPlainText();
    click("展开预览");
    expect(document.querySelectorAll("div.preview-text")).toHaveLength(
      editing ? 1 : 2,
    );
    expectPlainText();
  },
);

it("批量切换分组及确认合并复制时，预览和历史得到相同的保护标记", () => {
  const copy = vi.fn();
  render(
    <TooltipProvider>
      <BatchPreview
        batch={batch}
        primary={[local]}
        library={library}
        zen={zen}
        busy={false}
        copy={copy}
        close={vi.fn()}
      />
    </TooltipProvider>,
  );
  expect(useReferences).toHaveBeenCalledWith(["D:/example/local.md"]);
  click("复制预览 · 1 条");
  expect(copy.mock.calls[0][4]).toBe(false);
  vi.mocked(useReferences).mockClear();
  click("Bug");
  expectPlainText(true);
  click("复制预览 · 1 条");
  expect(copy.mock.calls[1][4]).toBe(true);
  click("合并");
  expectPlainText(true);
  click("复制预览 · 2 条");
  click("合并复制");
  expect(copy.mock.calls[2][4]).toBe(true);
});

it("单条工单自动匹配在线场景后，复制与预览都按纯文本处理", () => {
  const copy = vi.fn();
  render(
    <TooltipProvider>
      <TicketPrompt
        data={{ ...defaults, prompts: library, combos: [] }}
        zen={zen}
        ticket={bug}
        action="scene"
        close={vi.fn()}
        copy={copy}
        apply={vi.fn()}
        associate={vi.fn()}
        busy={false}
      />
    </TooltipProvider>,
  );
  expectPlainText(true);
  click("复制本条");
  expect(copy.mock.calls[0][4]).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /^复制本段 · 主提示词/ }));
  expect(copy.mock.calls[1][1]).toBe(online.body);
  expect(copy.mock.calls[1][3]).toBeUndefined();
  expect(copy.mock.calls[1][4]).toBe(true);
});

it("工单行快捷复制绕过预览窗口时也传递纯文本标记", () => {
  const copy = vi.fn();
  const view = {
    query: "",
    filter: { project: "", status: "", priority: "" },
  };
  const picker: Zen = {
    ...zen,
    kind: "bug",
    views: { bug: view, task: view },
    scrolls: { current: { bug: 0, task: 0 } },
    session: {
      generation: 1,
      name: "测试",
      account: "demo",
      server: "https://example.invalid",
    },
  };
  render(
    <TooltipProvider>
      <Picker
        zen={picker}
        data={{ ...defaults, prompts: library, combos: [] }}
        chosen={[]}
        busy={false}
        reviewFirst={false}
        copy={copy}
        settings={vi.fn()}
        apply={vi.fn()}
        associate={vi.fn()}
      />
    </TooltipProvider>,
  );
  click("复制Bug #1 提示词");
  expect(copy).toHaveBeenCalledWith(
    online.name,
    expect.stringContaining(online.body),
    [bug],
    undefined,
    true,
    undefined,
    {
      segments: expect.arrayContaining([
        expect.objectContaining({ kind: "prompt", promptId: online.id }),
      ]),
    },
  );
});

/** 两组工单同号、两处填写同文时，不能根据字符串相同推断另一组已经复制。 */
it("批量预览只对已成功复制并完整覆盖两组输入的同一版免除放弃确认", () => {
  const copy = vi.fn<TicketCopy>();
  const close = vi.fn();
  const primary = { ...local, body: "任务范围 {{核对任务}}" };
  const secondary = { ...online, body: "缺陷范围 {{核对缺陷}}" };
  render(
    <TooltipProvider>
      <BatchPreview
        batch={batch}
        primary={[primary]}
        library={[primary, secondary]}
        zen={zen}
        busy={false}
        copy={copy}
        close={close}
      />
    </TooltipProvider>,
  );
  const fill = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const checkProtected = () => {
    click("返回选择");
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "放弃填写" })).toBeTruthy();
    click("取消");
  };
  fill("核对任务", "相同文字");
  click("Bug");
  fill("核对缺陷", "相同文字");
  click("任务");
  click("复制预览 · 1 条");
  expect(copy.mock.calls[0][1]).toContain("任务范围 相同文字");
  expect(copy.mock.calls[0][1]).not.toContain("缺陷范围");
  act(() => copy.mock.calls[0][3]?.());
  checkProtected();
  click("合并");
  expect(screen.getByLabelText("核对缺陷")).toHaveProperty("value", "相同文字");
  click("复制预览 · 2 条");
  click("合并复制");
  // 尚无成功回执，失败和等待都不能解除保护。回执到达前继续修改也必须保留新版。
  checkProtected();
  fill("核对缺陷", "新内容");
  act(() => copy.mock.calls[1][3]?.());
  checkProtected();
  click("复制预览 · 2 条");
  click("合并复制");
  expect(copy).toHaveBeenCalledTimes(3);
  expect(copy.mock.calls[2][1]).toContain("缺陷范围 新内容");
  expect(copy.mock.calls[2][1]).toContain("任务范围 相同文字");
  act(() => copy.mock.calls[2][3]?.());
  click("返回选择");
  expect(close).toHaveBeenCalledTimes(1);
});
