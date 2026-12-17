/**
 * 工作台与独立列表共用一个窗口级会话。切换连接先丢弃旧代次，异步结果不能跨代回填。
 * @author ahui
 */
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  combinePage,
  mergeTickets,
  reconcile,
  type Page,
  type Results,
  type Ticket,
  type Kind,
} from "../lib/zentao";
import type { Library } from "../lib/prompts";
interface Session {
  account: string;
  name: string;
  server: string;
  generation: number;
}
type Config = Library["integration"];
const ttl = 120000;
export type Sort = "id" | "priority" | "deadline";
const initialView = () => ({
  query: "",
  filter: { project: "", status: "", priority: "" },
  recentOnly: false,
});
const initialViews = () => ({ task: initialView(), bug: initialView() });
const preferenceKey = "agent-tips.zen.view";
/** 只持久化不含站点、账号、工单或搜索内容的视图偏好。存储不可用仅影响下次启动。 */
function preferences() {
  try {
    const p = JSON.parse(localStorage.getItem(preferenceKey) ?? "{}");
    return {
      kind: p?.kind === "bug" ? ("bug" as const) : ("task" as const),
      sort: (p?.sort === "deadline" || p?.sort === "priority"
        ? p.sort
        : "id") as Sort,
    };
  } catch {
    return { kind: "task" as const, sort: "id" as const };
  }
}
export type Zen = ReturnType<typeof useZentao>;
const message = (err: unknown) =>
  typeof err === "string" ? err : "请求失败，请稍后重试";

/** 仅桌面端使用 Rust 访问远端；调试网页不接收真实账号。 */
export async function desktop<T>(
  command: string,
  args?: Record<string, unknown>,
) {
  if (!isTauri()) throw "请在桌面端使用禅道连接";
  return invoke<T>(command, args);
}

/**
 * @param config 仅含非敏感连接偏好及规则。
 * @param detach 身份改变时清除工作台引用和关联预览。
 * @returns 当前会话、已加载页面、选择和显式网络操作。
 */
