// @vitest-environment jsdom
/**
 * 仅以隔离内存数据验证本机备份 UI、调度和互斥。原生部分的双库事务、目录所有权与清理由
 * Rust 在临时目录验证。此处不调用文件管理器、真实剪贴板或生产数据库。
 * @author ahui
 */
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode, useState, type ReactNode } from "react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { defaults } from "../src/data/defaults";
import type { ResetSession } from "../src/lib/reset";
import {
  useBackupManager,
  type BackupEntry,
} from "../src/hooks/useBackupManager";
import {
  defaultPolicy,
  retentionNotice,
  pendingCleanup,
  saveCleanupFlag,
  describeSnapshot,
  loadBackupPolicy,
  saveBackupPolicy,
} from "../src/lib/backups";
import {
  BackupListSection,
  BackupStorageSection,
} from "../src/components/settings/BackupSections";

const { invoke, warning } = vi.hoisted(() => ({
  invoke: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke }));
vi.mock("sonner", () => ({
  toast: { warning, success: vi.fn(), error: vi.fn() },
}));
const day = 86400000;
const entry: BackupEntry = {
  id: "local",
  name: "项目交付前",
  kind: "manual",
  bytes: 2048,
  createdAt: 1750000000000,
  valid: true,
  protected: true,
};
const paths = {
  data: "C:\\模拟目录\\数据",
  backups: "C:\\模拟目录\\数据\\backups",
};
const inspection = {
  digest: "checked",
  autoRefresh: true,
  content: JSON.stringify(defaults),
  legacy: false,
};
const context = {
  data: defaults,
  revision: 2,
  lock: { current: false },
  transferLock: { current: false },
  blocked: false,
  online: { enabled: false, autoRefresh: true },
  signedIn: false,
  setBusy: vi.fn(),
  session: vi.fn((): ResetSession => ({ drafts: [] })),
  previewPersonal: vi.fn(),
};
const button = (name: string) => screen.getByRole("button", { name });
function Provider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, refetchOnWindowFocus: false },
        },
      }),
  );
  return (
    <StrictMode>
      <QueryClientProvider client={client}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    </StrictMode>
  );
}
function View({ dirty = false }: { dirty?: boolean }) {
  const [busy, setBusy] = useState(false);
  const manager = useBackupManager({ ...context, setBusy });
  return (
    <>
      <BackupStorageSection manager={manager} />
      <BackupListSection manager={manager} busy={busy} dirty={dirty} />
    </>
  );
}
const hook = () =>
  renderHook(() => useBackupManager(context), { wrapper: Provider });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  context.lock.current = context.transferLock.current = false;
  context.session.mockReturnValue({ drafts: [] });
  invoke.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case "backup_locations":
        return paths;
      case "backup_list":
        return [entry];
      case "backup_inspect":
        return inspection;
      case "backup_create":
        return { id: "local" };
      case "write_clipboard_text":
        return true;
      case "backup_restore":
        throw "备份校验失败，未写入。";
    }
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

it("Windows 离线仍可查看目录和本机备份，同日默认名称含具体时间", async () => {
  onlineManager.setOnline(false);
  invoke.mockImplementation(async (cmd: string) =>
    cmd === "backup_locations"
      ? paths
      : [
          { ...entry, name: entry.id },
          {
            ...entry,
            name: "other",
            id: "other",
            createdAt: entry.createdAt + 1000,
          },
        ],
  );
  render(<View />, { wrapper: Provider });
  await screen.findByText(paths.data);
  const names = (await screen.findAllByText(/^即时备份 · /)).map(
    (row) => row.textContent,
  );
  expect(new Set(names).size).toBe(2);
});

it("数据和备份目录只提交受控类型，路径复制不进入提示词保存流程", async () => {
  render(<View />, { wrapper: Provider });
  await screen.findByText(entry.name);
  expect(screen.getByText("1 份 · 2.0 KiB")).toBeTruthy();
  fireEvent.click(button("打开数据目录"));
  fireEvent.click(button("复制备份目录路径"));
  expect(invoke).toHaveBeenCalledWith("backup_open", {
    target: "data",
    id: undefined,
  });
  expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
    text: paths.backups,
  });
  expect(invoke.mock.calls.some(([cmd]) => cmd === "save_library")).toBe(false);
});

