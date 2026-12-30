/**
 * 当前来源独享一份经过校验的目录。读取配置不联网，首次主动打开才开始下载。
 * 切换来源、替换凭据或停用后丢弃迟到结果，刷新只写目录缓存，不写用户提示词库。
 * @author ahui
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import {
  parseCatalog,
  catalogSummary,
  refreshMessage,
  type Catalog,
  type OnlineItem,
} from "../lib/online/catalog";

import { onlineError } from "../lib/online/errors";

export interface Source {
  /** 只对当前来源的此规范化地址生效。缺失时 HTTP 不允许自动访问。 */
  httpConfirmedUrl?: string;
  id: string;
  name: string;
  url: string;
  auth: "none" | "bearer" | "gitlab" | "token";
  home?: string;
  feedback?: string;
  hasToken: boolean;
}
export interface Settings {
  enabled: boolean;
  autoRefresh: boolean;
  current: string;
  sources: Source[];
}
/** 仅本次运行记住各来源的浏览位置，随来源身份失效而移除，绝不随配置序列化或发送。 */
export interface SourceView {
  query: string;
  category: string;
  kind: string;
  sort: string;
  top: number;
  limit: number;
}
type Update = Partial<Pick<Settings, "enabled" | "autoRefresh" | "current">>;
type Cache = { catalog: Catalog; checkedAt: number; preview?: boolean };
type Response = { catalog: unknown; checkedAt: number; ticket: number };
/** 重置成功后使长期缓存的本机来源配置立即失效，清空旧目录再读取本机设置。 */
export const settingsKey = ["online-settings"];
const ttl = 6 * 3600_000;
const browserDefaults: Settings = {
  enabled: true,
  autoRefresh: true,
  current: "official",
  sources: [
    {
      id: "official",
      name: "官方精选",
      url: "https://ahuiyuchuan.github.io/agent-tips/prompts/catalog.json",
      auth: "none",
      hasToken: false,
      home: "https://github.com/ahuiyuchuan/agent-tips",
      feedback: "https://github.com/ahuiyuchuan/agent-tips/issues",
    },
  ],
};

/** 仅在开发服务中读取本地生成的静态目录，生产编译直接移除该分支。 */
async function previewCatalog(): Promise<Cache | undefined> {
  if (import.meta.env.DEV) {
    const loaders = import.meta.glob("../../.build/site/prompts/catalog.json", {
      import: "default",
    });
    const read = Object.values(loaders)[0];
    if (read)
      return {
        catalog: parseCatalog(await read()),
        checkedAt: 0,
        preview: true,
      };
  }
}
/** 目录解析失败时不将校验库的字段路径或正文作为服务端错误展示。 */
function checkedCatalog(raw: unknown) {
  try {
    return parseCatalog(raw);
  } catch (error) {
    if (onlineError(error).kind === "VERSION") throw error;
    throw Error("FORMAT:目录格式不正确，请联系来源维护者检查 catalog.json。");
  }
}

/**
 * @param visible 用户当前是否在浏览在线页签。隐藏时仅已成功缓存的来源允许按期检查。
 * @param resumed 首次显示是否来自启动页记忆。只有主动进入或切换来源才能绕过关闭自动刷新时的首次加载限制。
 * @returns 当前来源及查询状态。配置操作失败会拒绝 Promise，交由来源抽屉就地展示。
 */
