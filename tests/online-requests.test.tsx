// @vitest-environment jsdom
/**
 * 使用模拟桌面命令验证自动刷新和撤销授权的跨请求时序。
 * 所有目录均为虚构数据，不访问网络、本机缓存和系统凭据。
 * @author ahui
 */
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { useOnlinePrompts, type Source } from "../src/hooks/useOnlinePrompts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
const team: Source = {
  id: "team",
  name: "测试组",
  url: "https://git.example/catalog.json",
  auth: "bearer",
  hasToken: true,
};
const catalog = {
  schemaVersion: 1,
  revision: "sample",
  updatedAt: "2026-01-01",
  prompts: [],
  combinations: [],
};
const rejection = "AUTH:无权访问";

/** 各测试独立创建查询缓存。手动控制下载完成顺序，保证撤销后旧请求无法复活目录。 */
function session(
  autoRefresh: boolean,
  cache: unknown,
  fetchCatalog: () => Promise<unknown>,
  resumed = false,
) {
  const client = new QueryClient();
  const refresh = vi.fn(fetchCatalog);
  const accepted = vi.fn();
  invoke.mockImplementation(
    async (command: string, args?: { autoRefresh: boolean }) => {
      switch (command) {
        case "online_configure":
          autoRefresh = args!.autoRefresh;
          return {
            enabled: true,
            autoRefresh,
            current: team.id,
            sources: [team],
          };
        case "online_settings":
          return {
            enabled: true,
            autoRefresh,
            current: team.id,
            sources: [team],
          };
        case "online_cache":
          return cache;
        case "online_refresh":
          return refresh();
        case "online_accept":
          return accepted();
        case "online_cancel_test":
          return;
        case "online_test_source":
          throw rejection;
        default:
          throw Error("意外的桌面命令");
      }
    },
  );
  const hook = renderHook(
    (visible: boolean) => useOnlinePrompts(visible, resumed),
    {
      initialProps: resumed,
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  return { ...hook, refresh, accepted };
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  invoke.mockReset();
});

it("系统报告外网离线时仍能读取本机设置和缓存，启动时不访问未经使用的来源", async () => {
  onlineManager.setOnline(false);
  const { result, refresh } = session(
    true,
    { catalog, checkedAt: Date.now() },
    async () => {
      throw Error("意外联网");
    },
  );
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  expect(result.current.source).toEqual(team);
  expect(refresh).not.toHaveBeenCalled();
});

it("首次进入与来源测试重叠时，测试完成后补做一次有效的加载", async () => {
  const { result, refresh, rerender } = session(true, null, async () => ({
    catalog,
    checkedAt: Date.now(),
    ticket: 2,
  }));
  await waitFor(() => expect(result.current.loading).toBe(false));
  let finish!: (data: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  let pending!: ReturnType<typeof result.current.testSource>;
  act(() => {
    pending = result.current.testSource({ ...team, id: "other" });
  });
  rerender(true);
  fireEvent.focus(window);
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => {
    finish({ catalog, ticket: 1, checkedAt: Date.now() });
    await pending;
  });
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  expect(refresh).toHaveBeenCalledOnce();
});

it("关闭在线库期间收到进入请求时，不向已经停用的来源补发请求", async () => {
  const { result, refresh, rerender } = session(true, null, async () => {
    throw Error("意外联网");
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  let finish!: (data: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.configure({ enabled: false });
  });
  rerender(true);
  await act(async () => {
    finish({ ...result.current.settings, enabled: false });
    await pending;
  });
  await waitFor(() => expect(result.current.settings?.enabled).toBe(false));
  expect(refresh).not.toHaveBeenCalled();
});

it("编辑来源时发现原凭据失效，清除内存目录，保留原有来源配置", async () => {
  const { result } = session(
    false,
    { catalog, checkedAt: Date.now() },
    async () => {
      throw Error("意外联网");
    },
  );
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  invoke.mockRejectedValueOnce(rejection);
  await act(async () => {
    await expect(
      result.current.saveSource({ ...team, name: "更新名称" }),
    ).rejects.toBe(rejection);
  });
  expect(result.current.catalog).toBeUndefined();
  expect(result.current.error).toBe("无权访问");
  expect(result.current.source).toEqual(team);
});

it("更换令牌仅在成功时清除该账号的浏览状态，改名及写入失败不清理，停用时全部失效", async () => {
  const { result } = session(
    false,
    { catalog, checkedAt: Date.now() },
    async () => {
      throw Error("不应联网");
    },
  );
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  const other = {
    ...team,
    id: "other",
    name: "另一个来源",
    url: "https://other.example/catalog.json",
  };
  const renamed = { ...team, name: "改名" };
  const settings = { ...result.current.settings!, sources: [renamed, other] };
  const views = result.current.views;
  const entry = {
    query: "只留在当前来源",
    category: "复核",
    kind: "prompt",
    sort: "updatedAt",
    top: 310,
    limit: 80,
  };
  views.set(team.id, entry);
  views.set(other.id, { ...entry, query: "另一来源的条件" });
  invoke.mockResolvedValueOnce(settings);
  await act(async () => {
    await result.current.saveSource(renamed);
  });
  await waitFor(() => expect(result.current.source?.name).toBe(renamed.name));
  expect(result.current.views.get(team.id)).toEqual(entry);
  invoke.mockRejectedValueOnce("LOCAL:保存失败");
  await act(async () => {
    await expect(result.current.saveSource(renamed, "fixture")).rejects.toBe(
      "LOCAL:保存失败",
    );
  });
  expect(views.get(team.id)).toEqual(entry);
  invoke.mockResolvedValueOnce({ ...settings });
  await act(async () => {
    await result.current.saveSource(renamed, "fixture");
  });
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  expect(result.current.views.has(team.id)).toBe(false);
  expect(result.current.views.get(other.id)).toEqual({
    ...entry,
    query: "另一来源的条件",
  });
  invoke.mockResolvedValueOnce({ ...settings, enabled: false });
  await act(async () => {
    await result.current.configure({ enabled: false });
  });
  await waitFor(() => expect(result.current.views.size).toBe(0));
});

it("其他来源原凭据失效只清该来源的检索；当前账号新令牌试用失败不影响旧记录", async () => {
  const { result } = session(
    false,
    { catalog, checkedAt: Date.now() },
    async () => {
      throw Error("不应联网");
    },
  );
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  const views = result.current.views;
  const entry = {
    query: "敏感检索条件",
    category: "全部",
    kind: "all",
    sort: "featured",
    top: 123,
    limit: 40,
  };
  views.set(team.id, entry);
  views.set("other", entry);
  await act(async () => {
    await expect(result.current.testSource(team, "fixture")).rejects.toBe(
      rejection,
    );
    await expect(
      result.current.testSource({ ...team, id: "other" }),
    ).rejects.toBe(rejection);
  });
  expect(result.current.catalog).toEqual(catalog);
  expect(views.get(team.id)).toEqual(entry);
  expect(views.has("other")).toBe(false);
  await act(async () => {
    await expect(result.current.testSource(team)).rejects.toBe(rejection);
  });
  expect(views.size).toBe(0);
  expect(result.current.catalog).toBeUndefined();
});

it.each([false, true])(
  "取消测试同时收到认证拒绝，只撤销实际失效的原凭据缓存（临时令牌 %s）",
  async (temporary) => {
    const { result } = session(
      false,
      { catalog, checkedAt: Date.now() },
      async () => {
        throw Error("意外联网");
      },
    );
    await waitFor(() => expect(result.current.catalog).toEqual(catalog));
    let deny!: (reason: string) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    );
    await act(async () => {
      const pending = result.current.testSource(
        team,
        temporary ? "fixture" : undefined,
      );
      result.current.cancelTest();
      deny(rejection);
      if (temporary) await expect(pending).rejects.toThrow("STALE:");
      else await expect(pending).rejects.toBe(rejection);
    });
    expect(result.current.catalog).toEqual(temporary ? catalog : undefined);
    expect(result.current.error).toBe(temporary ? undefined : "无权访问");
    expect(result.current.busy).toBe(false);
  },
);

it.each(["手动刷新", "重新进入"])(
  "恢复到在线页时自动刷新已关闭，等待%s才请求无缓存目录",
  async (action) => {
    const { result, rerender, refresh, accepted } = session(
      false,
      null,
      async () => ({ catalog, checkedAt: Date.now(), ticket: 1 }),
      true,
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    fireEvent.focus(window);
    expect(refresh).not.toHaveBeenCalled();
    if (action === "重新进入") {
      rerender(false);
      rerender(true);
    } else act(() => result.current.refresh());
    await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
    expect(refresh).toHaveBeenCalledOnce();
  },
);

it("自动刷新开启时，启动恢复在线页仍能获取首份目录", async () => {
  const { accepted, refresh } = session(
    true,
    null,
    async () => ({ catalog, checkedAt: Date.now(), ticket: 1 }),
    true,
  );
  await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
  expect(refresh).toHaveBeenCalledOnce();
});

it("关闭自动刷新后，无缓存的首次主动进入仍加载，失败后窗口聚焦不重复请求", async () => {
  const { result, rerender, refresh } = session(false, null, async () => {
    throw Error("下载失败");
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(refresh).not.toHaveBeenCalled();
  rerender(true);
  await waitFor(() => expect(result.current.error).toBe("下载失败"));
  // 超过失败重试的限流时间，避免由于限流误判开关有效。
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
  fireEvent.focus(window);
  rerender(false);
  rerender(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  act(() => result.current.refresh());
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
});

it("关闭自动刷新不触发失败重试，也不阻止首次主动浏览", async () => {
  const { result, rerender, refresh } = session(true, null, async () => {
    throw Error("下载失败");
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => result.current.configure({ autoRefresh: false }));
  await waitFor(() => expect(result.current.settings?.autoRefresh).toBe(false));
  expect(refresh).not.toHaveBeenCalled();
  rerender(true);
  await waitFor(() => expect(result.current.error).toBe("下载失败"));
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => result.current.configure({ autoRefresh: true }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  await act(async () => result.current.configure({ autoRefresh: false }));
  await waitFor(() => expect(result.current.settings?.autoRefresh).toBe(false));
  expect(result.current.error).toBe("下载失败");
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("启用自动刷新后，后台仅在已有缓存过期时检查当前来源", async () => {
  const { result, refresh, accepted } = session(
    true,
    { catalog, checkedAt: Date.now() },
    async () => ({ catalog, checkedAt: Date.now(), ticket: 1 }),
  );
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  expect(refresh).not.toHaveBeenCalled();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 3600_000);
  fireEvent.focus(window);
  await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
  expect(refresh).toHaveBeenCalledOnce();
});

it("在新凭据和其他来源上测试失败不会清除当前私有缓存，原凭据失效会使迟到下载失效", async () => {
  let resolve!: (result: unknown) => void;
  const pending = new Promise<unknown>((done) => {
    resolve = done;
  });
  const { result, accepted } = session(
    false,
    { catalog, checkedAt: Date.now() },
    () => pending,
  );
  await waitFor(() => expect(result.current.catalog).toEqual(catalog));
  await act(async () => {
    await expect(result.current.testSource(team, "fixture")).rejects.toBe(
      rejection,
    );
    await expect(
      result.current.testSource({ ...team, id: "other" }),
    ).rejects.toBe(rejection);
  });
  expect(result.current.catalog).toEqual(catalog);
  act(() => result.current.refresh());
  expect(result.current.refreshing).toBe(true);
  await act(async () => {
    await expect(result.current.testSource(team)).rejects.toBe(rejection);
  });
  expect(result.current.catalog).toBeUndefined();
  expect(result.current.refreshing).toBe(false);
  expect(result.current.error).toBe("无权访问");
  await act(async () => {
    resolve({ catalog, ticket: 1, checkedAt: Date.now() });
    await pending;
  });
  expect(accepted).not.toHaveBeenCalled();
  expect(result.current.catalog).toBeUndefined();
});

it("取消未完成的测试后立即重测，迟到的旧响应不能解除新测试锁", async () => {
  const { result } = session(false, null, async () => {
    throw Error("不应刷新");
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  let first!: (response: unknown) => void, second!: (response: unknown) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        first = resolve;
      }),
  );
  let stale!: Promise<unknown>, retry!: Promise<unknown>;
  act(() => {
    stale = result.current.testSource(team).catch((error) => String(error));
  });
  act(() => result.current.cancelTest());
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        second = resolve;
      }),
  );
  act(() => {
    retry = result.current.testSource(team);
  });
  await act(async () => {
    first({ catalog, ticket: 1 });
    expect(await stale).toContain("STALE");
  });
  expect(result.current.busy).toBe(true);
  await act(async () => {
    second({ catalog, ticket: 2 });
    await retry;
  });
  expect(result.current.busy).toBe(false);
});

/** 目录结果仍要写回当前来源，提示只能出现在发起刷新的页面，不能占用随后打开的表单。 */
it.each(["当前页", "离开", "抽屉"])(
  "手动刷新在%s结束时，仅当原操作仍可见才提示成功",
  async (view) => {
    let finish!: (value: unknown) => void;
    const { result, rerender, accepted, refresh } = session(
      false,
      { catalog, checkedAt: Date.now() },
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const success = vi.spyOn(toast, "success");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    try {
      await waitFor(() => expect(result.current.catalog).toEqual(catalog));
      rerender(true);
      act(() => result.current.refresh());
      expect(refresh).toHaveBeenCalledOnce();
      if (view === "离开") rerender(false);
      if (view === "抽屉") document.body.append(dialog);
      await act(async () =>
        finish({
          catalog: { ...catalog, revision: "new" },
          ticket: 3,
          checkedAt: Date.now(),
        }),
      );
      await waitFor(() => expect(result.current.catalog?.revision).toBe("new"));
      expect(accepted).toHaveBeenCalledOnce();
      expect(success).toHaveBeenCalledTimes(view === "当前页" ? 1 : 0);
    } finally {
      dialog.remove();
      toast.dismiss();
    }
  },
);
