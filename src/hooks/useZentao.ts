/**
 * 工作台与独立列表共用一个窗口级会话。切换连接先丢弃旧代次，异步结果不能跨代回填。
 * @author ahui
 */
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  combinePage,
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
  binding?: string;
  warning?: string;
}
type Config = Library["integration"];
/** 当前窗口内尚未完成的设置步骤。只保留重试所需的偏好或失败标识，不携带口令、不持久化、不自动重试。 */
type ConnectionIssue =
  | { kind: "save"; patch: Pick<Config, "server" | "remember" | "binding"> }
  | { kind: "forget"; preference: boolean; credentials: boolean };
const ttl = 120000;
export type Sort = "id" | "priority" | "deadline";
const initialView = () => ({
  query: "",
  filter: { project: "", status: "", priority: "" },
});
const initialViews = () => ({ task: initialView(), bug: initialView() });
export const zenViewKey = "agent-tips.zen.view";
/** 只持久化不含站点、账号、工单或搜索内容的视图偏好。存储不可用仅影响下次启动。 */
function preferences() {
  try {
    const p = JSON.parse(localStorage.getItem(zenViewKey) ?? "{}");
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
  // 连接表单随设置页卸载，部分成功的补救入口仍须在同一窗口再次进入时可用。
  const [connectionIssue, setConnectionIssue] = useState<ConnectionIssue>();
  const [data, setData] = useState<Results>();
  const [selected, setSelected] = useState<Ticket[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  // 到期重验只是暂时忙碌。明确拒绝访问或登录过期后，重试期间也不得再显示旧的远端内容。
  const [restricted, setRestricted] = useState(false);
  const [restored, setRestored] = useState(false);
  const [choices, setChoices] = useState({ task: "", bug: "" });
  const [prefs] = useState(preferences);
  const [kind, setKind] = useState<Kind>(prefs.kind);
  const [sort, setSort] = useState<Sort>(prefs.sort);
  const [views, setViews] = useState(initialViews);
  const [showSelected, setShowSelected] = useState(false);
  // 只在新增异常或异常内容变化时提示一次。编辑备注和同一轮重验不反复顶开已收起的列表。
  const previousWarnings = useRef(new Set<string>());
  useEffect(() => {
    const next = new Set(
      selected
        .filter((t) => t.warning)
        .map((t) =>
          JSON.stringify([t.link, t.kind, t.id, t.warning, t.title, t.status]),
        ),
    );
    if (
      !restricted &&
      [...next].some((key) => !previousWarnings.current.has(key))
    )
      setShowSelected(true);
    previousWarnings.current = next;
  }, [selected, restricted]);
  const [supplement, setSupplement] = useState("");
  // 只记住确实套用过的本批说明。单条动作、仅关联和独立复制都不能替用户确认这段填写。
  const appliedSupplement = useRef("");
  const browsedPages = useRef(1);
  const [approved, setApproved] = useState("");
  const [connecting, setConnecting] = useState(false);
  const connectingLock = useRef(false);
  const loginSerial = useRef(0);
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
      localStorage.setItem(zenViewKey, JSON.stringify({ kind, sort }));
    } catch {
      /* 隐私模式仍可在当前会话使用。 */
    }
  }, [config.enabled, kind, sort]);
  const clearSelection = () => {
    setSelected([]);
    setApproved("");
    setShowSelected(false);
    setSupplement("");
    appliedSupplement.current = "";
    setChoices({ task: "", bug: "" });
  };
  const serial = useRef(0),
    loading = useRef(false);
  const restoreAttempted = useRef("");
  // 一次主动使用只允许一次自动更新。窗口闲置、隐藏或失败时不连续请求。
  const armed = useRef(false);
  // 新身份不沿用上个账号的关键字、筛选、滚动、错误或已浏览页数。
  const resetViews = () => {
    browsedPages.current = 1;
    scrolls.current = { task: 0, bug: 0 };
    setViews(initialViews());
  };
  const reset = () => {
    loginSerial.current++;
    connectingLock.current = false;
    armed.current = false;
    serial.current++;
    loading.current = false;
    setBusy(false);
    setSession(undefined);
    setError("");
    setData(undefined);
    clearSelection();
    resetViews();
    lastEnter.current = 0;
    setConnecting(false);
    setExpired(false);
    setRestricted(false);
    setRestored(false);
    detach();
  };
  const logout = async (preserveCredentials = false) => {
    // 阻止退出后因 session 清空而再次触发同地址启动恢复。
    restoreAttempted.current = config.server.trim();
    reset();
    // 已结束的会话不能再补写绑定。只退出会话时，未完成的关闭记忆操作仍由用户决定何时重试。
    setConnectionIssue((issue) =>
      issue?.kind === "forget" ? issue : undefined,
    );
    if (isTauri()) {
      await desktop(preserveCredentials ? "zen_sign_out" : "zen_logout");
      if (!preserveCredentials)
        setConnectionIssue((issue) =>
          issue?.kind === "forget" && issue.preference
            ? { ...issue, credentials: false }
            : undefined,
        );
    }
  };
  const login = async (input: {
    account: string;
    password: string;
    allow_http: boolean;
    allow_http_restore?: boolean;
    binding?: string;
    remember?: boolean;
    restore: boolean;
    server?: string;
  }) => {
    if (connectingLock.current) throw "登录正在进行";
    connectingLock.current = true;
    const epoch = ++loginSerial.current;
    setConnecting(true);
    try {
      const user = await desktop<Session>("zen_login", {
        input: {
          ...input,
          server: input.server ?? config.server,
          remember: input.remember ?? config.remember,
        },
      });
      if (epoch === loginSerial.current) {
        const sameIdentity =
          !!session &&
          session.account === user.account &&
          session.server === user.server;
        serial.current++;
        loading.current = false;
        setBusy(false);
        if (!sameIdentity) {
          resetViews();
          clearSelection();
          setData(undefined);
          detach();
        }
        setError("");
        setExpired(false);
        setRestored(input.restore);
        restoreAttempted.current = (input.server ?? config.server).trim();
        // 新认证已决定系统凭据的处理方式，不能让上次账号的清理动作作用于新绑定。
        setConnectionIssue(undefined);
        setSession(user);
        // 手动登录由表单汇总地址和系统凭据的保存结果，避免同时报成功和失败。
        if (input.restore && user.warning) toast.warning(user.warning);
        return user;
      }
      throw "登录已取消";
    } finally {
      if (epoch === loginSerial.current) {
        connectingLock.current = false;
        setConnecting(false);
      }
    }
  };
  // 启动时不在页面合成 HTTP 授权，原生端只使用相同站点与账号对应的凭据记录。
  // 原生端只重试只读校验。页面不重放整笔登录，否则可能重复提交密码。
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
    let cancelled = false;
    // 严格模式会同步清理并重挂载 Effect。等本次挂载确定后再占用恢复机会。
    queueMicrotask(() => {
      if (
        cancelled ||
        connectingLock.current ||
        restoreAttempted.current === server
      )
        return;
      restoreAttempted.current = server;
      const pending = login({
        account: "",
        password: "",
        allow_http: false,
        binding: config.binding,
        restore: true,
        server,
      });
      const epoch = loginSerial.current;
      void pending.catch((failure) => {
        if (cancelled || epoch !== loginSerial.current) return;
        const reason = message(failure);
        setError(reason);
        toast.error(reason);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [config.enabled, config.remember, config.server, config.binding, session]);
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
    // 手动、自动和失败重试都按已浏览范围一次核实。禁用缓存时失败可能清空 data，
    // 页数只在身份变更或实际重读后调整，不逐页重放请求。
    const pages = action === "more" ? 1 : Math.min(browsedPages.current, 100);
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
      browsedPages.current = next.page;
      setData(next);
      setRestricted(false);
      setExpired(Date.now() - next.time >= ttl);
      setSelected((items) => reconcile(items, next));
    } catch (e) {
      if (epoch !== serial.current) return;
      const msg = message(e);
      const denied = msg.includes("禅道登录已过期") || msg.includes("权限");
      if (denied) {
        setRestricted(true);
        setExpired(true);
      }
      if (denied || !config.cache) setData(undefined);
      setError(msg);
      // 列表仍保留失效原因，避免短暂提示消失后误用旧工单。
      toast.error(msg);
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
    supplement,
    setSupplement,
    appliedSupplement,
    approved,
    setApproved,
    session,
    connectionIssue,
    setConnectionIssue,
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
    restricted,
    restored,
    choices,
    setChoices,
    kind,
    setKind,
  };
}