export function useOnlinePrompts(visible: boolean, resumed = false) {
  // 只在首段可见期内生效。配置和缓存读取都是异步的，不能在读到设置时就清掉恢复标记。
  const passive = useRef(resumed && visible);
  const client = useQueryClient();
  const desktop = isTauri();
  const config = useQuery({
    queryKey: settingsKey,
    queryFn: () =>
      desktop
        ? invoke<Settings>("online_settings")
        : Promise.resolve(browserDefaults),
    // 本机配置和已验证缓存不依赖系统的外网连通性判断，内网部署也应能进入来源管理。
    networkMode: "always",
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    structuralSharing: false,
  });
  const settings = config.data;
  const source = settings?.sources.find((s) => s.id === settings.current);
  // 来源列表一次只挂载一个面板。跨面板保留浏览状态，身份更替时按 ID 精确清除。
  const views = useRef(new Map<string, SourceView>());
  useEffect(() => {
    const ids = new Set(
      settings?.enabled ? settings.sources.map((s) => s.id) : [],
    );
    for (const id of views.current.keys())
      if (!ids.has(id)) views.current.delete(id);
  }, [settings]);
  const [busy, setBusy] = useState(false);
  const modifying = useRef(false);
  const afterChange = useRef<() => void>(() => {});
  const [frame, setFrame] = useState<{
    settings: Settings;
    cache?: Cache;
    refreshing?: boolean;
    error?: ReturnType<typeof onlineError>;
  }>();
  const enter = useRef<() => void>(() => {});
  const active = frame?.settings === settings ? frame : undefined;
  const refreshRef = useRef<() => void>(() => {});
  const revoked = useRef<(id: string, reason: string) => void>(() => {});
  const showing = useRef(visible);
  showing.current = visible;
  useEffect(() => {
    if (!source || !settings?.enabled) {
      refreshRef.current = () => {};
      setFrame(undefined);
      enter.current = () => {};
      return;
    }
    const id = source.id;
    let disposed = false,
      fetching = false,
      ready = false,
      forceAfterRead = false,
      cache: Cache | undefined;
    let attempted = 0,
      generation = 0;
    const publish = (
      refreshing = false,
      error?: ReturnType<typeof onlineError>,
    ) => {
      if (disposed) return;
      setFrame({ settings, cache, refreshing, error });
    };
    // 复用原凭据的测试也可能发现权限已失效。使仍在读取中的旧缓存、下载以及确认结果同时失效。
    revoked.current = (target, reason) => {
      if (disposed || client.getQueryData(settingsKey) !== settings) return;
      // 抽屉也能试连非当前来源。只撤销该身份的浏览记录，不影响正在使用的其他目录。
      views.current.delete(target);
      if (target !== id) return;
      generation++;
      afterChange.current = () => {};
      cache = undefined;
      ready = true;
      fetching = false;
      attempted = Date.now();
      publish(false, onlineError(reason));
    };
    // 初始本机缓存尚未读取完成时合并刷新请求；无有效缓存且尚未主动进入不产生网络流量。
    const refresh = async (force = false) => {
      if (disposed || fetching) return;
      if (!ready) {
        forceAfterRead ||= force;
        return;
      }
      const now = Date.now();
      if (!force) {
        if (!showing.current && (!cache || cache.preview)) return;
        // 关闭自动刷新时，只允许首次主动进入加载。失败后切回页签也需要手动重试。
        if (!settings.autoRefresh && (passive.current || cache || attempted))
          return;
        if (
          cache &&
          !cache.preview &&
          now >= cache.checkedAt &&
          now - cache.checkedAt < ttl
        )
          return;
        if (attempted && now >= attempted && now - attempted < 60_000) return;
      }
      // 读取缓存和首次进入可能刚好遇到连接测试。结束后只补做一次仍然有效的检查，
      // 已切换来源、停用或更换凭据时交给新设置的初始化流程，防止向旧地址追加请求。
      if (modifying.current) {
        afterChange.current = () => {
          if (client.getQueryData(settingsKey) === settings)
            void refresh(force);
        };
        return;
      }
      fetching = true;
      attempted = now;
      const ticket = generation;
      const current = () =>
        !disposed &&
        ticket === generation &&
        client.getQueryData(settingsKey) === settings;
      const before = cache?.preview ? undefined : cache?.catalog;
      publish(true);
      try {
        if (!desktop) {
          cache = await previewCatalog();
          if (!cache) throw Error("请先生成预览目录或使用桌面应用");
        } else {
          if (!cache && id === "official" && showing.current) {
            cache = await previewCatalog();
            if (!current()) return;
            if (cache) publish(true);
          }
          const result = await invoke<Response>("online_refresh", {
            id,
            skipCache: !cache || !!cache.preview,
          });
          if (!current()) return;
          const catalog = checkedCatalog(result.catalog);
          await invoke("online_accept", { id, ticket: result.ticket });
          if (!current()) return;
          cache = { catalog, checkedAt: result.checkedAt };
        }
        publish();
        // 目录由真实响应更新。若操作时已离开或打开了上层表单，迟到的普通成功不应覆盖新任务。
        // 错误和失权仍通过下方独立路径处理，不能因为用户离开而把失败当成成功。
        if (
          force &&
          showing.current &&
          !document.querySelector('[role="dialog"]')
        )
          toast.success(
            cache.preview
              ? "正在查看预览目录"
              : refreshMessage(before, cache.catalog),
          );
      } catch (err) {
        if (!current()) return;
        if (typeof err === "string" && err.startsWith("AUTH:"))
          revoked.current(id, err);
        else publish(false, onlineError(err));
      } finally {
        if (current()) fetching = false;
      }
    };
    const check = () => {
      void refresh();
    };
    refreshRef.current = () => {
      void refresh(true);
    };
    enter.current = check;
    const read = async () => {
      try {
        const saved = desktop
          ? await invoke<Cache | null>("online_cache", { id })
          : null;
        if (disposed || generation !== 0) return;
        if (saved)
          cache = {
            catalog: parseCatalog(saved.catalog),
            checkedAt: saved.checkedAt,
          };
      } catch (error) {
        if (typeof error === "string" && error.startsWith("AUTH:")) {
          if (!disposed && generation === 0) revoked.current(id, error);
          return;
        }
        // 本机缓存损坏时重新获取，未通过校验的值永不展示。
      }
      if (disposed || generation !== 0) return;
      ready = true;
      publish();
      await refresh(forceAfterRead);
    };
    // 关闭开关也会更新设置对象。沿用同一来源的已验证状态，不能把这次操作当成重新进入而立即重试。
    if (
      frame?.settings.current === id &&
      frame.settings.autoRefresh &&
      !settings.autoRefresh &&
      (frame.cache || frame.error || frame.refreshing)
    ) {
      cache = frame.cache;
      ready = true;
      attempted = Date.now();
      publish(false, frame.error);
    } else void read();
    // 焦点恢复不算用户主动进入。即使刚刚下载失败或仅有预览目录，关闭自动刷新后也禁止在此重试。
    if (settings.autoRefresh) window.addEventListener("focus", check);
    return () => {
      disposed = true;
      window.removeEventListener("focus", check);
      refreshRef.current = () => {};
      revoked.current = () => {};
      afterChange.current = () => {};
    };
  }, [settings, source, desktop, client]);
  // 进入在线库只触发过期检查。与手动刷新共用一次真实请求。
  useEffect(() => {
    if (visible) enter.current();
    else passive.current = false;
  }, [visible]);
  // 测试结果只保存一次性编号。原生层在事务内再次核实来源、地址、认证方式和凭据指纹。
  // 即使表单已经卸载、取消先于响应或旧会话延迟返回，也不能写入新配置。
  const test = useRef<{ requestId: string; ticket?: number }>();
  // 中止后可立即重试。旧请求的 finally 不得解除新保存/测试的写锁。
  const operation = useRef(0);
  const release = () => {
    modifying.current = false;
    setBusy(false);
    const resume = afterChange.current;
    afterChange.current = () => {};
    resume();
  };
  const cancelTest = () => {
    const pending = test.current;
    test.current = undefined;
    if (pending && pending.ticket === undefined && modifying.current) {
      operation.current++;
      release();
    }
    if (desktop && pending)
      void invoke("online_cancel_test", { requestId: pending.requestId }).catch(
        () => {},
      );
  };
  useEffect(() => () => cancelTest(), [settings]);
  const change = async <T>(call: () => Promise<T>, reused?: Source) => {
    if (modifying.current) throw Error("正在处理来源，请稍候");
    const epoch = ++operation.current;
    modifying.current = true;
    setBusy(true);
    try {
      return await call();
    } catch (error) {
      // 测试和保存都可能发现系统中原有令牌已失效。试用新令牌失败时继续保留原身份和缓存。
      if (
        reused &&
        reused.auth !== "none" &&
        typeof error === "string" &&
        error.startsWith("AUTH:")
      )
        revoked.current(reused.id, error);
      throw error;
    } finally {
      if (epoch === operation.current) release();
    }
  };
  const write = (
    command: string,
    args: Record<string, unknown>,
    reused?: Source,
    replacedId?: string,
  ) =>
    change(async () => {
      if (!desktop && command !== "online_configure")
        throw Error("请在桌面应用中管理自定义来源");
      const next = desktop
        ? await invoke<Settings>(command, args)
        : ({ ...(settings ?? browserDefaults), ...args } as Settings);
      // 同一地址轮换令牌时来源 ID 不变。只在后端保存成功、发布新快照之前丢弃原账号的查询。
      if (replacedId) views.current.delete(replacedId);
      if (next.current !== settings?.current || replacedId === next.current)
        passive.current = false;
      client.setQueryData(settingsKey, next, { updatedAt: Date.now() });
      return next;
    }, reused);
  const failure = config.error ? onlineError(config.error) : active?.error;
  const opening = useRef(false);
  return {
    settings,
    source,
    views: views.current,
    catalog: active?.cache?.catalog,
    checkedAt: active?.cache?.checkedAt,
    preview: !!active?.cache?.preview,
    loading: config.isPending || !!(settings?.enabled && source && !active),
    busy,
    refreshing: !!active?.refreshing,
    error: failure?.message,
    errorKind: failure?.kind,
    cancelTest,
    refresh: () => {
      if (config.isError) void config.refetch();
      else refreshRef.current();
    },
    configure: async (patch: Update) => {
      await write("online_configure", patch);
    },
    saveSource: (source: Source, token?: string, allowOffline = false) =>
      write(
        "online_save_source",
        { source, token, testTicket: test.current?.ticket, allowOffline },
        token?.trim() ? undefined : source,
        token?.trim() ? source.id : undefined,
      ),
    deleteSource: async (id: string) => {
      await write("online_delete_source", { id });
    },
    testSource: (source: Source, token?: string) =>
      change(
        async () => {
          if (!desktop) throw Error("请在桌面应用中测试连接");
          cancelTest();
          const session = { requestId: crypto.randomUUID() };
          test.current = session;
          try {
            const response = await invoke<Response>("online_test_source", {
              source,
              token,
              ...session,
            });
            if (
              test.current !== session ||
              client.getQueryData(settingsKey) !== settings
            )
              throw Error("STALE:已取消测试。");
            const summary = catalogSummary(checkedCatalog(response.catalog));
            test.current.ticket = response.ticket;
            return summary;
          } catch (error) {
            // 取消和凭据撤销可能同时完成。原生层已撤销的受限缓存须立即从列表移除；
            // 只允许同一份配置、同一凭据的结果进入 change，已切换身份的旧错误直接作废。
            const revokedSaved =
              typeof error === "string" &&
              error.startsWith("AUTH:") &&
              !token?.trim() &&
              client.getQueryData(settingsKey) === settings &&
              settings?.sources.some(
                (s) =>
                  s.id === source.id &&
                  s.url === source.url &&
                  s.auth === source.auth,
              );
            if (test.current !== session && !revokedSaved)
              throw Error("STALE:已取消测试。");
            // 结构不合法的响应也不能留下可供下次保存使用的票据。请求失败时后端已清理。
            if (test.current === session) {
              if (error instanceof Error) cancelTest();
              else test.current = undefined;
            }
            throw error;
          }
        },
        token?.trim() ? undefined : source,
      ),
    open: async (
      kind: "home" | "feedback" | "file" | "pr",
      item?: OnlineItem,
    ) => {
      if (
        !source ||
        opening.current ||
        client.getQueryData(settingsKey) !== settings
      )
        return;
      opening.current = true;
      try {
        if (!desktop) throw Error("请在桌面应用中打开来源");
        await invoke("online_open", {
          id: source.id,
          kind,
          path: item?.path,
          pr: item?.pr,
        });
      } catch (e) {
        toast.error(onlineError(e).message);
      } finally {
        opening.current = false;
      }
    },
  };
}
export type OnlineLibrary = ReturnType<typeof useOnlinePrompts>;
