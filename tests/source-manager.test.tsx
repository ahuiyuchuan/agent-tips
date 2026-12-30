// @vitest-environment jsdom
/**
 * 来源编辑完整交互回归。只替换 IPC 和剪贴板，不使用用户的设置、系统令牌、网络或提示词历史。
 * @author ahui
 */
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SourceManagerPanel } from "../src/components/prompts/SourceManagerPanel";
import {
  useOnlinePrompts,
  type Source,
  type Settings,
} from "../src/hooks/useOnlinePrompts";
import { toast } from "sonner";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
const builtIn: Source = {
  id: "official",
  name: "官方精选",
  auth: "none",
  url: "https://official.example/catalog.json",
  hasToken: false,
};
const privateSource: Source = {
  id: "team",
  name: "开发团队",
  auth: "gitlab",
  url: "https://team.example/prompts/catalog.json",
  hasToken: true,
};
const internal = "http://localhost:8123/prompts/catalog.json";
const publicSource: Source = {
  id: "internal",
  name: "内部规范",
  auth: "none",
  url: internal,
  httpConfirmedUrl: internal,
  hasToken: false,
};
const defaults: Settings = {
  enabled: true,
  autoRefresh: true,
  current: privateSource.id,
  sources: [builtIn, privateSource, publicSource],
};
const summary = {
  prompts: 3,
  combinations: 1,
  skipped: 0,
  updatedAt: "2026-01-01",
};
const removeSource = vi.fn(),
  test = vi.fn(),
  save = vi.fn(),
  cancel = vi.fn(),
  view = vi.fn(),
  close = vi.fn(),
  configure = vi.fn(),
  update = vi.fn(),
  write = vi.fn();
const element = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const patch = (label: string, value: string) =>
  fireEvent.change(element(label), { target: { value } });
