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

function renderRow(toggle = vi.fn()) {
  const view = render(
    <TooltipProvider>
      <TicketRow
        ticket={ticket}
        generation={1}
        checked={false}
        toggle={toggle}
        disabled={false}
        run={vi.fn()}
        hint={() => "复制提示词"}
      />
    </TooltipProvider>,
  );
  return { ...view, toggle };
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
