// @vitest-environment jsdom
/**
 * 使用真实搜索弹窗和更新状态，只替换桌面调用及网络边界，防止测试打开浏览器或访问发布服务。
 * @author ahui
 */
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { invoke } from "@tauri-apps/api/core";
import { version } from "../package.json";
import { createAppendPlanner } from "../src/lib/online/import";
import {
  GlobalSearch,
  type SearchPosition,
} from "../src/components/GlobalSearch";
import { About } from "../src/components/settings/About";
import { since } from "../src/components/WhatsNewDialog";
import { defaults } from "../src/data/defaults";
import { useUpdates } from "../src/hooks/useUpdates";
import type { Prompt } from "../src/lib/prompts";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
const desktop = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  desktop.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** 只在组件中保存 Star 提示偏好，避免对真实设置及持久化逻辑产生影响。 */
function AboutPage() {
  const [show, setShow] = useState(true);
  return (
    <TooltipProvider>
      <About
        updates={useUpdates()}
        showStar={show}
        dismiss={() => setShow(false)}
      />
    </TooltipProvider>
  );
}

it("关于页采用统一结构，保留项目主页和问题反馈入口且不主动请求更新", () => {
  render(<AboutPage />);
  const testLabel =
    import.meta.env.VITE_TEST_PACKAGE === "true" ? "（测试包）" : "";
  expect(screen.getByText("版本 v" + version + testLabel)).toBeTruthy();
  expect(button("检查更新").className).toBe("btn");
  expect(screen.getAllByRole("button", { name: "近期更新" })).toHaveLength(1);
  expect(
    Array.from(
      document.querySelectorAll(".links button"),
      (n) => n.textContent,
    ),
  ).toEqual(["项目主页", "更新日志", "近期更新", "问题反馈"]);
  expect(screen.queryByText("版本变化")).toBeNull();
  expect(button("项目主页")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "关闭提示" })).toBeNull();
  expect(screen.queryByText(/点个 Star/)).toBeNull();
  expect(desktop).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  for (const name of ["项目主页", "更新日志", "问题反馈"])
    fireEvent.click(button(name));
  expect(desktop.mock.calls).toEqual([
    ["open_link", { target: "home" }],
    ["open_link", { target: "releases" }],
    ["open_link", { target: "issues" }],
  ]);
});

it("测试构建只显示先前正式发布的摘要且不推进已读版本", () => {
  const preview = since("1.0.0", version, true);
  expect(preview.mark).toBeNull();
  expect(preview.entries.map((entry) => entry.version)).toEqual([
    "1.2.1",
    "1.2.0",
    "1.1.0",
  ]);
  expect(since("1.2.1", version, true)).toEqual({ mark: null, entries: [] });

  const firstPreview = since("0.0.0", version, true);
  expect(firstPreview.mark).toBeNull();
  expect(firstPreview.entries.map((entry) => entry.version)).toEqual([
    "1.2.1",
    "1.2.0",
    "1.1.0",
    "1.0.0",
  ]);

  const release = since("1.0.0", version);
  expect(release.mark).toBe(version);
  expect(release.entries.map((entry) => entry.version)).toEqual([
    "1.2.2",
    "1.2.1",
    "1.2.0",
    "1.1.0",
  ]);
});

const release = {
  version: "1.2.3",
  published: "2026-01-02T10:00:00Z",
  newer: true,
  notes: "<b>更新内容</b>",
};

it("未发布、失败重试和空白说明只保留本地回看，不显示下载，检查期间禁用按钮", async () => {
  desktop
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce("暂时无法检查更新")
    .mockResolvedValueOnce({
      ...release,
      newer: false,
      version,
      notes: " \n ",
    });
  render(<AboutPage />);
  for (const message of [
    "暂未发布正式版本",
    "暂时无法检查更新",
    "当前已是最新版本",
  ]) {
    fireEvent.click(button("检查更新"));
    expect(button("正在检查")).toHaveProperty("disabled", true);
    await screen.findByText(message);
    expect(button("检查更新")).toHaveProperty("disabled", false);
    expect(screen.getAllByRole("button", { name: "近期更新" })).toHaveLength(1);
    expect(screen.queryByText(/^下载 v/)).toBeNull();
  }
  expect(desktop.mock.calls).toEqual(Array(3).fill(["check_update"]));
});