const fill = (value: string) => patch("目录文件地址", value);
const next = {
  ...defaults,
  current: "saved",
  sources: [
    ...defaults.sources,
    {
      ...builtIn,
      id: "saved",
      name: "新来源",
      url: "https://demo.example/d",
    },
  ],
};
const previousClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);
/** 返回可替换配置快照的抽屉，用以模拟真实保存、删除和外部恢复后的重新渲染。 */
function panel(id?: string, initial = defaults) {
  const tree = (settings: Settings) => (
    <TooltipProvider>
      <SourceManagerPanel
        editId={id}
        close={close}
        onView={view}
        onCheckUpdate={update}
        online={{
          settings,
          views: new Map(),
          source: settings.sources.find((s) => s.id === settings.current),
          catalog: undefined,
          checkedAt: undefined,
          preview: false,
          busy: false,
          loading: false,
          refreshing: false,
          refresh: vi.fn(),
          error: undefined,
          errorKind: undefined,
          open: vi.fn(),
          saveSource: save,
          testSource: test,
          cancelTest: cancel,
          configure,
          deleteSource: removeSource,
        }}
      />
    </TooltipProvider>
  );
  const result = render(tree(initial));
  return (value: Settings) => result.rerender(tree(value));
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: write },
    configurable: true,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("fetch", vi.fn());
  test.mockResolvedValue(summary);
  save.mockResolvedValue(next);
  invoke.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (previousClipboard)
    Object.defineProperty(navigator, "clipboard", previousClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

it("添加来源从地址开始，提交按视觉顺序定位首错，输入和问号帮助不会联网或提交", () => {
  panel();
  click("添加来源");
  const address = element("目录文件地址");
  const name = element("来源名称");
  expect(document.activeElement).toBe(address);
  expect(
    address.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  click("保存并选择");
  expect(document.activeElement).toBe(address);
  expect(name.getAttribute("aria-invalid")).toBe("true");
  patch("来源名称", "保持原名");
  patch("来源名称", "");
  fill("https://team.example/new.json");
  expect(name.value).toBe("");
  click("保存并选择");
  expect(document.activeElement).toBe(name);
  click("如何选择认证方式");
  expect(screen.getByRole("tooltip").textContent).toContain("无需认证");
  expect(invoke).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("抽屉内问号固定后 Esc 仅关闭说明，在已修改的来源表单内保留焦点和值", async () => {
  panel(privateSource.id);
  const field = element("来源名称");
  patch("来源名称", "未保存的编辑");
  field.focus();
  const help = button("如何选择认证方式");
  expect(fireEvent.mouseDown(help)).toBe(false);
  fireEvent.click(help);
  expect(screen.getByRole("tooltip").textContent).toContain("私有目录");
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(element("来源名称").value).toBe("未保存的编辑");
  expect(document.activeElement).toBe(field);
  expect(close).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("试连后等价转义复用已确认的精确目标，修改路径时重新确认且不泄露令牌", async () => {
  panel();
  click("添加来源");
  const raw = "http://LOCALHOST:8821/%70rompts/catalog.json";
  fill(raw);
  click("测试连接");
  click("继续连接");
  await screen.findByText(/连接成功/);
  fill("http://localhost:8821/prompts/catalog.json");
  expect(screen.getByText(/连接成功/)).toBeTruthy();
  click("保存并选择");
  expect(save.mock.calls[0][0].url).toBe(new URL(raw).href);
  expect(save.mock.calls[0][0].httpConfirmedUrl).toBe(new URL(raw).href);
  expect(save.mock.calls[0][1]).toBeUndefined();
  await screen.findByText("管理来源");
});

it("原凭据沿用时无需重新输入，旧版两条等价转义来源各自可正常改名", async () => {
  const old = {
    ...privateSource,
    id: "old",
    name: "历史来源",
    url: "https://team.example/%70rompts/catalog.json",
  };
  panel(old.id, { ...defaults, sources: [...defaults.sources, old] });
  patch("来源名称", "历史来源改名");
  click("保存并选择");
  expect(save.mock.calls[0][0]).toMatchObject({ id: old.id, url: old.url });
  expect(save.mock.calls[0][1]).toBeUndefined();
  expect(test).not.toHaveBeenCalled();
  await screen.findByText("管理来源");
});

it("无效令牌、跨站 HTTP 主页和无效反馈同时提示，依输入顺序定位", () => {
  panel(privateSource.id);
  patch("只读访问令牌", "bad input");
  patch("仓库主页", "http://different.local/");
  patch("问题反馈地址", "https://team.example/issues?token=sample");
  click("保存并选择");
  expect(document.activeElement).toBe(element("只读访问令牌"));
  expect(element("问题反馈地址").getAttribute("aria-invalid")).toBe("true");
  patch("只读访问令牌", "sample");
  click("保存并选择");
  expect(document.activeElement).toBe(element("仓库主页"));
  expect(save).not.toHaveBeenCalled();
});

it("放弃试连后原请求无法提示成功或写入，上层抽屉可继续操作", async () => {
  panel();
  click("添加来源");
  fill("https://team.example/another");
  let finish!: (result: typeof summary) => void;
  test.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  click("测试连接");
  click("取消");
  click("放弃修改");
  expect(cancel).toHaveBeenCalledTimes(1);
  click("添加来源");
  await act(async () => finish(summary));
  expect(screen.queryByText(/连接成功/)).toBeNull();
  expect(element("目录文件地址").value).toBe("");
  expect(save).not.toHaveBeenCalled();
});

it("保存遇到过期票据重新验证，本地写入失败保留内容供重试", async () => {
  panel(privateSource.id);
  patch("来源名称", "新成员");
  click("测试连接");
  await screen.findByText(/连接成功/);
  save
    .mockRejectedValueOnce("STALE:配置已改变")
    .mockRejectedValueOnce("LOCAL:无法保存来源设置");
  click("保存并选择");
  await screen.findByText(/验证已过期/);
  expect(button("保存并选择").hasAttribute("disabled")).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
  click("测试连接");
  await screen.findByText(/连接成功/);
  click("保存并选择");
  await screen.findByText("无法保存来源设置");
  expect(element("来源名称").value).toBe("新成员");
  click("保存并选择");
  await screen.findByText("管理来源");
  expect(save).toHaveBeenCalledTimes(3);
});

it("当前来源被切换后旧的立即查看不可用，迟到操作不能切回", async () => {
  const replace = panel();
  click("添加来源");
  fill("https://demo.example/d");
  click("保存并选择");
  await screen.findByText("管理来源");
  replace(next);
  const old = button("立即查看");
  replace({ ...next, current: "official" });
  expect(screen.queryByText("立即查看")).toBeNull();
  fireEvent.click(old);
  expect(view).not.toHaveBeenCalled();
});

it("文件页只提供本机推荐，主动点击才替换，手动清空后不强填名称", () => {
  panel();
  click("添加来源");
  const input =
    "https://github.com/demo/team-prompts/blob/main/prompts/catalog.json";
  fill(input);
  expect(element("来源名称").value).toBe("team-prompts");
  expect(element("目录文件地址").value).toBe(input);
  click("使用推荐地址");
  expect(element("目录文件地址").value).toBe(
    "https://api.github.com/repos/demo/team-prompts/contents/prompts/catalog.json?ref=main",
  );
  patch("来源名称", "项目说明");
  fill("https://other.invalid/file");
  expect(element("来源名称").value).toBe("项目说明");
  patch("来源名称", "");
  fill(input);
  click("使用推荐地址");
  expect(element("来源名称").value).toBe("");
  expect(invoke).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(test).not.toHaveBeenCalled();
});

it("风险默认为取消，Esc 只关闭确认框并归还焦点，确认一次后同地址保存不重复询问", async () => {
  panel();
  click("添加来源");
  const raw = "http://LOCALHOST:8821/prompts/catalog.json";
  fill(raw);
  expect(element("认证方式").hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/HTTP 连接未加密/)).toBeTruthy();
  const submit = button("测试连接");
  fireEvent.click(submit);
  const gate = screen.getByRole("dialog", { name: "使用 HTTP 连接？" });
  expect(within(gate).getByText("localhost:8821")).toBeTruthy();
  expect(document.activeElement).toBe(within(gate).getByText("取消"));
  fireEvent.keyDown(gate, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(submit));
  expect(test).not.toHaveBeenCalled();
  fireEvent.click(submit);
  const proceed = button("继续连接");
  expect(fireEvent.keyDown(proceed, { key: "Enter", repeat: true })).toBe(
    false,
  );
  fireEvent.click(proceed);
  fireEvent.click(proceed);
  await screen.findByText(/连接成功/);
  expect(test).toHaveBeenCalledTimes(1);
  expect(test.mock.calls[0][0].httpConfirmedUrl).toBe(new URL(raw).href);
  expect(test.mock.calls[0][1]).toBeUndefined();
  patch("来源名称", "测试组");
  patch("仓库主页", "http://localhost:8821/docs");
  patch("问题反馈地址", "https://support.example/");
  expect(screen.getByText("目录更新于 2026-01-01")).toBeTruthy();
  click("保存并选择");
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toMatchObject({
    name: "测试组",
    httpConfirmedUrl: new URL(raw).href,
  });
  await screen.findByText("管理来源");
});

it("持久化确认仅对同一来源同一地址有效，地址切换后旧测试成功不能复用", async () => {
  panel(publicSource.id);
  patch("来源名称", "改名");
  click("测试连接");
  await screen.findByText(/连接成功/);
  fill(internal + "?ref=test");
  expect(screen.queryByText(/连接成功/)).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
  click("保存并选择");
  click("继续保存");
  expect(save.mock.calls[0][0]).toMatchObject({
    httpConfirmedUrl: internal + "?ref=test",
  });
  await screen.findByText("管理来源");
});

it("缺失确认的旧 HTTP 来源可原地确认，禁用在线库时只存本地", async () => {
  const saved = { ...publicSource, httpConfirmedUrl: undefined };
  panel(saved.id, { ...defaults, enabled: false, sources: [builtIn, saved] });
  expect(button("测试连接").hasAttribute("disabled")).toBe(true);
  click("保存并选择");
  click("继续保存");
  expect(test).not.toHaveBeenCalled();
  expect(save.mock.calls[0][0]).toMatchObject({ httpConfirmedUrl: internal });
  await screen.findByText("管理来源");
  expect(screen.queryByText("立即查看")).toBeNull();
});

it("私有来源改为 HTTP 清除临时输入，切回 HTTPS 不恢复，放弃保留原来源", async () => {
  panel(privateSource.id);
  patch("只读访问令牌", "temporary-field");
  fill("http://gitserver:3000/welcome.json");
  expect(screen.queryByLabelText("只读访问令牌")).toBeNull();
  expect(element("认证方式").hasAttribute("disabled")).toBe(true);
  fill(privateSource.url);
  expect(element("认证方式").textContent).toBe("无需认证");
  expect(screen.queryByDisplayValue("temporary-field")).toBeNull();
  click("取消");
  click("放弃修改");
  await screen.findByRole("button", { name: "已选择开发团队" });
  expect(save).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
});

it("字段错误逐项定位，修正一项保留其他项，重复地址可保护草稿后仅定位", async () => {
  panel();
  click("添加来源");
  patch("来源名称", "开发团队");
  fill("https://TEAM.EXAMPLE:443/%70rompts/catalog.json");
  patch("仓库主页", "http://other.local");
  patch("问题反馈地址", "https://team.example/#private");
  click("保存并选择");
  expect(document.activeElement).toBe(element("目录文件地址"));
  expect(element("来源名称").getAttribute("aria-invalid")).toBe("true");
  expect(element("目录文件地址").getAttribute("aria-describedby")).toBe(
    "source-url-note",
  );
  patch("来源名称", "完全不同");
  expect(element("来源名称").getAttribute("aria-invalid")).toBe("false");
  expect(element("问题反馈地址").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/该目录已添加为「开发团队」/)).toBeTruthy();
  click("查看已有来源");
  click("继续编辑");
  expect(element("来源名称").value).toBe("完全不同");
  click("查看已有来源");
  click("放弃修改");
  await waitFor(() =>
    expect(document.activeElement).toBe(button("已选择开发团队")),
  );
  expect(save).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
});

it.each(["FORMAT", "AUTH", "NOT_FOUND", "HTTP", "VERSION", "REDIRECT", "CERT"])(
  "明确失败 %s 不能通过改名、主页、反馈绕过，重测成功解除",
  async (kind) => {
    panel(privateSource.id);
    patch("只读访问令牌", "fixture");
    test.mockRejectedValueOnce(kind + ":目录验证未通过");
    click("测试连接");
    await screen.findByText("目录验证未通过");
    if (kind === "VERSION") {
      click("检查更新");
      expect(update).toHaveBeenCalledTimes(1);
    }
    patch("来源名称", "变更");
    patch("仓库主页", "https://team.example/");
    patch("问题反馈地址", "https://team.example/issues");
    expect(button("保存并选择").hasAttribute("disabled")).toBe(true);
    fireEvent.submit(element("来源名称").closest("form")!);
    expect(save).not.toHaveBeenCalled();
    click("测试连接");
    await screen.findByText(/连接成功/);
    expect(button("保存并选择").hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText("目录验证未通过")).toBeNull();
  },
);

it("临时 DNS 失败可明确确认离线保存，继续编辑不改原配置", async () => {
  panel(privateSource.id);
  patch("只读访问令牌", "fixture");
  test.mockRejectedValueOnce("DNS:无法解析该域名");
  click("测试连接");
  await screen.findByText("无法解析该域名");
  click("保存并选择");
  expect(document.activeElement).toBe(button("继续编辑"));
  const gate = screen.getByRole("dialog", { name: "当前无法验证新来源" });
  expect(within(gate).getByText(/将替换旧凭据并清理/)).toBeTruthy();
  click("继续编辑");
  expect(save).not.toHaveBeenCalled();
  click("保存并选择");
  click("仍然保存");
  expect(save.mock.calls[0][2]).toBe(true);
  await screen.findByText("管理来源");
});

it("未测试的内网域名仅在保存失败后单独确认离线，已确认的 HTTP 风险不再重复", async () => {
  panel();
  click("添加来源");
  fill("http://gitserver:3000/prompts/catalog.json");
  save.mockRejectedValueOnce("DNS:无法解析该域名");
  click("保存并选择");
  click("继续保存");
  await screen.findByText("仍然保存");
  click("仍然保存");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][2]).toBe(true);
  expect(test).not.toHaveBeenCalled();
  await screen.findByText("管理来源");
});

it("测试时更换令牌撤销请求，旧失败响应不能覆盖新结果", async () => {
  let rejectOld!: (error: string) => void;
  panel(privateSource.id);
  test.mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectOld = reject;
    }),
  );
  click("测试连接");
  patch("只读访问令牌", "new-sample");
  expect(cancel).toHaveBeenCalledTimes(1);
  click("测试连接");
  await screen.findByText(/连接成功/);
  await act(async () => rejectOld("AUTH:旧验证失败"));
  expect(screen.queryByText("旧验证失败")).toBeNull();
  expect(screen.getByText(/连接成功/)).toBeTruthy();
  fill("https://team.example/another");
  expect(screen.queryByText(/连接成功/)).toBeNull();
  expect(element("只读访问令牌").value).toBe("");
});

