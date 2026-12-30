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
    expect(
      within(row).getByRole("button", { name: "重命名 · 需求" }),
    ).toBeTruthy();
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
        name: "重命名 · 需求",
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
        name: "删除 · 需求",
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
        { name: "管理阶段 · 发布验收" },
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
        name: "管理阶段 · 需求",
      }),
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: stage.name })).getByRole(
        "button",
        { name: "删除 · " + stage.name },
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

/** 以内存原件为准验证恢复表单，不依赖控件的展示顺序。 */
it.each(["原名", "改名", "缺失", "原无关联"])(
  "恢复阶段按实际 ID 找关联，未编辑可直接取消（%s）",
  async (kind) => {
    const data = structuredClone(defaults);
    const stage = data.organization.stages.find(
      (s) => s.id === "通用:general",
    )!;
    stage.deleted = true;
    const source = data.prompts.find((p) => p.id === stage.promptId)!;
    data.prompts.push({ ...source, id: "same-name-copy" });
    if (kind === "改名") source.name = "改名后的主模板";
    if (kind === "缺失")
      data.prompts = data.prompts.filter((p) => p.id !== source.id);
    if (kind === "原无关联") {
      stage.promptId = null;
      delete stage.role;
    }
    const save = vi.fn(async (next: Library) => !!librarySchema.parse(next));
    showManager("flows", data, save);
    const row = (name: string) => within(screen.getByRole("group", { name }));
    fireEvent.click(
      row("通用").getByRole("button", { name: "管理阶段 · 通用" }),
    );
    const restore = () =>
      fireEvent.click(
        row(stage.name).getByRole("button", { name: "恢复 · " + stage.name }),
      );
    restore();
    const linked = kind === "原名" || kind === "改名";
    expect(
      screen.getByRole("combobox", { name: "关联提示词" }).textContent,
    ).toContain(linked ? source.name : "未关联提示词");
    expect(screen.getByRole("dialog").textContent).toContain("恢复阶段");
    if (kind === "缺失")
      expect(screen.getByRole("dialog").textContent).toContain(
        "原提示词已不可用",
      );
    fireEvent.click(button("取消"));
    expect(screen.queryByRole("dialog", { name: "放弃本次编辑？" })).toBeNull();
    expect(save).not.toHaveBeenCalled();
    restore();
    fireEvent.click(button("确认恢复"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const updated = save.mock.calls[0][0].organization.stages.find(
      (s) => s.id === stage.id,
    )!;
    expect(updated.promptId).toBe(linked ? source.id : null);
    expect(updated.flowId).toBe("通用");
    expect(updated.deleted).toBeFalsy();
  },
);

it("阶段迁移保留阶段 ID 和模板，影响标题、主按钮与删除互斥", async () => {
  const data = structuredClone(defaults);
  const initial = data.organization.stages.find(
    (s) => s.id === "通用:general",
  )!;
  const save = vi.fn(async (next: Library) => !!librarySchema.parse(next));
  showManager("flows", data, save);
  const row = (name: string) => within(screen.getByRole("group", { name }));
  fireEvent.click(row("通用").getByRole("button", { name: "管理阶段 · 通用" }));
  fireEvent.click(
    row(initial.name).getByRole("button", { name: "删除 · " + initial.name }),
  );
  expect(document.activeElement).toBe(button("取消"));
  expect(button("确认删除").classList.contains("danger")).toBe(true);
  const target = screen.getByRole("combobox", { name: "迁移目标" });
  const scroll = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    target.focus();
    fireEvent.keyDown(target, { key: "Enter" });
    const to = await screen.findByRole("option", { name: "需求" });
    to.focus();
    fireEvent.keyDown(to, { key: "Enter" });
    const action = await screen.findByRole("button", { name: "迁移阶段" });
    expect(action.classList.contains("danger")).toBe(false);
    expect(screen.getByRole("dialog").textContent).toContain(
      "迁移阶段「需求开发」到「需求」",
    );
    expect(screen.getByRole("dialog").textContent).not.toContain(
      "直接删除将有",
    );
    fireEvent.click(action);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(
      save.mock.calls[0][0].organization.stages.find(
        (s) => s.id === initial.id,
      ),
    ).toEqual({ ...initial, flowId: "需求" });
  } finally {
    if (scroll)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("新增阶段定位名称首错，重名、保存失败和重试各自保留输入", async () => {
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  showManager("flows", structuredClone(defaults), save);
  fireEvent.click(
    within(screen.getByRole("group", { name: "通用" })).getByRole("button", {
      name: "管理阶段 · 通用",
    }),
  );
  fireEvent.click(button("新增阶段"));
  const field = screen.getByLabelText("阶段名称");
  const submit = () => {
    button("保存").focus();
    fireEvent.click(button("保存"));
  };
  submit();
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(field.getAttribute("aria-describedby")).toBe(
    screen.getByRole("alert").id,
  );
  fireEvent.change(field, { target: { value: " 小改动 " } });
  submit();
  expect(screen.getByRole("alert").textContent).toContain("重复");
  expect(document.activeElement).toBe(field);
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "收货流程" } });
  submit();
  await screen.findByText(/保存失败/);
  expect(field.getAttribute("aria-invalid")).not.toBe("true");
  expect(field).toHaveProperty("value", "收货流程");
  submit();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
});

/** 从编辑字段退出时，首个 Esc 请求确认，取消后要能继续改名。 */
it("放弃阶段编辑的确认先聚焦继续编辑，取消不写入", async () => {
  const save = vi.fn().mockResolvedValue(true);
  showManager("flows", structuredClone(defaults), save);
  fireEvent.click(button("管理阶段 · 通用"));
  fireEvent.click(button("新增阶段"));
  const field = screen.getByLabelText("阶段名称");
  fireEvent.change(field, { target: { value: "验收新阶段" } });
  field.focus();
  fireEvent.keyDown(field, { key: "Escape" });
  const cancel = button("继续编辑");
  expect(document.activeElement).toBe(cancel);
  fireEvent.keyDown(cancel, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(field).toHaveProperty("value", "验收新阶段");
  expect(save).not.toHaveBeenCalled();
});

/** 三组 ID 只在各自范围唯一，兼容备份可能恰好给流程或阶段分配了与未分类相同的 ID。 */
it("流程和阶段与被动分类同 ID 时仍可独立编辑，不能套用未分类的限制", () => {
  const data = structuredClone(defaults);
  const id = data.organization.fallbackId;
  data.organization.flows.push({ id, name: "兼容流程", enabled: true });
  data.organization.stages.push({
    id,
    flowId: id,
    name: "兼容阶段",
    enabled: true,
    promptId: null,
  });
  showManager("flows", librarySchema.parse(data));
  fireEvent.click(button("管理阶段 · 兼容流程"));
  fireEvent.click(button("编辑关联 · 兼容阶段"));
  expect(screen.getByLabelText("阶段名称")).toHaveProperty("value", "兼容阶段");
  expect(
    screen.getByRole("combobox", { name: "所属流程" }).textContent,
  ).toContain("兼容流程");
});

it("恢复停用流程里的阶段可以显式解除模板，重试时不丢选择也不启用父流程", async () => {
  const data = structuredClone(defaults);
  const stage = data.organization.stages.find((s) => s.id === "通用:general")!;
  stage.deleted = true;
  const parent = data.organization.flows.find((f) => f.id === stage.flowId)!;
  parent.enabled = false;
  const save = vi
    .fn<(next: Library) => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  showManager("flows", data, save);
  fireEvent.click(button("管理阶段 · 通用"));
  fireEvent.click(button("恢复 · " + stage.name));
  const trigger = screen.getByRole("combobox", { name: "关联提示词" });
  expect(screen.getByText(/所属流程仍停用/)).toBeTruthy();
  const scroll = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const empty = await screen.findByRole("option", { name: "未关联提示词" });
    empty.focus();
    fireEvent.keyDown(empty, { key: "Enter" });
    fireEvent.click(button("确认恢复"));
    await screen.findByText(/保存失败/);
    expect(trigger.textContent).toContain("未关联提示词");
    expect(stage.deleted).toBe(true);
    expect(stage.promptId).toBeTruthy();
    fireEvent.click(button("确认恢复"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const next = save.mock.calls[1][0].organization;
    expect(next.flows.find((f) => f.id === parent.id)?.enabled).toBe(false);
    const restored = next.stages.find((s) => s.id === stage.id)!;
    expect(restored.promptId).toBeNull();
    expect(restored.role).toBeUndefined();
    expect(restored.deleted).toBeFalsy();
  } finally {
    if (scroll)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});
