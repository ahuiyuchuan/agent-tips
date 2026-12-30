/**
 * 主窗口持有唯一的本机备份调度器。数据页只在可见时读取目录和列表，
 * 恢复、重置及个人传输与本机备份共用工作台的同步写锁和退出保护。
 * @author ahui
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { pendingEditors } from "./useUnsaved";
import {
  defaultPolicy,
  describeSnapshot,
  loadBackupPolicy,
  saveBackupPolicy,
  loadSchedule,
  saveSchedule,
  pendingCleanup,
  saveCleanupFlag,
  type BackupSchedule,
  type BackupEntry,
  type BackupPolicy,
} from "../lib/backups";
import { librarySchema, type Library } from "../lib/prompts";
import { checkedSession, type ResetSession } from "../lib/reset";

export type { BackupEntry };
export const backupListKey = ["local-backups"];
const receiptKey = "agent-tips.local-backup.restored";
const quarterHour = 15 * 60 * 1000;

interface Workspace {
  /** 只接受工作台已保存的原始快照，临时提示词不能进入定期备份。 */
  data: Library;
  revision: number;
  lock: MutableRefObject<boolean>;
  transferLock: MutableRefObject<boolean>;
  blocked: boolean;
  setBusy: (busy: boolean) => void;
  /** 仅用户确认恢复后创建保护副本时读取，定期和即时备份都不调用。 */
  session: () => ResetSession;
  online?: { enabled: boolean; autoRefresh: boolean };
  signedIn: boolean;
  previewPersonal: (raw: string, reread: () => Promise<string>) => void;
}
interface Created {
  id: string | null;
  warning: string | null;
}
export type RestorePlan = ReturnType<typeof describeSnapshot> & {
  digest: string;
  /** 仅在本次确认期间持有原配置引用，切换来源或重载设置后禁止沿用预览。 */
  online: Workspace["online"];
  signedIn: boolean;
  legacy: boolean;
  id: string;
  revision: number;
};

/** 首次打开时库可能尚未写入。只在此时补交已验证的默认内容，不传入会话数据。 */
async function create({ revision, data }: Workspace, policy?: BackupPolicy) {
  try {
    return await invoke<Created>("backup_create", {
      revision,
      before:
        revision === 0 ? JSON.stringify(librarySchema.parse(data)) : undefined,
      policy,
    });
  } catch (error) {
    // 只接受原生端提供的简短说明与分类。未知异常按持续错误处理。
    if (
      error &&
      typeof error === "object" &&
      "message" in error &&
      typeof error.message === "string" &&
      "retryable" in error
    )
      throw Object.assign(Error(error.message), {
        retryable: error.retryable === true,
      });
    throw error;
  }
}

/**
 * @param workspace 当前工作台和关闭保护的原始引用。异步回调始终读取最后提交的一次渲染。
 * @returns 列表失效入口、当前设备的备份偏好和手动操作。手动操作遇忙或失败时拒绝，
 * 自动备份失败则在设置页保留提示，每次启动至多主动提醒一次。
 */
