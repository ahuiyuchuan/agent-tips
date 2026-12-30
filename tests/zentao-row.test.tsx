// @vitest-environment jsdom
/** 验证工单标题链接与整行选择的点击区域互不覆盖。@author ahui */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { invoke } from "@tauri-apps/api/core";
import { TicketRow } from "../src/components/zentao/TicketRow";
import type { Ticket } from "../src/lib/zentao";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));

const desktop = vi.mocked(invoke);
const ticket: Ticket = {
  kind: "task",
  id: 67316,
  title: "工单标题",
  status: "激活",
  priority: "3",
  project: "示例项目",
  product: "",
  execution: "",
  deadline: "",
  link: "https://zentao.example.invalid/task-view-67316.html",
};

beforeEach(() => {
  desktop.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

function renderRow(toggle = vi.fn(), run = vi.fn()) {
  const view = render(
    <TooltipProvider>
      <TicketRow
        ticket={ticket}
        generation={1}
        checked={false}
        toggle={toggle}
        disabled={false}
        run={run}
        hint={() => "复制提示词"}
      />
    </TooltipProvider>,
  );
  return { ...view, toggle, run };
}

it("点击行内标题列空白只选择工单", () => {
  const { container, toggle } = renderRow();
  const titleCell = container.querySelector(".ticket-title-cell");

  fireEvent.click(titleCell!);

  expect(toggle).toHaveBeenCalledExactlyOnceWith(true);
  expect(desktop).not.toHaveBeenCalled();
});

it("编号和项目名只选中工单，操作图标和键盘激活不会额外切换选择", () => {
  const { getByText, getByRole, toggle } = renderRow();
  fireEvent.click(getByText("#67316"));
  fireEvent.click(getByText("示例项目"));
  const copy = getByRole("button", { name: "复制任务 #67316 提示词" });
  fireEvent.click(copy.querySelector("svg")!);
  fireEvent.keyDown(copy, { key: "Enter" });
  expect(toggle).toHaveBeenCalledTimes(2);
  expect(desktop).not.toHaveBeenCalled();
});

it("只有标题链接打开禅道详情", async () => {
  const { getByRole, toggle } = renderRow();

  fireEvent.click(
    getByRole("button", { name: "在浏览器打开任务 #67316 工单标题" }),
  );
  await waitFor(() =>
    expect(desktop).toHaveBeenCalledWith("open_link", {
      target: "task",
      id: 67316,
      generation: 1,
    }),
  );

  expect(toggle).not.toHaveBeenCalled();
});

it("行选择忽略组合输入、按键重复与额外修饰键，保留空格和回车", () => {
  const { getByRole, toggle } = renderRow();
  const row = getByRole("row");
  for (const extra of [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
    { metaKey: true },
  ]) {
    fireEvent.keyDown(row, { key: "Enter", ...extra });
    fireEvent.keyDown(row, { key: " ", ...extra });
  }
  expect(toggle).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: " " });
  fireEvent.keyDown(row, { key: "Enter" });
  expect(toggle).toHaveBeenCalledTimes(2);
});

it.each([
  ["F10", "仅关联到工作台预览", "associate"],
  ["ContextMenu", "填写单项说明", "note"],
])("工单用 %s 与右键共用菜单，%s 不联动勾选", async (key, label, action) => {
  const { getByRole, findByRole, queryByRole, toggle, run } = renderRow();
  const row = getByRole("row");
  row.focus();
  for (const extra of [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { altKey: true },
  ]) {
    fireEvent.keyDown(row, { key, shiftKey: key === "F10", ...extra });
    expect(queryByRole("menu")).toBeNull();
  }
  fireEvent.keyDown(row, { key, shiftKey: key === "F10" });
  const item = await findByRole("menuitem", { name: label });
  expect(
    getByRole("menu", { name: /任务 #67316/ }).getAttribute("aria-labelledby"),
  ).toBe(row.id);
  item.focus();
  fireEvent.keyDown(item, { key: "Enter" });
  await waitFor(() => expect(queryByRole("menu")).toBeNull());
  expect(run).toHaveBeenCalledExactlyOnceWith(action);
  expect(toggle).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(row));
});