export function useZentao(config: Config, detach: () => void) {
  const [session, setSession] = useState<Session>();
  const [data, setData] = useState<Results>();
  const [selected, setSelected] = useState<Ticket[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [choices, setChoices] = useState({ task: "", bug: "" });
  const [prefs] = useState(preferences);
  const [kind, setKind] = useState<Kind>(prefs.kind);
  const [sort, setSort] = useState<Sort>(prefs.sort);
  const [views, setViews] = useState(initialViews);
  const [showSelected, setShowSelected] = useState(false);
  const [recent, setRecent] = useState<Ticket[]>([]);
  const [supplement, setSupplement] = useState("");
  const [approved, setApproved] = useState("");
  const [connecting, setConnecting] = useState(false);
  const lastEnter = useRef(0);
  // 滚动不进入 React 状态，避免每个滚动帧重排工单和编辑区。
  const scrolls = useRef({ task: 0, bug: 0 });
  const updateView = (patch: Partial<ReturnType<typeof initialView>>) => {
    scrolls.current[kind] = 0;
    setViews((old) => ({ ...old, [kind]: { ...old[kind], ...patch } }));
  };
  useEffect(() => {
    if (!config.enabled) return;
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ kind, sort }));
    } catch {
      /* 隐私模式仍可在当前会话使用。 */
    }
  }, [config.enabled, kind, sort]);
  const clearSelection = () => {
    setSelected([]);
    setApproved("");
    setShowSelected(false);
    setSupplement("");
    setChoices({ task: "", bug: "" });
  };
  const serial = useRef(0),
    loading = useRef(false);
  const restoreAttempted = useRef("");
  // 一次主动使用只允许一次自动更新。窗口闲置、隐藏或失败时不连续请求。
  const armed = useRef(false);
  const reset = () => {
    armed.current = false;
    serial.current++;
    loading.current = false;
    setBusy(false);
    setSession(undefined);
    setError("");
    setData(undefined);
    clearSelection();
    setRecent([]);
    scrolls.current = { task: 0, bug: 0 };
    setViews(initialViews());
    lastEnter.current = 0;
    setConnecting(false);
    setExpired(false);
    detach();
  };
  const logout = async () => {
    reset();
    if (isTauri()) await desktop("zen_logout");
  };
  const login = async (input: {
    account: string;
    password: string;
    allow_http: boolean;
    restore: boolean;
  }) => {
    reset();
    const epoch = serial.current;
    setConnecting(true);
    try {
      const user = await desktop<Session>("zen_login", {
        input: { ...input, remember: config.remember, server: config.server },
      });
      if (epoch === serial.current) setSession(user);
    } catch (e) {
      if (epoch === serial.current) setError(message(e));
      throw e;
    } finally {
      if (epoch === serial.current) setConnecting(false);
    }
  };
  // 用户首次登录 HTTP 时已确认风险并选择记住登录，启动时沿用已保存令牌。
  useEffect(() => {
    const server = config.server.trim();
    if (
      !config.enabled ||
      !config.remember ||
      session ||
      !/^https?:\/\//i.test(server) ||
      restoreAttempted.current === server ||
      !isTauri()
    )
      return;
    restoreAttempted.current = server;
    void login({
      account: "",
      password: "",
      allow_http: false,
      restore: true,
    }).catch(() => {
      // login 已将可读错误写入状态。恢复失败不自动重试或再次发送凭据。
    });
  }, [config.enabled, config.remember, config.server, session]);
  const load = async (action: "enter" | "refresh" | "more" | "auto") => {
    if (!session || !config.enabled || loading.current) return;
    // 失败后由用户显式重试，防止开关弹层或窗口聚焦时反复请求。
    if ((action === "enter" || action === "auto") && error) return;
    armed.current = action !== "auto";
    if (
      action === "more" &&
      (!data ||
        expired ||
        error ||
        (data.tasks.length >= data.task_total &&
          data.bugs.length >= data.bug_total))
    )
      return;
    if (action === "enter" && Date.now() - lastEnter.current < 600 && data)
      return;
    if (
      action === "enter" &&
      !error &&
      config.cache &&
      data &&
      Date.now() - data.time < ttl
    )
      return;
    const epoch = serial.current;
    const page = action === "more" && data ? data.page + 1 : 1;
    // 自动刷新一次取回已浏览范围，避免重刷首屏后把后续页的关联误判为未核实。
    const pages = action === "auto" && data ? Math.min(data.page, 100) : 1;
    lastEnter.current = Date.now();
    loading.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await desktop<Page>("zen_list", {
        generation: session.generation,
        page,
        ...(pages > 1 ? { pages } : {}),
      });
      if (epoch !== serial.current) return;
      const next = combinePage(data, result, page);
      if (pages > 1) next.page = pages;
      setData(next);
      setExpired(Date.now() - next.time >= ttl);
      setSelected((items) => reconcile(items, next));
      setRecent((items) => reconcile(items, next));
    } catch (e) {
      if (epoch !== serial.current) return;
      const msg = message(e);
      if (msg.includes("禅道登录已过期")) reset();
      else if (!config.cache || msg.includes("权限")) setData(undefined);
      setError(msg);
    } finally {
      if (epoch === serial.current) {
        loading.current = false;
        setBusy(false);
      }
    }
  };
  // 到期、恢复窗口和首次交互共用同一把请求锁。当前缓存失效后，隐身或空闲窗口等用户回来再核实。
  useEffect(() => {
    if (!config.enabled || !session || error || !data || busy) return;
    const due = data.time + ttl;
    const refresh = () => {
      if (document.hidden || !armed.current || Date.now() < due) return;
      setExpired(true);
      void load("auto");
    };
    const activity = () => {
      if (document.hidden) return;
      armed.current = true;
      refresh();
    };
    const timer = setTimeout(refresh, Math.max(0, due - Date.now()));
    const events = ["focus", "pointerdown", "keydown", "wheel"] as const;
    for (const event of events)
      window.addEventListener(event, activity, { passive: true });
    document.addEventListener("visibilitychange", activity);
    return () => {
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, activity);
      document.removeEventListener("visibilitychange", activity);
    };
  }, [config.enabled, config.cache, session, error, data, busy]);
  const epoch = serial.current;
  const rememberUsed = (items: Ticket[]) => {
    if (epoch !== serial.current || !session) return;
    const used = items.map(({ note: _, ...t }) => t);
    setRecent((old) =>
      mergeTickets(
        used,
        old.filter((t) => !used.some((x) => x.link === t.link)),
      ).slice(0, 12),
    );
  };
  return {
    views,
    scrolls,
    updateView,
    sort,
    setSort,
    showSelected,
    setShowSelected,
    connecting,
    clearSelection,
    recent,
    rememberUsed,
    supplement,
    setSupplement,
    approved,
    setApproved,
    session,
    login,
    logout,
    load,
    busy,
    error,
    data,
    selected,
    setSelected: (items: Ticket[]) => {
      if (items.length) setSelected(items);
      else clearSelection();
    },
    expired,
    choices,
    setChoices,
    kind,
    setKind,
  };
}