export function useBackupManager(workspace: Workspace) {
  const client = useQueryClient();
  const desktop = isTauri();
  const [preferences, setPreferences] = useState(loadBackupPolicy);
  const [initialSchedule] = useState(() => loadSchedule(preferences.policy));
  const schedule = useRef<BackupSchedule | undefined>(initialSchedule);
  const deferred = useRef<(() => void) | undefined>();
  const [warning, setWarning] = useState(
    initialSchedule?.stage
      ? "上次自动备份未完成，可立即备份或等待下次检查。"
      : "",
  );
  const rememberSchedule = useCallback((item?: BackupSchedule) => {
    schedule.current = item;
    saveSchedule(item);
  }, []);
  const announced = useRef(false);
  const cleanupAnnounced = useRef(false);
  const [cleanup, setCleanup] = useState(() =>
    pendingCleanup() ? "上次自动备份已创建，旧副本清理情况待核对。" : "",
  );
  const cleanupGeneration = useRef(0);
  const recordCleanup = useCallback((message: string) => {
    cleanupGeneration.current++;
    saveCleanupFlag(!!message);
    setCleanup(message);
  }, []);
  const current = useRef(workspace);
  const active = useRef(false);
  const reloading = useRef(false);
  const { policy } = preferences;
  useLayoutEffect(() => {
    current.current = workspace;
  });
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    try {
      // 恢复成功后的单次反馈仅保存布尔信号，路径及业务正文不驻留浏览器存储。
      if (sessionStorage.getItem(receiptKey)) {
        sessionStorage.removeItem(receiptKey);
        toast.success(
          "本机备份已恢复，恢复前的安全副本已保留。请重新核对在线来源和禅道登录。",
          { duration: 6000 },
        );
      }
    } catch {
      // 会话存储不可用不影响数据库状态。
    }
  }, []);

  const refresh = useCallback(() => {
    const filter = { queryKey: backupListKey, exact: true };
    const listing = client.getQueryState(backupListKey);
    // 写入后必须读取新目录。首次加载尚无缓存时，失效通知会与提交前的首读合并。
    // 只让旧查询结果失效，不取消已交给系统的操作。已有列表沿用查询库的后台刷新和旧行保留规则。
    if (listing?.fetchStatus === "fetching" && listing.data === undefined)
      void client.cancelQueries(filter);
    void client.invalidateQueries(filter);
  }, [client]);
  const exclusive = useCallback(
    async <T>(action: (context: Workspace) => Promise<T>) => {
      const context = current.current;
      if (
        !active.current ||
        !desktop ||
        context.blocked ||
        context.lock.current ||
        context.transferLock.current
      )
        throw Error("正在处理数据或连接，请稍后重试。");
      context.lock.current = true;
      context.setBusy(true);
      try {
        return await action(context);
      } finally {
        // 双库恢复后，旧页面在重载前不能再提交保存或触发定时任务。
        if (!reloading.current) {
          context.lock.current = false;
          if (active.current) context.setBusy(false);
        }
      }
    },
    [desktop],
  );

  // 复查与实际删除分开。文件锁由原生端串行持有，过期的检查结果不能撤掉新一轮警告。
  const checkCleanup = useCallback(async () => {
    const generation = ++cleanupGeneration.current;
    try {
      const problem = await invoke<string | null>("backup_check_cleanup", {
        policy: policy.enabledAt ? policy : null,
      });
      if (!active.current || generation !== cleanupGeneration.current) return;
      recordCleanup(problem ?? "");
      refresh();
    } catch {
      if (active.current && generation === cleanupGeneration.current)
        recordCleanup(
          "暂时无法核对清理情况。请检查备份目录和权限，再重新检查。",
        );
    }
  }, [policy, recordCleanup, refresh]);
  useEffect(() => {
    // 仅在有待核对标记的重启或策略变更后检查一次。普通刷新不反复扫描历史库正文。
    let cancelled = false;
    if (desktop && pendingCleanup())
      queueMicrotask(() => {
        if (active.current && !cancelled) void checkCleanup();
      });
    return () => {
      cancelled = true;
      cleanupGeneration.current++;
    };
  }, [desktop, checkCleanup]);

  const changePolicy = useCallback(
    (next: BackupPolicy) => {
      if (
        current.current.lock.current ||
        current.current.transferLock.current ||
        !saveBackupPolicy(next)
      ) {
        setPreferences((old) => ({
          ...old,
          error: "自动备份设置未保存。请稍后重试，或检查本机存储是否可写。",
        }));
        return false;
      }
      if (
        schedule.current &&
        (next.enabledAt !== schedule.current.enabledAt ||
          next.hours !== schedule.current.hours)
      ) {
        rememberSchedule();
        setWarning("");
      }
      if (!next.enabledAt) setWarning("");
      setPreferences({ policy: next, error: "" });
      return true;
    },
    [rememberSchedule],
  );
  const resetPolicy = () => {
    // 仅由已经持有写锁的恢复操作调用。清除失败也先停掉本次运行中的任务，再由调用方明确反馈。
    const saved = saveBackupPolicy();
    rememberSchedule();
    setPreferences({
      policy: defaultPolicy,
      error: saved
        ? ""
        : "自动备份已暂停，但无法清除原设置。重启前请检查本机存储。",
    });
    setWarning("");
    return saved;
  };

  useEffect(() => {
    if (!desktop || !policy.enabledAt) return;
    const { enabledAt, hours } = policy;
    const period = hours * 3600000;
    // 配合原有 15 分钟心跳，三次额外尝试后返回正常周期，不补跑休眠期间错过的次数。
    const delays = [
      period,
      quarterHour,
      4 * quarterHour,
      12 * quarterHour,
      period,
    ];
    let cancelled = false;
    let lastCheck = 0;
    let nextCheck = 0;
    const check = async () => {
      if (cancelled) return;
      const now = Date.now();
      const pending = schedule.current;
      const context = current.current;
      const rollback =
        now < enabledAt || (pending && now < pending.at) || now < lastCheck;
      if (
        !rollback &&
        (now - enabledAt < period ||
          now < nextCheck ||
          (pending && now - pending.at < delays[pending.stage]))
      )
        return;
      // 界面是否打开与库内数据无关。仅实际写入、传输、连接切换及退出保护需要等待。
      if (
        context.lock.current ||
        context.transferLock.current ||
        context.blocked
      ) {
        deferred.current = check;
        return;
      }
      deferred.current = undefined;
      if (rollback) {
        // 回拨后重新起算，避免未来的失败时间无限推迟，也避免把最近的副本重复写一遍。
        lastCheck = now;
        nextCheck = now + period;
        changePolicy({ ...policy, enabledAt: now });
        return;
      }
      lastCheck = now;
      nextCheck = now + quarterHour;
      try {
        const result = await exclusive((ctx) => create(ctx, policy));
        if (cancelled) return;
        if (pending) rememberSchedule();
        if (result.id) {
          nextCheck = Date.now() + period;
          refresh();
        }
        setWarning("");
        if (result.warning) {
          recordCleanup(result.warning);
          if (!cleanupAnnounced.current) {
            cleanupAnnounced.current = true;
            toast.warning(
              "新自动备份已创建，旧副本清理未完成。请在「设置 → 数据」中检查。",
            );
          }
        } else if (result.id && pendingCleanup()) {
          void checkCleanup();
        }
      } catch (error) {
        if (cancelled) return;
        const retryable =
          error instanceof Error &&
          "retryable" in error &&
          error.retryable === true;
        const previous = pending?.stage ?? 0;
        // 阶段 4 已等满正常周期，本轮临时错误可以重新使用三次额度。
        const stage = retryable ? (previous === 4 ? 1 : previous + 1) : 4;
        rememberSchedule({ enabledAt, hours, at: now, stage });
        const detail =
          typeof error === "string"
            ? error
            : error instanceof Error && "retryable" in error
              ? error.message
              : "请检查备份目录权限和磁盘空间。";
        setWarning(
          "自动备份未完成。" +
            detail.replace(/。?$/, "。") +
            (stage < 4 ? "稍后自动重试。" : "请处理后点击「立即备份」。"),
        );
        if (!announced.current) {
          announced.current = true;
          toast.warning("自动备份未完成，请在「设置 → 数据」中检查。");
        }
      }
    };
    queueMicrotask(() => void check());
    const timer = window.setInterval(check, quarterHour);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      cancelled = true;
      deferred.current = undefined;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [
    changePolicy,
    desktop,
    exclusive,
    policy,
    refresh,
    rememberSchedule,
    recordCleanup,
    checkCleanup,
  ]);

  // 写锁和传输锁随工作台忙碌状态一起释放，只在错过一次到期检查后补查，不随编辑重复访问磁盘。
  useEffect(() => {
    const context = current.current;
    if (
      deferred.current &&
      !context.blocked &&
      !context.lock.current &&
      !context.transferLock.current
    ) {
      const check = deferred.current;
      deferred.current = undefined;
      check();
    }
  });

  const inspect = (entry: BackupEntry) =>
    exclusive(async ({ revision, previewPersonal, online, data, signedIn }) => {
      const { content, digest, legacy, autoRefresh } = await invoke<{
        autoRefresh: boolean | null;
        content: string;
        digest: string;
        legacy: boolean;
      }>("backup_inspect", { id: entry.id });
      if (!active.current) return;
      if (entry.kind === "safety") {
        previewPersonal(content, async () => {
          const fresh = await invoke<{ content: string }>("backup_inspect", {
            id: entry.id,
          });
          return fresh.content;
        });
        return;
      }
      if (!online || typeof autoRefresh !== "boolean")
        throw Error("无法核对在线库设置，请重新加载后再恢复。");
      return {
        id: entry.id,
        revision,
        digest,
        legacy,
        online,
        signedIn,
        ...describeSnapshot(content, { data, online, autoRefresh, signedIn }),
      };
    });
  const restore = (plan: RestorePlan) =>
    exclusive(async ({ data, revision, session, online, signedIn }) => {
      if (
        pendingEditors().length ||
        plan.revision !== revision ||
        plan.online !== online ||
        plan.signedIn !== signedIn
      )
        throw Error("本机内容已变化或仍有未保存的编辑，请先保存并重新核对。");
      const snapshot = checkedSession(session());
      await invoke("backup_restore", {
        id: plan.id,
        digest: plan.digest,
        revision,
        before: JSON.stringify(librarySchema.parse(data)),
        session: snapshot,
      });
      // 原生提交完成后重新初始化整个业务会话，丢弃旧请求、旧令牌、撤销记录和缓存引用。
      reloading.current = true;
      try {
        sessionStorage.setItem(receiptKey, "1");
      } catch {
        toast.success("已恢复，正在重新加载。恢复前的安全副本已保留。");
      }
      window.location.reload();
    });
  return {
    desktop,
    policy,
    warning,
    cleanup,
    recheck: () => exclusive(checkCleanup),
    policyError: preferences.error,
    refresh,
    resetPolicy,
    changePolicy,
    inspect,
    restore,
    createNow: () =>
      exclusive(async (context) => {
        const result = await create(context);
        // 手动成功也覆盖本轮需求。即使退出再启动，也不紧跟着补一份自动副本。
        if (policy.enabledAt)
          rememberSchedule({
            enabledAt: policy.enabledAt,
            hours: policy.hours,
            at: Date.now(),
            stage: 0,
          });
        if (active.current) setWarning("");
        refresh();
        return result;
      }),
    rename: (id: string, name: string) =>
      exclusive(async () => {
        await invoke("backup_rename", { id, name }).finally(refresh);
      }),
    remove: (id: string) =>
      exclusive(async () => {
        await invoke("backup_delete", { id }).finally(refresh);
      }),
  };
}
export type BackupManager = ReturnType<typeof useBackupManager>;