it("即时备份先确认范围，不读取临时输入，提交期间阻止连续点击和退出", async () => {
  render(<View />, { wrapper: Provider });
  await screen.findByText(entry.name);
  fireEvent.click(button("立即备份"));
  expect(document.activeElement).toBe(button("取消"));
  expect(screen.getByRole("dialog").textContent).toContain("临时草稿不会写入");
  let done!: (v: { id: string }) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const submit = button("确认备份");
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(context.lock.current).toBe(true);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "backup_create")).toEqual([
    ["backup_create", { revision: 2, before: undefined, policy: undefined }],
  ]);
  done({ id: entry.id });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(context.lock.current).toBe(false);
  expect(context.session).not.toHaveBeenCalled();
});

it("已保存的业务库与临时工作台分开，重新加载前校验摘要、版本和未保存的编辑", async () => {
  const view = render(<View dirty />, { wrapper: Provider });
  const trigger = await screen.findByRole("button", {
    name: "恢复「项目交付前」",
  });
  fireEvent.click(trigger);
  expect(screen.getByRole("alert").textContent).toContain("尚未保存");
  expect(invoke).not.toHaveBeenCalledWith("backup_inspect", expect.anything());
  view.rerender(<View />);
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  expect(document.activeElement).toBe(button("取消"));
  expect(dialog.textContent).toContain("即使已关闭草稿保存");
  expect(dialog.textContent).toContain("session.json");
  expect(context.session).not.toHaveBeenCalled();
  fireEvent.click(button("备份并恢复"));
  expect((await screen.findByRole("alert")).textContent).toContain("未写入");
  expect(invoke).toHaveBeenCalledWith(
    "backup_restore",
    expect.objectContaining({
      id: entry.id,
      digest: inspection.digest,
      revision: 2,
      session: { drafts: [] },
    }),
  );
  expect(context.session).toHaveBeenCalledTimes(1);
  expect(context.lock.current).toBe(false);
});

it("个人安全副本走个人恢复预览，未来格式、损坏或组合引用异常不进入双库恢复", async () => {
  const { result } = hook();
  invoke.mockResolvedValueOnce({ content: "personal", digest: "json" });
  await result.current.inspect({ ...entry, kind: "safety" });
  expect(context.previewPersonal).toHaveBeenCalledWith(
    "personal",
    expect.any(Function),
  );
  expect(() => describeSnapshot('{"token":"不要展示"')).toThrow("不兼容");
  expect(() =>
    describeSnapshot(JSON.stringify({ ...defaults, version: 42 })),
  ).toThrow("不兼容");
  expect(() =>
    describeSnapshot(JSON.stringify({ ...defaults, prompts: [] })),
  ).toThrow("引用异常");
  const plan = await result.current.inspect(entry);
  await expect(
    result.current.restore({ ...plan!, revision: 1 }),
  ).rejects.toThrow("已变化");
  expect(context.session).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith("backup_restore", expect.anything());
});

it("双库恢复对独立保存点执行相同的草稿校验，异常时不发写入命令", async () => {
  const { result } = hook();
  const plan = (await result.current.inspect(entry))!;
  const savedWorkspace = {
    id: crypto.randomUUID(),
    name: "工作台保存点",
    ids: ["scope"],
    updatedAt: 0,
    mode: "all" as const,
    include: false,
    notesOn: true,
    lastFlow: "通用" as const,
    values: {},
    imported: {},
  };
  context.session.mockReturnValueOnce({
    drafts: [],
    savedWorkspace: { ...savedWorkspace, id: "invalid" },
  });
  await expect(result.current.restore(plan)).rejects.toThrow("无法安全备份");
  expect(invoke).not.toHaveBeenCalledWith("backup_restore", expect.anything());
  context.session.mockReturnValueOnce({ drafts: [], savedWorkspace });
  await expect(result.current.restore(plan)).rejects.toContain("未写入");
  expect(invoke).toHaveBeenCalledWith(
    "backup_restore",
    expect.objectContaining({
      session: { drafts: [], savedWorkspace },
    }),
  );
});