it("测试期间确认关闭或恢复设置后旧结果无效，不能重新写入", async () => {
  let finish!: (value: typeof summary) => void;
  const replace = panel(privateSource.id);
  test.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  click("测试连接");
  replace({ ...defaults, sources: [builtIn], current: builtIn.id });
  expect(cancel).toHaveBeenCalledTimes(1);
  await act(async () => finish(summary));
  expect(screen.queryByText(/连接成功/)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("打开帮助与失败重试只传固定目标，保持编辑内容，绝不提交", async () => {
  panel(privateSource.id);
  patch("只读访问令牌", "temporary-field");
  invoke.mockRejectedValueOnce(Error("browser disabled"));
  click("如何申请？");
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/浏览器/);
  expect(vi.mocked(toast.error).mock.calls[0][0]).not.toMatch(
    /缓存目录|离线帮助/,
  );
  click("如何申请？");
  click("如何申请？");
  expect(invoke.mock.calls).toEqual([
    ["open_help", { target: "gitlab" }],
    ["open_help", { target: "gitlab" }],
  ]);
  expect(element("只读访问令牌").value).toBe("temporary-field");
  expect(save).not.toHaveBeenCalled();
  expect(test).not.toHaveBeenCalled();
});

it("接入说明仅在确认后写一次，剪贴板失败保留可选文本，重试成功不写历史", async () => {
  panel();
  const menu = button("开发团队的更多操作");
  menu.focus();
  fireEvent.keyDown(menu, { key: "Enter" });
  const action = await screen.findByRole("menuitem", { name: "复制接入说明" });
  action.focus();
  fireEvent.keyDown(action, { key: "Enter" });
  const preview = await screen.findByText(/Agent Tips 在线提示词库接入说明/);
  expect(preview.tabIndex).toBe(0);
  expect(preview.textContent).toContain(privateSource.url);
  expect(preview.textContent).not.toMatch(
    /Authorization|PRIVATE-TOKEN|hasToken/i,
  );
  expect(write).not.toHaveBeenCalled();
  write.mockRejectedValueOnce(Error("denied"));
  click("复制说明");
  await screen.findByText(/复制失败/);
  expect(screen.getByText(/Agent Tips 在线提示词库接入说明/)).toBe(preview);
  expect(toast.success).not.toHaveBeenCalled();
  click("复制说明");
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      "接入说明已复制，请仅与可信成员共享。",
    ),
  );
  expect(write).toHaveBeenLastCalledWith(preview.textContent);
  // 桌面端每次先尝试原生写入。没有成功回执才使用 Web API，绝不调用历史或来源写接口。
  expect(invoke.mock.calls).toEqual([
    ["write_clipboard_text", { text: preview.textContent }],
    ["write_clipboard_text", { text: preview.textContent }],
  ]);
  expect(save).not.toHaveBeenCalled();
});