it("近期正式版摘要保持纯文本，更新日志入口直接打开完整发布页", async () => {
  const hash = "a".repeat(64);
  desktop.mockResolvedValueOnce({
    ...release,
    notes:
      "- [说明](https://github.com/ahuiyuchuan/agent-tips/blob/main/CHANGELOG.md)\n" +
      "- <script>demo</script>\n- " +
      hash,
  });
  render(<AboutPage />);
  fireEvent.click(button("检查更新"));
  await screen.findByText("检测到新版本：1.2.3");
  expect(screen.getAllByRole("button", { name: "近期更新" })).toHaveLength(1);
  expect(screen.getByText("- <script>demo</script>")).toBeTruthy();
  expect(screen.getByText("- 说明")).toBeTruthy();
  expect(screen.getByText("- " + hash)).toBeTruthy();
  expect(
    screen.getByText("- <script>demo</script>").querySelector("script"),
  ).toBeNull();
  fireEvent.click(button("更新日志"));
  expect(desktop).toHaveBeenLastCalledWith("open_link", {
    target: "releases",
  });
});

it("新版下载与更新日志仅在点击后打开，关于页不提供重复更新入口", async () => {
  desktop.mockResolvedValueOnce(release);
  render(<AboutPage />);
  fireEvent.click(button("检查更新"));
  await screen.findByText("检测到新版本：1.2.3");
  expect(button("重新检查")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "近期更新" })).toHaveLength(1);
  fireEvent.click(button("下载 v1.2.3"));
  expect(desktop.mock.calls).toEqual([
    ["check_update"],
    ["open_link", { target: "release", tag: "v1.2.3" }],
  ]);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(button("更新日志"));
  expect(desktop).toHaveBeenCalledTimes(3);
  expect(desktop).toHaveBeenLastCalledWith("open_link", {
    target: "releases",
  });
  desktop.mockResolvedValueOnce(null);
  fireEvent.click(button("重新检查"));
  expect(button("重新检查")).toHaveProperty("disabled", true);
  await screen.findByText("暂未发布正式版本");
  expect(button("检查更新")).toHaveProperty("disabled", false);
  expect(screen.getAllByRole("button", { name: "近期更新" })).toHaveLength(1);
});

// 让可直接复制的提示词、组合、带必填项的快捷追问出现在同一屏，检验跨行操作。
const prompt: Prompt = {
  id: "review",
  name: "复核",
  category: "需求",
  body: "请复核。{{说明?}}",
  star: true,
};
const followUp: Prompt = {
  ...prompt,
  id: "next",
  name: "继续检查",
  body: "补充检查{{范围}}",
  star: false,
};
const combo = {
  id: "both",
  name: "完整检查",
  star: true,
  ids: [prompt.id, followUp.id],
};
const data = {
  ...defaults,
  prompts: [prompt, followUp],
  combos: [combo],
  shortcutIds: [followUp.id],
};
const row = (name: string) => screen.getByRole("group", { name });

/** 回调刻意不卸载弹窗，以便捕获同一次事件意外触发的第二次调用。 */
function search(
  selectedIds: string[] = [],
  library = data,
  resume?: SearchPosition,
) {
  const local = new Map(library.prompts.map((p) => [p.id, p]));
  const actions = {
    close: vi.fn(),
    copy: vi.fn(),
    fill: vi.fn(),
    useCombo: vi.fn(),
    appendCombo: vi.fn(),
    appendPrompt: vi.fn(),
  };
  render(
    <TooltipProvider>
      <GlobalSearch
        data={library}
        resume={resume}
        selectedIds={selectedIds}
        appendPlan={createAppendPlanner(
          selectedIds.flatMap((id) => local.get(id) ?? []),
          local,
        )}
        appendScope="快捷组合"
        {...actions}
      />
    </TooltipProvider>,
  );
  return { ...actions, input: screen.getByRole("textbox") };
}