it("删除前聚焦取消，操作失败保留真实对象并支持重试", async () => {
  render(<View />, { wrapper: Provider });
  await screen.findByText(entry.name);
  async function open() {
    fireEvent.keyDown(button("项目交付前的更多操作"), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除备份" }));
  }
  await open();
  expect(document.activeElement).toBe(button("取消"));
  expect(screen.getByRole("dialog").textContent).toContain(entry.name);
  fireEvent.click(button("取消"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(invoke).not.toHaveBeenCalledWith("backup_delete", expect.anything());
  await open();
  invoke.mockRejectedValueOnce("文件占用");
  fireEvent.click(button("确认删除"));
  expect((await screen.findByRole("alert")).textContent).toContain("文件占用");
  expect(invoke).toHaveBeenCalledWith("backup_delete", { id: entry.id });
  invoke.mockImplementation(async (cmd: string) =>
    cmd === "backup_list" ? [] : undefined,
  );
  fireEvent.click(button("确认删除"));
  await screen.findByText("暂无本机备份");
  await waitFor(() => expect(document.activeElement).toBe(button("立即备份")));
});

it("重命名拒绝空名称，输入法选字和长按 Enter 不提交，成功只传 ID 与新名称", async () => {
  render(<View />, { wrapper: Provider });
  await screen.findByText(entry.name);
  fireEvent.keyDown(button("项目交付前的更多操作"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "修改名称" }));
  const field = screen.getByRole("textbox", { name: "备份名称" });
  fireEvent.change(field, { target: { value: " " } });
  fireEvent.click(button("保存名称"));
  expect((await screen.findByRole("alert")).textContent).toContain("请填写");
  fireEvent.change(field, { target: { value: " 交付完成 " } });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  fireEvent.keyDown(field, { key: "Enter", repeat: true });
  expect(invoke).not.toHaveBeenCalledWith("backup_rename", expect.anything());
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(invoke).toHaveBeenCalledWith("backup_rename", {
    id: entry.id,
    name: "交付完成",
  });
});

it("自动备份缺省关闭，首次开启满一周期才创建，停用、恢复设置及卸载取消任务", async () => {
  vi.useFakeTimers();
  const { result, unmount } = hook();
  expect(result.current.policy).toEqual(defaultPolicy);
  const policy = { ...defaultPolicy, enabledAt: Date.now() };
  act(() => {
    result.current.changePolicy(policy);
  });
  await act(() => vi.advanceTimersByTimeAsync(day - 1));
  expect(invoke).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("backup_create", {
    revision: 2,
    before: undefined,
    policy,
  });
  expect(context.session).not.toHaveBeenCalled();
  act(() => {
    result.current.resetPolicy();
  });
  expect(loadBackupPolicy().policy).toEqual(defaultPolicy);
  await act(() => vi.advanceTimersByTimeAsync(day));
  expect(invoke).toHaveBeenCalledTimes(1);
  unmount();
  fireEvent.focus(window);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("启动补查、休眠唤醒和重复激活共用锁；磁盘错误只提醒一次且不连续重试", async () => {
  vi.useFakeTimers();
  saveBackupPolicy({ ...defaultPolicy, enabledAt: Date.now() - 2 * day });
  invoke.mockRejectedValue("磁盘空间不足");
  const { result } = hook();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(result.current.warning).toContain("磁盘空间不足");
  fireEvent.focus(window);
  await act(() => vi.advanceTimersByTimeAsync(day / 2));
  expect(invoke).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + day);
  await act(async () => {
    fireEvent.focus(window);
    fireEvent.focus(window);
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(warning).toHaveBeenCalledTimes(1);
  context.transferLock.current = true;
  await expect(result.current.createNow()).rejects.toThrow("稍后重试");
  await act(() => vi.advanceTimersByTimeAsync(day));
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("时钟回拨重新起算，损坏策略和设备保存失败均不擅自启用清理", async () => {
  vi.useFakeTimers();
  saveBackupPolicy({ ...defaultPolicy, enabledAt: Date.now() + day });
  const mounted = hook();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(mounted.result.current.policy.enabledAt).toBeLessThanOrEqual(
    Date.now(),
  );
  mounted.unmount();
  localStorage.setItem("agent-tips.local-backup.v1", "{}");
  const { result } = hook();
  expect(result.current.policyError).toContain("无法读取");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error();
  });
  act(() => {
    result.current.changePolicy({ ...defaultPolicy, enabledAt: Date.now() });
  });
  expect(result.current.policyError).toContain("未保存");
  expect(result.current.policy.enabledAt).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(day * 2));
  expect(invoke).not.toHaveBeenCalled();
});

it("双库预检只显示实际变化，退出登录与重新启用后的刷新偏好不泄漏站点信息", async () => {
  const before = {
    ...defaults,
    persistDrafts: false,
    remember: false,
    globalSearch: { ...defaults.globalSearch, enabled: false },
    integration: { ...defaults.integration, remember: true },
  };
  const after = {
    ...defaults,
    persistDrafts: true,
    remember: true,
    globalSearch: { ...defaults.globalSearch, enabled: true },
    integration: { ...defaults.integration, remember: false },
  };
  const { changes } = describeSnapshot(JSON.stringify(after), {
    data: before,
    online: { enabled: true, autoRefresh: false },
    autoRefresh: true,
    signedIn: true,
  });
  expect(changes).toEqual([
    "保留复制历史　关闭 → 开启",
    "本机草稿保存　关闭 → 开启",
    "桌面全局搜索　关闭 → 开启",
    "在线提示词库　开启 → 关闭",
    "自动刷新（重新启用在线库后）　关闭 → 开启",
    "禅道记住登录　开启 → 关闭",
    "当前禅道账号将退出登录。",
  ]);
  expect(
    describeSnapshot(inspection.content, { ...context, autoRefresh: true })
      .changes,
  ).toEqual([]);
  const { result } = hook();
  const plan = (await result.current.inspect(entry))!;
  await expect(
    result.current.restore({
      ...plan,
      online: { ...context.online, enabled: true },
    }),
  ).rejects.toThrow("已变化");
  await expect(
    result.current.restore({ ...plan, signedIn: true }),
  ).rejects.toThrow("已变化");
  expect(context.session).not.toHaveBeenCalled();
});

it("临时草稿恢复会持续开启保存，取消确认不采集当前会话", async () => {
  render(<View />, { wrapper: Provider });
  const trigger = await screen.findByRole("button", {
    name: "恢复「项目交付前」",
  });
  const after = { ...defaults, remember: !defaults.remember };
  invoke.mockResolvedValueOnce({
    ...inspection,
    content: JSON.stringify(after),
  });
  fireEvent.click(trigger);
  const diff = await screen.findByLabelText("隐私设置变化");
  expect(diff.textContent).toContain("保留复制历史");
  expect(diff.textContent).not.toContain("本机草稿保存");
  fireEvent.click(button("取消"));
  expect(context.session).not.toHaveBeenCalled();
  const savedWorkspace = {
    id: crypto.randomUUID(),
    name: "保存点",
    ids: ["scope"],
    updatedAt: 0,
    mode: "all",
    include: false,
    notesOn: true,
    lastFlow: "通用",
    values: {},
    imported: {},
  };
  const review = describeSnapshot(
    JSON.stringify({ ...defaults, persistDrafts: true, savedWorkspace }),
    {
      ...context,
      data: { ...defaults, persistDrafts: false },
      autoRefresh: true,
    },
  );
  expect(review.changes.join("")).toContain("持续开启");
});

it("托盘隐藏和只读浮层不阻止定期备份，写入及传输结束仅补查一次", async () => {
  vi.useFakeTimers();
  saveBackupPolicy({ ...defaultPolicy, enabledAt: Date.now() - day });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const tree = (blocked: boolean) => (
    <>
      <div role="dialog">
        <div role="menu" />
        <div role="listbox" />
        <div role="tooltip" />
      </div>
      <Manager blocked={blocked} />
    </>
  );
  const view = render(tree(true), { wrapper: Provider });
  function Manager({ blocked }: { blocked: boolean }) {
    useBackupManager({ ...context, blocked });
    return null;
  }
  await act(() => vi.advanceTimersByTimeAsync(1));
  context.lock.current = true;
  view.rerender(tree(false));
  context.lock.current = false;
  context.transferLock.current = true;
  view.rerender(tree(false));
  expect(invoke).not.toHaveBeenCalled();
  context.transferLock.current = false;
  await act(async () => view.rerender(tree(false)));
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.focus(window);
  fireEvent(document, new Event("visibilitychange"));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(context.session).not.toHaveBeenCalled();
});

it("临时占用按十五、六十、一百八十分钟有限退避，重启与焦点不能跳过，随后等正常周期", async () => {
  vi.useFakeTimers();
  saveBackupPolicy({
    ...defaultPolicy,
    enabledAt: Date.now() - 8 * day,
    hours: 168,
  });
  invoke.mockRejectedValue({ message: "文件被占用", retryable: true });
  const first = hook();
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await advance(0);
  expect(first.result.current.warning).toContain("自动重试");
  expect(
    localStorage.getItem("agent-tips.local-backup.schedule"),
  ).not.toContain("占用");
  first.unmount();
  const second = hook();
  await advance(0);
  for (const [i, minutes] of [15, 60, 180].entries()) {
    await advance(minutes * 60000 - 1);
    fireEvent.focus(window);
    expect(invoke).toHaveBeenCalledTimes(i + 1);
    await advance(1);
    expect(invoke).toHaveBeenCalledTimes(i + 2);
  }
  expect(second.result.current.warning).toContain("立即备份");
  await advance(6 * day);
  expect(invoke).toHaveBeenCalledTimes(4);
  expect(warning).toHaveBeenCalledTimes(2);
  invoke.mockResolvedValue({ id: "auto" });
  await advance(day);
  expect(invoke).toHaveBeenCalledTimes(5);
  expect(second.result.current.warning).toBe("");
  expect(localStorage.getItem("agent-tips.local-backup.schedule")).toBeNull();
});

it("持续失败不频繁重试，即时成功跨重启避免重复，关闭和恢复设置清理调度记录", async () => {
  vi.useFakeTimers();
  const policy = { ...defaultPolicy, enabledAt: Date.now() - 2 * day };
  saveBackupPolicy(policy);
  invoke.mockRejectedValueOnce({ message: "目录权限不足", retryable: false });
  const first = hook();
  await act(() => vi.advanceTimersByTimeAsync(day / 2));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(first.result.current.warning).toContain("权限不足");
  await act(async () => {
    await first.result.current.createNow();
  });
  expect(first.result.current.warning).toBe("");
  first.unmount();
  const second = hook();
  await act(() => vi.advanceTimersByTimeAsync(day - 1));
  expect(invoke).toHaveBeenCalledTimes(2);
  act(() => {
    second.result.current.changePolicy(defaultPolicy);
  });
  expect(localStorage.getItem("agent-tips.local-backup.schedule")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(day));
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("修改周期、关闭策略和时钟回拨使旧重试失效，写锁释放不会唤回已关闭任务", async () => {
  vi.useFakeTimers();
  const enabledAt = Date.now() - day;
  saveBackupPolicy({ ...defaultPolicy, enabledAt });
  invoke.mockRejectedValueOnce({ message: "暂时繁忙", retryable: true });
  const view = hook();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(invoke).toHaveBeenCalledTimes(1);
  act(() => {
    view.result.current.changePolicy({
      ...defaultPolicy,
      enabledAt,
      hours: 168,
    });
  });
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem("agent-tips.local-backup.schedule")).toBeNull();
  context.transferLock.current = true;
  vi.setSystemTime(Date.now() + 8 * day);
  fireEvent.focus(window);
  context.transferLock.current = false;
  act(() => {
    view.result.current.resetPolicy();
  });
  view.rerender();
  await act(() => vi.advanceTimersByTimeAsync(day));
  expect(invoke).toHaveBeenCalledTimes(1);
  act(() => {
    view.result.current.changePolicy({ ...defaultPolicy, enabledAt });
  });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(invoke).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() - day);
  fireEvent.focus(window);
  await act(() => vi.advanceTimersByTimeAsync(day - 1));
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("清理失败独立于创建，空轮次、刷新、手动成功和重启均不撤销未解除的异常", async () => {
  vi.useFakeTimers();
  const policy = { ...defaultPolicy, enabledAt: Date.now() - day };
  saveBackupPolicy(policy);
  const issue = "新自动备份已创建。旧副本仍被占用。";
  invoke.mockResolvedValueOnce({ id: "auto", warning: issue });
  const first = hook();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(first.result.current.cleanup).toBe(issue);
  expect(first.result.current.warning).toBe("");
  expect(pendingCleanup()).toBe(true);
  expect(JSON.stringify(localStorage)).not.toContain("仍被占用");
  invoke.mockResolvedValueOnce({ id: null, warning: null });
  await act(() => vi.advanceTimersByTimeAsync(day));
  act(() => first.result.current.refresh());
  await act(async () => {
    await first.result.current.createNow();
  });
  expect(first.result.current.cleanup).toBe(issue);
  expect(warning).toHaveBeenCalledTimes(1);
  first.unmount();
  invoke.mockResolvedValueOnce("文件仍被占用");
  const second = hook();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(invoke).toHaveBeenLastCalledWith("backup_check_cleanup", { policy });
  expect(second.result.current.cleanup).toContain("占用");
  invoke.mockRejectedValueOnce("私密路径");
  await act(() => second.result.current.recheck());
  expect(second.result.current.cleanup).toContain("暂时无法");
  expect(pendingCleanup()).toBe(true);
  invoke.mockResolvedValueOnce(null);
  await act(() => second.result.current.recheck());
  expect(second.result.current.cleanup).toBe("");
  expect(pendingCleanup()).toBe(false);
});

it("清理复查不删除文件，创建失败与清理异常可以同时处理", async () => {
  saveBackupPolicy({ ...defaultPolicy, enabledAt: Date.now() - day });
  saveCleanupFlag(true);
  const blocked = "旧副本只读，请核实权限";
  let problem: string | null = blocked;
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "backup_check_cleanup") return problem;
    if (cmd === "backup_create")
      throw { retryable: false, message: "磁盘空间不足" };
    if (cmd === "backup_list") return [entry];
    return paths;
  });
  render(
    <Provider>
      <View />
    </Provider>,
  );
  await screen.findByText(blocked);
  await screen.findByText(/磁盘空间不足/);
  fireEvent.click(button("刷新备份列表"));
  await waitFor(() =>
    expect(button("重新检查").hasAttribute("disabled")).toBe(false),
  );
  expect(screen.getByText(blocked)).toBeTruthy();
  problem = null;
  fireEvent.click(button("重新检查"));
  await waitFor(() => expect(screen.queryByText(blocked)).toBeNull());
  expect(screen.getByText(/磁盘空间不足/)).toBeTruthy();
  expect(invoke.mock.calls.some(([cmd]) => cmd === "backup_delete")).toBe(
    false,
  );
});

it("只统计未保护的自动备份，超出容量、数量、时间回拨和不完整目录直接提示", () => {
  const auto: BackupEntry = { ...entry, kind: "auto", protected: false };
  const cfg = {
    ...defaultPolicy,
    keep: 3,
    enabledAt: Date.now(),
    limitMb: 1024,
  };
  const items = [
    entry,
    auto,
    auto,
    auto,
    { ...auto, protected: true, bytes: 2 ** 32 },
  ];
  expect(retentionNotice(items, cfg)).toBe("");
  expect(retentionNotice([...items, auto], cfg)).toContain(
    "4 份，合计 8.0 KiB",
  );
  expect(retentionNotice([{ ...auto, bytes: 2 ** 31 }], cfg)).toContain(
    "2.00 GiB",
  );
  expect(
    retentionNotice([{ ...auto, createdAt: Date.now() + day }], cfg),
  ).toContain("系统时间");
  expect(
    retentionNotice([{ ...auto, valid: false, protected: true }], cfg),
  ).toContain("异常");
});

it("重启复查迟到时，不能清除新一轮清理警告", async () => {
  saveBackupPolicy({ ...defaultPolicy, enabledAt: Date.now() - day });
  saveCleanupFlag(true);
  let done!: (v: null) => void;
  invoke.mockImplementation(async (cmd: string) =>
    cmd === "backup_check_cleanup"
      ? new Promise<null>((r) => {
          done = r;
        })
      : { id: "auto", warning: "新的清理异常" },
  );
  const { result } = hook();
  await waitFor(() => expect(result.current.cleanup).toBe("新的清理异常"));
  await act(async () => done(null));
  expect(result.current.cleanup).toBe("新的清理异常");
  expect(pendingCleanup()).toBe(true);
});