it("来源被外部删除时旧分享窗口与旧通知失效，抽屉仍可关闭", async () => {
  const replace = panel();
  const menu = button("开发团队的更多操作");
  menu.focus();
  fireEvent.keyDown(menu, { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "复制接入说明" }),
  );
  await screen.findByText("复制说明");
  replace({ ...defaults, current: "official", sources: [builtIn] });
  expect(screen.queryByText("复制说明")).toBeNull();
  click("完成");
  expect(close).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
});

it.each([true, false])(
  "复制期间来源失效，原生结果 %s 不触发降级写入或旧反馈",
  async (written) => {
    const replace = panel();
    const menu = button("开发团队的更多操作");
    menu.focus();
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "复制接入说明" }),
    );
    let finish!: (written: boolean) => void;
    invoke.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );
    click("复制说明");
    replace({ ...defaults, current: "official", sources: [builtIn] });
    await act(async () => finish(written));
    expect(write).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByText(/复制失败/)).toBeNull();
    expect(screen.queryByText("复制说明")).toBeNull();
  },
);

it("试连确认后原按钮重新可用时恢复焦点，不改变键盘游标位置", async () => {
  panel();
  click("添加来源");
  fill("http://gitserver:3123/catalog.json");
  let finish!: (result: typeof summary) => void;
  test.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  click("测试连接");
  click("继续连接");
  await waitFor(() => expect(screen.queryByText("继续连接")).toBeNull());
  await act(async () => finish(summary));
  await waitFor(() => expect(document.activeElement).toBe(button("测试连接")));
});