it.each(["{{说明?}}", "{{补充需求}}"])(
  "仅有 %s 时先填写，避免直接复制空白",
  (body) => {
    const item = { ...prompt, body };
    const { input, fill, copy } = search([], {
      ...data,
      prompts: [item],
      combos: [],
      shortcutIds: [],
    });
    expect(screen.getByRole("status").textContent).toContain(
      "Enter 填写后复制",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fill).toHaveBeenCalledWith(item);
    expect(copy).not.toHaveBeenCalled();
  },
);

it.each(["Enter", "标题", "操作按钮"])(
  "%s 根据结果类型执行复制、使用组合或填写",
  (method) => {
    const { input, close, copy, useCombo, fill } = search();
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("option")).toBeNull();
    const results = within(row("搜索结果"));
    const activate = (name: string, action: string, target: string) => {
      const current = row(name);
      if (method === "Enter") {
        expect(document.activeElement).toBe(input);
        expect(current.getAttribute("aria-current")).toBe("true");
        expect(results.getByRole("status").textContent).toBe(
          name + "，在搜索框按 Enter " + action,
        );
        fireEvent.keyDown(input, { key: "Enter" });
        fireEvent.keyDown(input, { key: "ArrowDown" });
      } else {
        // 鼠标可直接点击未选中行，不能复用键盘当前行的预览或必填规则。
        fireEvent.click(
          method === "标题"
            ? within(current).getByText(name)
            : within(current).getByRole("button", { name: target }),
        );
      }
    };
    activate(prompt.name, "直接复制结果", "复制「复核」");
    expect(copy).toHaveBeenCalledWith(prompt.name, "请复核。", prompt);
    activate(
      combo.name,
      "使用整套组合，按 Shift+Enter 追加，首项设为主提示词",
      "使用 · 完整检查",
    );
    expect(useCombo).toHaveBeenCalledWith(combo.ids);
    activate(followUp.name, "填写后复制", "复制「继续检查」");
    expect(fill).toHaveBeenCalledWith(followUp);
    expect(close).toHaveBeenCalledTimes(3);
    for (const action of [copy, useCombo, fill])
      expect(action).toHaveBeenCalledTimes(1);
  },
);

it("聚焦操作后选中所在行，移过其他行不抢焦点，填写按钮可手动填写选填项", async () => {
  const { input, fill, copy } = search();
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(row(followUp.name).getAttribute("aria-current")).toBe("true");
  for (const [name, tip] of [
    ["复制「复核」", "直接复制结果，不修改工作台"],
    ["填写「复核」", "填写后复制，不修改工作台"],
  ]) {
    const action = button(name);
    expect(action.hasAttribute("title")).toBe(false);
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => action.focus());
    fireEvent.keyUp(action, { key: "Tab" });
    fireEvent.mouseMove(row(combo.name));
    expect(document.activeElement).toBe(action);
    expect(row(prompt.name).getAttribute("aria-current")).toBe("true");
    expect((await screen.findByRole("tooltip")).textContent).toBe(tip);
  }
  fireEvent.click(button("填写「复核」"));
  expect(fill).toHaveBeenCalledWith(prompt);
  expect(copy).not.toHaveBeenCalled();
});

