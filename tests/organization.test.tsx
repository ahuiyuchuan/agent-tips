// @vitest-environment jsdom
/**
 * 分类、流程和阶段作为独立本机配置维护，测试迁移、删除与备份边界。
 * @author ahui
 */
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrganizationDialog } from "../src/components/OrganizationDialog";
import { defaults } from "../src/data/defaults";
import {
  buildBackup,
  encodePackage,
  parsePackage,
  restoredLibrary,
} from "../src/lib/packages";
import { librarySchema, type Library } from "../src/lib/prompts";
import { localCategories } from "../src/lib/prompts";
import baseCss from "../src/index.css?inline";

afterEach(cleanup);

function showManager(
  initial: "categories" | "flows",
  data = structuredClone(defaults),
  save: (next: Library) => Promise<boolean> = async () => true,
) {
  return render(
    <TooltipProvider>
      <OrganizationDialog
        data={data}
        initial={initial}
        close={vi.fn()}
        save={save}
        active={[]}
        drafts={[]}
        busy={false}
      />
    </TooltipProvider>,
  );
}

function button(name: string) {
  return screen.getByRole("button", { name });
}

describe("分类、流程与阶段配置", () => {
  it("仅在确有未分类内容时显示被动的未分类项", () => {
    const data = structuredClone(defaults);
    const fallback = data.organization.fallbackId;
    expect(localCategories(data.prompts, data.organization)).not.toContain(
      "未分类",
    );
    data.prompts[0] = {
      ...data.prompts[0],
      category: "未分类",
      categoryId: fallback,
    };
    expect(localCategories(data.prompts, data.organization)).toContain(
      "未分类",
    );
    showManager("categories", data);
    const row = screen.getByRole("group", { name: "未分类" });
    expect(within(row).queryByRole("button")).toBeNull();
    expect(within(row).queryByRole("button", { name: /排序/ })).toBeNull();
  });

  it("分类顺序使用拖拽手柄并保留业务动作按钮规范", () => {
    showManager("categories");
    const dialog = screen.getByRole("dialog", { name: "管理分类" });
    const row = screen.getByRole("group", { name: "需求" });
    expect(screen.getByRole("button", { name: "排序 需求" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "重命名" })).toBeTruthy();
    expect(within(row).queryByText("上移")).toBeNull();
    expect(within(row).queryByText("下移")).toBeNull();
    expect(dialog.classList.contains("wide")).toBe(false);
    expect(
      dialog.querySelector(
        ".organization-manager .sort-row > .organization-row",
      ),
    ).toBeTruthy();
  });

  it("管理流程的新增入口与第一条配置之间保留统一面板间距", () => {
    showManager("flows");
    const heading = screen.getByRole("button", {
      name: "新增流程",
    }).parentElement!;

    expect(heading.classList.contains("organization-list-heading")).toBe(true);
    expect(baseCss).toMatch(
      /\.organization-list-heading\s*\{\s*margin-bottom:\s*var\(--panel-gap\);/,
    );
  });

  it("分类重命名保留稳定 ID，并同步提示词显示名称", async () => {
    const data = structuredClone(defaults);
    const source = data.prompts.find((prompt) => prompt.id === "general")!;
    let persisted: Library | undefined;
    const save = vi.fn(async (next: Library) => {
      persisted = librarySchema.parse(next);
      return true;
    });
    showManager("categories", data, save);

    fireEvent.click(
      within(screen.getByRole("group", { name: "需求" })).getByRole("button", {
        name: "重命名",
      }),
    );
    fireEvent.change(screen.getByLabelText("分类名称"), {
      target: { value: "研发任务" },
    });
    fireEvent.click(button("保存"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const next = persisted!;
    const renamed = next.organization.categories.find(
      (category) => category.id === source.categoryId,
    );
    const prompt = next.prompts.find((item) => item.id === source.id)!;
    expect(renamed?.name).toBe("研发任务");
    expect(prompt).toMatchObject({
      category: "研发任务",
      categoryId: source.categoryId,
      body: source.body,
    });
    expect(data.prompts.find((item) => item.id === source.id)).toEqual(source);
  });

  it("删除分类前迁移其提示词，保留提示词正文、组合、快捷追问和历史", async () => {
    const data = structuredClone(defaults);
    data.history = [
      { id: "history", name: "旧分类记录", text: "保留原始正文", time: 1 },
    ];
    const source = data.prompts.find((prompt) => prompt.id === "general")!;
    const combo = {
      id: "category-ref",
      name: "引用分类提示词",
      ids: [source.id],
    };
    data.combos.push(combo);
    let persisted: Library | undefined;
    const save = vi.fn(async (next: Library) => {
      persisted = librarySchema.parse(next);
      return true;
    });
    showManager("categories", data, save);

    fireEvent.click(
      within(screen.getByRole("group", { name: "需求" })).getByRole("button", {
        name: "删除",
      }),
    );
    fireEvent.click(button("迁移并删除"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const next = persisted!;
    expect(
      next.organization.categories.find((category) => category.name === "需求")
        ?.deleted,
    ).toBe(true);
    expect(next.prompts.find((item) => item.id === source.id)).toMatchObject({
      category: "未分类",
      categoryId: next.organization.fallbackId,
      body: source.body,
    });
    expect(next.combos.find((item) => item.id === combo.id)?.ids).toEqual(
      combo.ids,
    );
    expect(next.shortcutIds).toEqual(data.shortcutIds);
    expect(next.history).toEqual(data.history);
  });

  it("新增流程和阶段使用独立 ID，并允许阶段保持未关联提示词", async () => {
    let current = structuredClone(defaults);
    const save = vi.fn(async (next: Library) => {
      current = next;
      return true;
    });
    function Manager() {
      const [data, setData] = useState(current);
      return (
        <TooltipProvider>
          <OrganizationDialog
            data={data}
            initial="flows"
            close={vi.fn()}
            save={async (next) => {
              const result = await save(next);
              if (result) setData(librarySchema.parse(next));
              return result;
            }}
            active={[]}
            drafts={[]}
            busy={false}
          />
        </TooltipProvider>
      );
    }
    render(<Manager />);

    fireEvent.click(button("新增流程"));
    fireEvent.change(screen.getByLabelText("流程名称"), {
      target: { value: "发布验收" },
    });
    fireEvent.click(button("保存"));
    await screen.findByRole("group", { name: "发布验收" });

    fireEvent.click(
      within(screen.getByRole("group", { name: "发布验收" })).getByRole(
        "button",
        { name: "管理阶段" },
      ),
    );
    fireEvent.click(button("新增阶段"));
    fireEvent.change(screen.getByLabelText("阶段名称"), {
      target: { value: "灰度验收" },
    });
    fireEvent.click(button("保存"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const flow = current.organization.flows.find(
      (item) => item.name === "发布验收",
    )!;
    const stage = current.organization.stages.find(
      (item) => item.name === "灰度验收",
    )!;
    expect(flow.id).toBeTruthy();
    expect(stage).toMatchObject({
      flowId: flow.id,
      promptId: null,
      enabled: true,
    });
    expect(stage.id).not.toBe(flow.id);
  });

  it("删除阶段保留提示词关联作为恢复快照", async () => {
    const data = structuredClone(defaults);
    const stage = data.organization.stages.find(
      (item) => item.id === "需求:develop",
    )!;
    let persisted: Library | undefined;
    const save = vi.fn(async (next: Library) => {
      persisted = librarySchema.parse(next);
      return true;
    });
    showManager("flows", data, save);

    fireEvent.click(
      within(screen.getByRole("group", { name: "需求" })).getByRole("button", {
        name: "管理阶段",
      }),
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: stage.name })).getByRole(
        "button",
        { name: "删除" },
      ),
    );
    fireEvent.click(button("确认删除"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const next = persisted!;
    expect(
      next.organization.stages.find((item) => item.id === stage.id),
    ).toMatchObject({
      deleted: true,
      promptId: stage.promptId,
      flowId: stage.flowId,
    });
    expect(next.prompts).toEqual(data.prompts);
  });
});

it("个人备份保留独立组织配置，旧备份缺少配置时按本机迁移规则恢复", () => {
  const data = structuredClone(defaults);
  data.organization.categories.push({
    id: "category:custom:release",
    name: "发布验收",
    enabled: true,
  });
  data.organization.flows.push({
    id: "flow:release",
    name: "发布验收",
    enabled: true,
  });
  data.organization.stages.push({
    id: "flow:release:review",
    flowId: "flow:release",
    name: "最终复核",
    promptId: null,
    enabled: true,
  });

  const parsed = parsePackage(encodePackage(buildBackup(data)));
  expect(parsed.type).toBe("backup");
  if (parsed.type !== "backup") throw Error("备份格式类型错误");
  expect(restoredLibrary(defaults, parsed).organization).toEqual(
    data.organization,
  );

  const legacy = { ...parsed } as typeof parsed & { organization?: unknown };
  delete legacy.organization;
  const restored = restoredLibrary(defaults, legacy);
  expect(restored.organization.fallbackId).toBe(
    defaults.organization.fallbackId,
  );
  expect(restored.organization.flows.length).toBeGreaterThan(0);
  expect(restored.organization.stages.length).toBeGreaterThan(0);
});