it("认证方式切换时移除旧试连结果及临时令牌，复原方式不回填密码框", async () => {
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
  });
  try {
    panel(privateSource.id);
    patch("只读访问令牌", "temporary-field");
    click("测试连接");
    await screen.findByText(/连接成功/);
    const change = async (name: string) => {
      const combo = screen.getByRole("combobox", { name: "认证方式" });
      combo.focus();
      fireEvent.keyDown(combo, { key: "Enter" });
      const entry = await screen.findByRole("option", { name });
      entry.focus();
      fireEvent.keyDown(entry, { key: "Enter" });
      await waitFor(() => expect(combo.textContent).toBe(name));
    };
    await change("GitHub / Bearer");
    expect(screen.queryByText(/连接成功/)).toBeNull();
    expect(element("只读访问令牌").value).toBe("");
    expect(element("只读访问令牌").getAttribute("aria-required")).toBe("true");
    await change("GitLab 私有令牌");
    expect(element("只读访问令牌").value).toBe("");
    expect(element("只读访问令牌").getAttribute("aria-required")).toBe("false");
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("真实查询缓存成功变更后才显示抽屉内立即查看，可键盘聚焦，点击不重新切换来源", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  invoke.mockImplementation(async (command: string) => {
    if (command === "online_settings") return defaults;
    if (command === "online_cache") return null;
    if (command === "online_save_source") return next;
    throw Error("未预期的请求");
  });
  function Manager() {
    const online = useOnlinePrompts(false);
    return <SourceManagerPanel online={online} close={close} onView={view} />;
  }
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Manager />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "添加来源" }));
  fill("https://demo.example/d");
  patch("来源名称", "新来源");
  expect(screen.queryByText("立即查看")).toBeNull();
  click("保存并选择");
  const action = await screen.findByRole("button", { name: "立即查看" });
  expect(action.closest(".source-panel")).toBeTruthy();
  expect(document.activeElement).toBe(button("已选择新来源"));
  action.focus();
  expect(document.activeElement).toBe(action);
  fireEvent.click(action);
  expect(view).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(
    invoke.mock.calls.filter(([name]) => name === "online_save_source"),
  ).toHaveLength(1);
  expect(invoke.mock.calls.some(([name]) => name === "online_configure")).toBe(
    false,
  );
  client.clear();
});