it("结果按钮上的 Esc 逐层关闭提示、清空并回焦、关闭搜索", async () => {
  const { input, close } = search();
  fireEvent.change(input, { target: { value: "继续" } });
  const action = button("填写「继续检查」");
  fireEvent.keyDown(input, { key: "Tab" });
  act(() => action.focus());
  fireEvent.keyUp(action, { key: "Tab" });
  await screen.findByRole("tooltip");
  fireEvent.keyDown(action, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  expect(input).toHaveProperty("value", "继续");
  expect(document.activeElement).toBe(action);
  fireEvent.keyDown(action, { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  expect(input).toHaveProperty("value", "");
  expect(document.activeElement).toBe(input);
  expect(row(prompt.name).getAttribute("aria-current")).toBe("true");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("中文选字、长按回车及空结果均不执行，清空后 Shift+Enter 可设为主提示词", () => {
  const { input, close, appendPrompt } = search();
  fireEvent.change(input, { target: { value: "复核" } });
  for (const event of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["ArrowDown", "Enter", "Escape"])
      fireEvent.keyDown(input, { key, ...event });
    expect(row(prompt.name).getAttribute("aria-current")).toBe("true");
    expect(input).toHaveProperty("value", "复核");
  }
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  fireEvent.change(input, { target: { value: "没有这条" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(button("清空搜索内容"));
  expect(screen.getByRole("dialog").textContent).toContain(
    "Shift+Enter 设为主提示词",
  );
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(appendPrompt).toHaveBeenCalledWith(prompt);
  expect(close).toHaveBeenCalledTimes(1);
});

it("已选项禁止再次追加，焦点在组合按钮时 Shift+Enter 只追加组合", () => {
  const { input, close, appendPrompt, appendCombo, useCombo } = search([
    prompt.id,
  ]);
  expect(button("已选 · 复核")).toHaveProperty("disabled", true);
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(close).not.toHaveBeenCalled();
  expect(appendPrompt).not.toHaveBeenCalled();
  const use = button("使用 · 完整检查");
  act(() => use.focus());
  fireEvent.keyDown(use, { key: "Enter", shiftKey: true, repeat: true });
  fireEvent.keyDown(use, { key: "Enter", shiftKey: true });
  expect(close).toHaveBeenCalledTimes(1);
  expect(appendCombo).toHaveBeenCalledWith(combo.ids);
  expect(useCombo).not.toHaveBeenCalled();
});

it("同一外链只派发一次，其他目的地、失败重试和关闭回焦互不干扰", async () => {
  render(<AboutPage />);
  let fail!: (reason: Error) => void;
  desktop.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  fireEvent.click(button("项目主页"));
  fireEvent.click(button("项目主页"));
  fireEvent.click(button("问题反馈"));
  expect(desktop).toHaveBeenCalledTimes(2);
  await act(async () => fail(new Error("无法访问")));
  fireEvent.click(button("项目主页"));
  expect(desktop).toHaveBeenCalledTimes(3);
  const trigger = button("近期更新");
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole("dialog", { name: "近期更新" })).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("方向键定位后首次正向 Tab 接续当前行，有词时保留中间的清词按钮", () => {
  const { input } = search();
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(false);
  expect(document.activeElement?.closest(".search-result")).toBe(
    row(followUp.name),
  );
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "检查" } });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  const active = document.querySelector(".search-result.active");
  expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
  const clear = button("清空搜索内容");
  act(() => clear.focus());
  expect(fireEvent.keyDown(clear, { key: "Tab", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(clear, { key: "Tab" })).toBe(false);
  expect(document.activeElement?.closest(".search-result")).toBe(active);
  expect(fireEvent.keyDown(document.activeElement!, { key: "Tab" })).toBe(true);
});

it("组合摘要按原顺序解释多词命中，汇总其余成员，重复关键词和名称不重复计数", () => {
  const members = ["收货校验", "发货校验", "回单校验"].map((name, i) => ({
    ...prompt,
    id: String(i),
    name,
    body: "处理流程",
  }));
  const ids = members.map((p) => p.id);
  const { input, useCombo } = search([], {
    ...data,
    prompts: members,
    shortcutIds: [],
    combos: [{ ...combo, name: "仓库复核", ids }],
  });
  expect(screen.getByRole("dialog").textContent).toContain("复制历史");
  for (const query of ["发货 收货", "收货 发货 收货", "仓库 收货 发货"]) {
    fireEvent.change(input, { target: { value: query } });
    expect(row("仓库复核").textContent).toContain("收货校验、发货校验");
  }
  fireEvent.change(input, { target: { value: "回单 发货 收货" } });
  expect(row("仓库复核").textContent).toContain("另 1 个命中片段");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(useCombo).toHaveBeenCalledWith(ids);
});

it("检索词和结果在组合修饰键、选字、连续 Esc 下不变化，只有明确导航和追加才执行", () => {
  const { input, appendPrompt, close, copy } = search();
  fireEvent.change(input, { target: { value: "复核" } });
  const copyRow = button("复制「复核」");
  for (const keys of [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { ctrlKey: true, shiftKey: true },
    { altKey: true, shiftKey: true },
  ]) {
    fireEvent.keyDown(input, { key: "Enter", ...keys });
    fireEvent.keyDown(copyRow, { key: "Enter", ...keys });
    fireEvent.keyDown(input, { key: "Escape", ...keys });
    expect(input).toHaveProperty("value", "复核");
  }
  fireEvent.keyDown(input, { key: "Escape", repeat: true });
  expect(input).toHaveProperty("value", "复核");
  for (const keys of [
    { shiftKey: true },
    { altKey: true },
    { metaKey: true },
    { ctrlKey: true },
  ]) {
    fireEvent.keyDown(input, { key: "ArrowDown", ...keys });
    expect(row(prompt.name).getAttribute("aria-current")).toBe("true");
  }
  expect(close).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  expect(appendPrompt).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(row(combo.name).getAttribute("aria-current")).toBe("true");
  fireEvent.keyDown(copyRow, { key: "Enter", shiftKey: true });
  expect(appendPrompt).toHaveBeenCalledExactlyOnceWith(prompt);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  "历史记录开关为 %s 时空搜索依据已保留记录选取模板，回车只执行当前项",
  (remember) => {
    const latest = {
      ...prompt,
      id: "older",
      name: "非收藏",
      body: "只用模板正文",
      star: false,
    };
    const recent = {
      id: "entry",
      name: latest.name,
      text: "上次填写后复制的完整内容",
      time: 42,
      sourceId: latest.id,
    };
    const library = {
      ...data,
      remember,
      prompts: [prompt, latest, followUp],
      history: [recent],
    };
    const { input, copy } = search([], library);
    const read = () => within(row("搜索结果")).getByRole("status").textContent;
    expect(
      screen.getByText(/收藏、复制历史中的模板与组合、快捷追问/),
    ).toBeTruthy();
    expect(read()).toBe("复核，在搜索框按 Enter 直接复制结果");
    expect(screen.queryByText(recent.text)).toBeNull();
    expect(copy).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(read()).toBe("非收藏，在搜索框按 Enter 直接复制结果");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(copy).toHaveBeenCalledExactlyOnceWith(
      latest.name,
      latest.body,
      latest,
    );
    cleanup();
    const cleared = search([], { ...library, history: [] });
    expect(screen.queryByRole("group", { name: latest.name })).toBeNull();
    fireEvent.change(cleared.input, { target: { value: latest.name } });
    expect(read()).toContain(latest.name);
    expect(cleared.copy).not.toHaveBeenCalled();
  },
);

/** 恢复检索时原 ID 已消失，标题相同的其他记录不能被回车误用。 */
it("原搜索目标消失时保留检索词，重新选择前不使用同名结果", () => {
  const replacement = { ...prompt, id: "next-review" };
  const { input, copy, appendPrompt, close } = search(
    [],
    {
      ...data,
      prompts: [replacement],
      shortcutIds: [],
      combos: [],
    },
    { query: prompt.name, key: "p:" + prompt.id, top: 40 },
  );
  expect(document.activeElement).toBe(input);
  expect(input).toHaveProperty("value", prompt.name);
  expect(screen.getByRole("status").textContent).toContain("重新选择");
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(copy).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(appendPrompt).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(copy).toHaveBeenCalledExactlyOnceWith(
    prompt.name,
    "请复核。",
    replacement,
  );
});

it("长词超过高亮上限时仍按完整原文搜索，结果和复制不受摘录长度限制", () => {
  const query = "核".repeat(256) + "验";
  const item = { ...prompt, body: "长文末尾" + query };
  const { input, copy } = search([], {
    ...data,
    prompts: [
      item,
      {
        ...prompt,
        id: "near",
        name: "仅差末字",
        body: "核".repeat(256) + "对",
      },
    ],
    shortcutIds: [],
    combos: [],
  });
  fireEvent.change(input, { target: { value: query } });
  expect(row(prompt.name).querySelector("mark")).toBeNull();
  expect(screen.queryByText("仅差末字")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(copy).toHaveBeenCalledExactlyOnceWith(item.name, item.body, item);
});