it("停止重试保留上一次明确失败和输入，旧响应不能覆盖随后成功的验证", async () => {
  panel(privateSource.id);
  patch("来源名称", "保留当前输入");
  test.mockRejectedValueOnce("FORMAT:内容无法识别");
  click("测试连接");
  await screen.findByText("内容无法识别");
  let late!: (reason: string) => void;
  test.mockReturnValueOnce(
    new Promise((_, reject) => {
      late = reject;
    }),
  );
  click("测试连接");
  click("停止测试");
  expect(cancel).toHaveBeenCalled();
  expect(element("来源名称").value).toBe("保留当前输入");
  expect(button("保存并选择").hasAttribute("disabled")).toBe(true);
  click("测试连接");
  await screen.findByText(/连接成功/);
  await act(async () => late("AUTH:迟到的失败"));
  expect(screen.queryByText("迟到的失败")).toBeNull();
  expect(button("保存并选择").hasAttribute("disabled")).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it("来源抽屉外点关闭，组合输入、键码229、长按不会把编辑或列表一起关掉", async () => {
  panel();
  await waitFor(() => expect(document.querySelector(".shade")).toBeTruthy());
  expect(button("关闭来源管理")).toBeTruthy();
  const mask = document.querySelector(".shade")!;
  // Radix 在打开事件结束后才监听外点，避免打开面板的同一次点击关闭它。
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.pointerDown(mask, { pointerType: "mouse", button: 0 });
  fireEvent.click(mask);
  expect(close).toHaveBeenCalledTimes(1);
  close.mockClear();
  click("添加来源");
  const url = element("目录文件地址");
  for (const mod of [
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
    { altKey: true },
  ]) {
    fireEvent.keyDown(url, { key: "Escape", ...mod });
    expect(element("目录文件地址")).toBe(url);
  }
  fireEvent.keyDown(url, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(button("添加来源")));
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(button("添加来源"), { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("删除来源成功后定位下一个来源，不额外切换来源", async () => {
  const replace = panel();
  const menu = button("开发团队的更多操作");
  menu.focus();
  fireEvent.keyDown(menu, { key: "Enter" });
  const action = await screen.findByRole("menuitem", { name: "删除来源" });
  action.focus();
  fireEvent.keyDown(action, { key: "Enter" });
  const confirm = await screen.findByRole("button", { name: "删除来源" });
  removeSource.mockImplementationOnce(async () =>
    replace({
      ...defaults,
      current: publicSource.id,
      sources: [builtIn, publicSource],
    }),
  );
  confirm.focus();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(document.activeElement).toBe(button("已选择内部规范")),
  );
  expect(removeSource).toHaveBeenCalledExactlyOnceWith(privateSource.id);
  expect(configure).not.toHaveBeenCalled();
});

// 保存 Promise 可以早于查询订阅返回。旧列表还没有新行时，不能把回焦请求当成普通取消提前消费。
it("添加来源的成功回执先于列表发布时，按本次真实来源定位一次", async () => {
  const publish = panel();
  click("添加来源");
  fill("https://demo.example/d");
  patch("来源名称", "新来源");
  click("保存并选择");
  await screen.findByText("管理来源");
  expect(screen.queryByText("立即查看")).toBeNull();
  publish(next);
  expect(document.activeElement).toBe(button("已选择新来源"));
  button("添加来源").focus();
  publish({ ...next });
  expect(document.activeElement).toBe(button("添加来源"));
  expect(save).toHaveBeenCalledTimes(1);
  expect(configure).not.toHaveBeenCalled();
});

it("保存回执尚未出现在列表时先收到外部配置，不再对另一份同 ID 记录回焦", async () => {
  const publish = panel();
  click("添加来源");
  fill("https://demo.example/d");
  patch("来源名称", "新来源");
  click("保存并选择");
  await screen.findByText("管理来源");
  button("完成").focus();
  publish({ ...next });
  expect(document.activeElement).toBe(button("完成"));
  expect(screen.queryByText("立即查看")).toBeNull();
  expect(configure).not.toHaveBeenCalled();
});

it("来源查询先刷新、保存后完成时只定位本次发布的新行", async () => {
  let resolve!: (value: Settings) => void;
  const receipt = new Promise<Settings>((done) => {
    resolve = done;
  });
  save.mockReturnValueOnce(receipt);
  const publish = panel();
  click("添加来源");
  fill("https://demo.example/d");
  patch("来源名称", "新来源");
  click("保存并选择");
  publish(next);
  expect(element("目录文件地址").matches(":disabled")).toBe(true);
  await act(async () => resolve(next));
  expect(document.activeElement).toBe(button("已选择新来源"));
  expect(configure).not.toHaveBeenCalled();
});

it("等待来源发布时已用键盘移到其他操作，晚到的新行不能夺回焦点", async () => {
  const publish = panel();
  click("添加来源");
  fill("https://demo.example/d");
  patch("来源名称", "新来源");
  click("保存并选择");
  await screen.findByText("管理来源");
  button("完成").focus();
  publish(next);
  expect(document.activeElement).toBe(button("完成"));
  expect(button("立即查看")).toBeTruthy();
});
