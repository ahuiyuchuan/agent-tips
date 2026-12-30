/**
 * 数据设置里的目录入口和本机副本。列表只缓存必要的元数据，预览个人副本继续走个人恢复面板。
 * @author ahui
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  X,
  TriangleAlert,
  Copy,
  Download,
  FolderOpen,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  backupListKey,
  type BackupManager,
  type RestorePlan,
} from "../../hooks/useBackupManager";
import { PrivacyChanges } from "../transfer/PrivacyChanges";
import { useUnsaved } from "../../hooks/useUnsaved";
import {
  backupNameProblem,
  capacities,
  counts,
  formatBytes,
  intervals,
  retentionNotice,
  type BackupEntry,
  type BackupPolicy,
} from "../../lib/backups";
import { writeClipboardText } from "../../lib/clipboard";
import { FieldLabel, Modal } from "../ui";
import { revealConfirmError } from "../ui/scroll";
import { useListFocus } from "../../hooks/useRowAnchor";
import { rowLabels } from "../ui/row-labels";
import { guardLayerEscape } from "../ui/menu-keys";
import { HelpTip } from "../ui/HelpTip";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { Select } from "../ui/select";
import { Switch } from "../ui/switch";
import "../../styles/backups.css";

type Folder = "data" | "backups";
const locations = { data: "数据目录", backups: "备份目录" } as const;

// 打开位置只提交用途与受控 ID，不接受展示路径；系统尚未完成派发时同一目标只打开一次。
const opening = new Map<string, Promise<void>>();
function reveal(target: Folder | "entry", id?: string) {
  const key = target === "entry" ? "entry:" + id : target;
  const pending = opening.get(key);
  if (pending) return pending;
  const request = invoke<void>("backup_open", { target, id }).finally(() =>
    opening.delete(key),
  );
  opening.set(key, request);
  return request;
}

function openFailure(reason: unknown) {
  return typeof reason === "string"
    ? reason
    : "无法打开所在位置，请检查目录和访问权限。";
}

/** 路径使用可展开按钮，避免悬浮摘要自动展示本机隐私信息，复制失败仍可手动选择。 */
export function BackupStorageSection({ manager }: { manager: BackupManager }) {
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ["backup-locations"],
    queryFn: () => invoke<Record<Folder, string>>("backup_locations"),
    enabled: manager.desktop,
    networkMode: "always",
    gcTime: 0,
  });
  const [expanded, setExpanded] = useState<Folder>();
  const [issue, setIssue] = useState<{ folder: Folder; message: string }>();
  const [copying, setCopying] = useState(false);
  const copyLock = useRef(false);
  // 切换展开位置后不再因较早的剪贴板失败展开上一条私有路径。
  const interaction = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      interaction.current++;
    };
  }, []);
  if (!manager.desktop) return null;
  const open = async (folder: Folder) => {
    const attempt = ++interaction.current;
    setIssue(undefined);
    try {
      await reveal(folder);
    } catch (reason) {
      if (mounted.current && attempt === interaction.current)
        setIssue({ folder, message: openFailure(reason) });
    }
  };
  const copy = async (folder: Folder) => {
    if (!data || copyLock.current) return;
    copyLock.current = true;
    setCopying(true);
    setIssue(undefined);
    const attempt = ++interaction.current;
    try {
      await writeClipboardText(
        data[folder],
        () => mounted.current && attempt === interaction.current,
      );
      if (mounted.current && attempt === interaction.current)
        toast.success("已复制" + locations[folder] + "路径");
    } catch {
      if (!mounted.current || attempt !== interaction.current) return;
      setExpanded(folder);
      setIssue({ folder, message: "无法写入剪贴板，请手动选择路径复制。" });
    } finally {
      copyLock.current = false;
      if (mounted.current) setCopying(false);
    }
  };
  return (
    <section className="settings-card" aria-label="本机存储位置">
      {error ? (
        <div className="setting-row">
          <p className="danger grow" role="alert">
            本机目录读取失败，请检查访问权限。
          </p>
          <button
            className="btn"
            aria-busy={isFetching}
            disabled={isFetching}
            onClick={() => void refetch({ cancelRefetch: false })}
          >
            重新读取
          </button>
        </div>
      ) : !data ? (
        <p className="muted">正在读取本机目录…</p>
      ) : (
        (Object.keys(locations) as Folder[]).map((folder) => {
          const title = locations[folder];
          const show = expanded === folder;
          return (
            <div className="setting-row" key={folder}>
              <div className="grow">
                <strong>{title}</strong>
                <HoverTip content={show ? "收起路径" : "展开完整路径"}>
                  <button
                    className={
                      "backup-path muted text-caption " +
                      (show ? "break-all" : "truncate")
                    }
                    aria-expanded={show}
                    onClick={(event) => {
                      if (!window.getSelection()?.isCollapsed && event.detail)
                        return;
                      interaction.current++;
                      setExpanded(show ? undefined : folder);
                    }}
                  >
                    {data[folder]}
                  </button>
                </HoverTip>
                {issue?.folder === folder && (
                  <p className="danger text-caption" role="alert">
                    {issue.message}
                  </p>
                )}
              </div>
              <div className="flex gap-1 shrink-0">
                <IconButton
                  title={"复制" + title + "路径"}
                  disabled={copying}
                  disabledHint="正在复制路径"
                  onClick={() => void copy(folder)}
                >
                  <Copy />
                </IconButton>
                <IconButton
                  title={"打开" + title}
                  onClick={() => void open(folder)}
                >
                  <FolderOpen />
                </IconButton>
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}

const kindLabel = {
  auto: "定期自动",
  manual: "即时备份",
  reset: "重置前副本",
  restore: "恢复前副本",
  safety: "个人恢复前副本",
};
// 同一天可能有多次恢复或备份。生成便于区分、可直接编辑的本机时间，避开 Windows 文件名保留字符。
function displayName(entry: BackupEntry) {
  if (entry.name !== entry.id) return entry.name;
  const date = new Date(entry.createdAt)
    .toLocaleString("zh-CN", { hour12: false })
    .replace(/[/:]/g, "-");
  return kindLabel[entry.kind] + " · " + date;
}
const actions = {
  create: ["创建本机安全备份？", "确认备份"],
  remove: ["删除这份备份？", "确认删除"],
  restore: ["恢复本机备份？", "备份并恢复"],
  policy: ["更改自动清理范围？", "确认更改"],
};
type Action =
  | { kind: "create" }
  | { kind: "remove"; entry: BackupEntry }
  | { kind: "restore"; entry: BackupEntry; plan: RestorePlan }
  | { kind: "policy"; next: BackupPolicy };

/** 破坏性操作必须给出当前对象、范围与安全退路。重试沿用同一份已校验摘要。 */
function BackupDialog({
  manager,
  action,
  close,
  busy,
}: {
  manager: BackupManager;
  action: Action;
  close: (result?: { created?: string }) => void;
  busy: boolean;
}) {
  const [error, setError] = useState("");
  const entry = "entry" in action ? action.entry : undefined;
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const [title, submit] = actions[action.kind];
  const apply = async () => {
    if (lock.current || busy) return;
    lock.current = true;
    setSaving(true);
    setError("");
    let created: string | undefined;
    try {
      switch (action.kind) {
        case "create": {
          const result = await manager.createNow();
          if (!result.id) throw Error("未能创建新备份，请刷新列表后重试。");
          created = result.id;
          if (result.warning) toast.warning(result.warning);
          break;
        }
        case "remove":
          await manager.remove(action.entry.id);
          break;
        case "restore":
          await manager.restore(action.plan);
          return;
        case "policy":
          if (!manager.changePolicy(action.next))
            throw Error("无法保存清理设置，请检查本机存储。");
      }
      close({ created });
    } catch (reason) {
      const message =
        typeof reason === "string"
          ? reason
          : reason instanceof Error && reason.name === "Error"
            ? reason.message
            : "操作未完成，请检查备份和磁盘空间。";
      setError(message);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal
      confirmation={
        action.kind === "remove" || action.kind === "restore"
          ? "danger"
          : "info"
      }
      title={title}
      locked={saving}
      close={() => close()}
      dismissOnOutsideClick={false}
    >
      <div className="scroll reset-impact" aria-busy={saving}>
        {entry && (
          <p>
            <strong>{displayName(entry)}</strong> · {kindLabel[entry.kind]} ·{" "}
            {new Date(entry.createdAt).toLocaleString("zh-CN")} ·{" "}
            {formatBytes(entry.bytes)}
          </p>
        )}
        {action.kind === "create" && (
          <>
            <p>
              备份已保存的提示词库、组合、规则、历史、草稿、来源配置与缓存。未保存的工作台输入和本次会话的临时草稿不会写入。
            </p>
            <p>
              备份可能含明文需求、工单和内部路径。私有缓存保持加密，系统凭据不写入备份。请妥善保管。
            </p>
          </>
        )}
        {action.kind === "remove" && (
          <p>
            这份
            {entry?.kind === "safety"
              ? "个人 JSON 安全副本"
              : "本机备份及其附属文件"}
            将被永久删除，无法撤销。不会影响当前数据或其他备份。
          </p>
        )}
        {action.kind === "policy" && (
          <>
            <p>
              以后最多保留 {action.next.keep} 份未保护的自动备份，总容量
              {action.next.limitMb
                ? "上限为 " + formatBytes(action.next.limitMb * 1024 ** 2)
                : "不限制"}
              。
            </p>
            <p>
              下次新自动备份通过校验后，将从最早的未保护副本开始永久删除。始终保留最新有效副本、重命名的备份和其他类型的备份。
            </p>
          </>
        )}
        {action.kind === "restore" && (
          <>
            <p>{action.plan.summary}</p>
            <PrivacyChanges changes={action.plan.changes} />
            {action.plan.warning && (
              <p className="danger">{action.plan.warning}</p>
            )}
            {action.plan.legacy && (
              <p>
                旧版重置副本缺少双库校验清单。请确认两个数据库来自同一个原始备份目录。
              </p>
            )}
            <p>
              将替换本地提示词库、历史、草稿、项目规则、库内偏好和在线来源。保留设备设置、系统凭据和已有备份。完成后会重新加载界面。
            </p>
            <p>
              目录缓存及 HTTP 确认会清空。重新启用在线库前请核对来源及凭据。
            </p>
            <p>
              恢复前会先备份当前数据，包括未保存的输入、工作台保存点和临时草稿，即使已关闭草稿保存。可能含敏感信息。备份失败时不执行恢复。
            </p>
            <p className="muted text-caption">
              只还原所选备份库内的草稿。会话文件 session.json
              中的额外草稿和视图偏好需手动核对。
            </p>
          </>
        )}
        {error && (
          <p
            ref={revealConfirmError}
            className="danger"
            id="backup-form-error"
            role="alert"
          >
            {error}
          </p>
        )}
      </div>
      <div className="buttons mt-4">
        <button
          className="btn"
          disabled={saving}
          data-initial-focus
          onClick={() => close()}
        >
          取消
        </button>
        <button
          className={
            action.kind === "remove" || action.kind === "restore"
              ? "btn danger"
              : "btn primary"
          }
          disabled={saving || busy}
          onClick={() => void apply()}
        >
          {saving ? "正在处理…" : submit}
        </button>
      </div>
    </Modal>
  );
}

/** 选择更严格的清理范围需二次确认，保存时不执行删除。 */
function AutomaticBackup({
  manager,
  busy,
  confirm,
}: {
  manager: BackupManager;
  busy: boolean;
  confirm: (action: Action) => void;
}) {
  const { policy, changePolicy, warning, policyError } = manager;
  const enabled = policy.enabledAt !== null;
  return (
    <>
      <div className="setting-row">
        <div className="grow">
          <div className="flex items-center gap-1">
            <label htmlFor="pref-auto-backup">
              <strong>定期自动备份</strong>
            </label>
            <HelpTip title="何时自动备份">
              仅在运行期间检查。开启满一个周期后，数据有变化才创建新的本机副本。睡眠或退出后，下次运行时补查。
            </HelpTip>
          </div>
          <p className="muted">
            备份已保存的双库数据，可能含明文历史和草稿。不保存临时输入或系统凭据。
          </p>
        </div>
        <Switch
          id="pref-auto-backup"
          label="定期自动备份"
          checked={enabled}
          disabled={busy}
          onChange={(value) =>
            changePolicy({ ...policy, enabledAt: value ? Date.now() : null })
          }
        />
      </div>
      {enabled && (
        <div className="setting-stack">
          <div className="backup-options">
            <div>
              <FieldLabel htmlFor="backup-hours">备份周期</FieldLabel>
              <Select
                id="backup-hours"
                label="备份周期"
                disabled={busy}
                value={String(policy.hours)}
                options={intervals.map((h) => [
                  String(h),
                  h === 168 ? "7 天" : h + " 小时",
                ])}
                onChange={(v) => changePolicy({ ...policy, hours: Number(v) })}
              />
            </div>
            <div>
              <div className="flex items-center gap-1">
                <FieldLabel htmlFor="backup-keep">保留数量</FieldLabel>
                <HelpTip title="哪些备份会自动清理">
                  仅清理超过保留数量或容量的旧自动备份。给重要副本重命名即可保留。
                </HelpTip>
              </div>
              <Select
                id="backup-keep"
                label="保留数量"
                disabled={busy}
                value={String(policy.keep)}
                options={counts.map((n) => [String(n), n + " 份"])}
                onChange={(v) => {
                  const next = { ...policy, keep: Number(v) };
                  if (next.keep < policy.keep)
                    confirm({ kind: "policy", next });
                  else changePolicy(next);
                }}
              />
            </div>
            <div>
              <div className="flex items-center gap-1">
                <FieldLabel htmlFor="backup-size">总容量限制</FieldLabel>
                <HelpTip title="如何计算总容量">
                  只计算未保护的自动备份。最新有效备份即使大于上限也会保留，因此实际占用可能高于上限。
                </HelpTip>
              </div>
              <Select
                id="backup-size"
                label="总容量限制"
                disabled={busy}
                value={String(policy.limitMb ?? 0)}
                options={[
                  ["0", "不限制"],
                  ...capacities.map(
                    (mb) => [String(mb), mb / 1024 + " GiB"] as const,
                  ),
                ]}
                onChange={(v) => {
                  const next = { ...policy, limitMb: Number(v) || null };
                  if (
                    next.limitMb &&
                    (!policy.limitMb || next.limitMb < policy.limitMb)
                  )
                    confirm({ kind: "policy", next });
                  else changePolicy(next);
                }}
              />
            </div>
          </div>
          <p className="muted">
            新自动备份校验成功后，从最早的未保护副本开始清理。重命名后保留。
          </p>
        </div>
      )}
      {policyError && (
        <p role="alert" className="danger text-caption">
          {policyError}
        </p>
      )}
      {warning && (
        <p role="alert" className="danger text-caption">
          {warning}
        </p>
      )}
    </>
  );
}

/**
 * 名称编辑和写后核实由设置页持有。暂时切换设置分组时不丢输入，不把未保存的别名写入库或设备偏好。
 * @returns 仅本次设置会话的编辑对象、实际改动标志及已提交但尚未核实的列表操作。
 */
export function useBackupListState() {
  const [edit, setEdit] = useState<{
    entry: BackupEntry;
    original: string;
    name: string;
  }>();
  const [receipt, setReceipt] = useState<{ message: string; target: string }>();
  const changed = !!edit && edit.name.trim() !== edit.original;
  useUnsaved(changed, "备份名称");
  return { edit, setEdit, changed, receipt, setReceipt };
}

/** 改名只写显示别名。默认名也是有效的展示值，原样提交会无意让自动副本退出轮换。 */
function BackupNameEditor({
  state,
  entries,
  manager,
  blocked,
  onCancel,
}: {
  state: ReturnType<typeof useBackupListState>;
  entries: BackupEntry[];
  manager: BackupManager;
  blocked: boolean;
  onCancel: () => void;
}) {
  const { edit, changed, setEdit, setReceipt } = state;
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState<{ message: string; field: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  // 同一控件连续输入和刷新不重置光标。临时切换分组后只在本编辑器重新挂载时定位到原条目。
  useLayoutEffect(() => {
    if (!input.current || document.querySelector('[role="dialog"]')) return;
    const active = document.activeElement;
    // 切回数据页后等待目录的过程中可能已去操作其他控件，这种情况下不要把焦点夺回来。
    if (
      active !== document.body &&
      !active?.matches(".settings aside .nav.selected,[data-rename-id]")
    )
      return;
    input.current.focus({ preventScroll: true });
    input.current
      .closest(".backup-item")
      ?.scrollIntoView?.({ block: "nearest" });
  }, []);
  useLayoutEffect(() => {
    if (issue && !saving && document.activeElement === document.body)
      input.current?.focus();
  }, [issue, saving]);
  if (!edit) return null;
  const { entry, name } = edit;
  const current = entries.find((item) => item.id === entry.id);
  const stale =
    !current?.valid ||
    current.name !== entry.name ||
    current.protected !== entry.protected;
  const next = name.trim();
  const cancel = () => {
    if (!lock.current) onCancel();
  };
  const save = async () => {
    if (!changed || blocked || stale || lock.current) return;
    const key = next.toLowerCase();
    const problem =
      backupNameProblem(next) ||
      (entries.some(
        (item) =>
          item.id !== entry.id &&
          (displayName(item).toLowerCase() === key ||
            item.name.toLowerCase() === key),
      )
        ? "此名称已使用，请换一个名称。"
        : "");
    if (problem) {
      setIssue({ message: problem, field: true });
      input.current?.focus();
      return;
    }
    lock.current = true;
    setSaving(true);
    setIssue(undefined);
    try {
      await manager.rename(entry.id, next);
      setReceipt({ message: "备份名称已保存", target: entry.id });
      setEdit(undefined);
    } catch (reason) {
      // 目录和权限失败与名称无效分开。保留合法输入，原生只对已知的名称错误标红。
      const message =
        typeof reason === "string"
          ? reason
          : reason instanceof Error
            ? reason.message
            : "未能保存，请检查备份目录及可用空间。";
      const field =
        message === "已有同名备份，请使用其他名称" ||
        message.startsWith("名称须为 1 至 80 个字符");
      setIssue({ message, field });
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  const feedback = stale
    ? "原备份已变化或已移除。保留了当前输入，请核对列表后重新选择。"
    : issue?.message;
  return (
    <div
      className="backup-editor grow"
      aria-busy={saving}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !guardLayerEscape(event.nativeEvent)
        ) {
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }
      }}
    >
      <div className="flex items-center">
        <input
          id="backup-name"
          ref={input}
          aria-label="备份名称"
          aria-required="true"
          className="field text-caption"
          maxLength={80}
          disabled={saving}
          value={name}
          aria-invalid={!stale && !!issue?.field}
          aria-describedby={
            feedback ? "backup-form-error backup-name-hint" : "backup-name-hint"
          }
          onChange={(event) => {
            setIssue(undefined);
            setEdit({ ...edit, name: event.target.value });
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.defaultPrevented ||
              event.shiftKey ||
              event.ctrlKey ||
              event.altKey ||
              event.metaKey ||
              event.repeat ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            event.preventDefault();
            void save();
          }}
        />
        <IconButton
          title="保存名称"
          disabled={saving || blocked || !changed || !next || stale}
          disabledHint={
            stale
              ? "请重新核对原备份"
              : !next
                ? "请填写备份名称"
                : !changed
                  ? "仅名称有变化时可保存"
                  : "正在处理，请稍候"
          }
          onClick={() => void save()}
        >
          <Check />
        </IconButton>
        <IconButton
          title="取消改名"
          disabled={saving}
          disabledHint="正在保存名称"
          onClick={cancel}
        >
          <X />
        </IconButton>
      </div>
      <p className="muted text-caption" id="backup-name-hint">
        仅修改显示名称，不移动原文件。
        {entry.kind === "auto" &&
          !entry.protected &&
          "重命名后将保留这份备份，不再自动清理。"}
      </p>
      {feedback && (
        <p id="backup-form-error" className="danger text-caption" role="alert">
          {feedback}
        </p>
      )}
    </div>
  );
}

/** 列表按需读取，恢复前重新检查文件。读取失败和空目录分开呈现，禁止凭过期列表删除。 */
export function BackupListSection({
  state,
  manager,
  busy,
  dirty,
  panelNotes,
}: {
  state: ReturnType<typeof useBackupListState>;
  manager: BackupManager;
  /** 双库恢复阻止所有未保存编辑，提前点名面板中的具体内容，避免校验后才发现无法提交。 */
  panelNotes?: string;
  busy: boolean;
  dirty: boolean;
}) {
  const client = useQueryClient();
  const {
    data: listing,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: backupListKey,
    queryFn: () => invoke<BackupEntry[]>("backup_list"),
    enabled: manager.desktop,
    networkMode: "always",
    staleTime: 0,
    gcTime: 0,
  });
  const entries = listing ?? [];
  const [action, setAction] = useState<Action>();
  const [issue, setIssue] = useState("");
  const inspecting = useRef(false);
  const heading = useRef<HTMLButtonElement>(null);
  // 操作已提交与列表已核实分开记录。读取失败只补读目录，避免成功提示挡住真正需要处理的失败。
  const { edit, setEdit, receipt, setReceipt } = state;
  const pendingRow = useRef<HTMLSpanElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const failure = useRef<HTMLParagraphElement>(null);
  const returnFocus = useListFocus();
  const list = useRef<HTMLDivElement>(null);
  const interaction = useRef(0);
  const manual = useRef(false);
  useLayoutEffect(
    () => () => {
      interaction.current++;
    },
    [],
  );
  useEffect(() => {
    if (isFetching || busy || action || (!receipt && !manual.current)) return;
    // 原生提交触发失效后，观察者可能还没收到新结果。缓存和界面一致时才转交焦点与更新反馈。
    const query = client.getQueryState(backupListKey);
    if (
      query?.fetchStatus !== "idle" ||
      query.data !== listing ||
      query.error !== error
    )
      return;
    const owned =
      document.activeElement === document.body ||
      document.activeElement === heading.current ||
      document.activeElement === refresh.current;
    if (owned) {
      const next =
        error || !receipt
          ? refresh.current
          : (pendingRow.current ?? heading.current);
      next?.focus({ preventScroll: true });
      // 新行可能刚好出现在滚动区最底边。将整行带入可读位置，避免通知擦过名称或下一次操作。
      const row = next?.closest(".backup-item");
      (row ?? next)?.scrollIntoView?.({ block: row ? "center" : "nearest" });
      if (error) failure.current?.scrollIntoView?.({ block: "nearest" });
    }
    if (receipt && !error) {
      // 用户在补读前已经知道写入成功，或已经离开该操作，不再重复弹出相同的成功结果。
      if (owned && !manual.current) toast.success(receipt.message);
      setReceipt(undefined);
    }
    manual.current = false;
  }, [action, busy, client, receipt, setReceipt, isFetching, error, listing]);
  if (!manager.desktop) return null;
  const named = entries.map((entry) => ({ entry, name: displayName(entry) }));
  const describe = rowLabels(named);
  const blocked = busy || isFetching || !!error;
  const changing = blocked || !!edit;
  const reason = error
    ? "请先刷新备份列表"
    : edit
      ? "请先保存或取消改名"
      : "正在处理，请稍候";
  const editor = edit && (
    <BackupNameEditor
      state={state}
      entries={entries}
      manager={manager}
      blocked={blocked}
      onCancel={() => {
        // 被刷新移除时没有原按钮，退回列表刷新，不把焦点给同名副本或相邻删除键。
        returnFocus(
          () =>
            Array.from(
              list.current?.querySelectorAll<HTMLButtonElement>(
                "[data-rename-id]:not(:disabled)",
              ) ?? [],
            ).find((button) => button.dataset.renameId === edit.entry.id) ??
            refresh.current,
        );
        setEdit(undefined);
      }}
    />
  );
  const total = entries.reduce((sum, item) => sum + item.bytes, 0);
  const inspect = async (entry: BackupEntry) => {
    if (inspecting.current || changing) return;
    interaction.current++;
    if (panelNotes && entry.kind !== "safety") {
      setIssue(
        "禅道面板还有" +
          panelNotes +
          "未带入，请先返回「管理已选」保留内容或清空选择，再恢复。",
      );
      return;
    }
    if (dirty) {
      setIssue(
        "禅道地址或项目规则尚未保存，请先保存修改，或退出设置并放弃修改。",
      );
      return;
    }
    inspecting.current = true;
    setIssue("");
    try {
      const plan = await manager.inspect(entry);
      if (plan) setAction({ kind: "restore", entry, plan });
    } catch (reason) {
      setIssue(
        typeof reason === "string"
          ? reason
          : reason instanceof Error
            ? reason.message
            : "备份校验失败，请检查原文件。",
      );
    } finally {
      inspecting.current = false;
    }
  };
  const notice = error ? "" : retentionNotice(entries, manager.policy);
  return (
    <section className="settings-card" aria-label="本机安全备份">
      <div className="setting-row">
        <div className="grow">
          <div className="flex items-center gap-1">
            <strong>本机安全备份</strong>
            <HelpTip title="本机备份能恢复什么">
              双库副本包含本地提示词库和在线来源。个人恢复前的 JSON
              副本只适用于个人备份恢复。请勿公开分享这些文件。
            </HelpTip>
          </div>
          <p className="muted">保存在本机备份目录，不上传。请另存重要数据。</p>
        </div>
        <button
          ref={heading}
          className="btn shrink-0"
          disabled={changing}
          onClick={() => {
            interaction.current++;
            setIssue("");
            setAction({ kind: "create" });
          }}
        >
          <Download />
          立即备份
        </button>
      </div>
      <AutomaticBackup manager={manager} busy={busy} confirm={setAction} />
      <div role="status" className="empty:hidden">
        {(manager.cleanup || notice) && (
          <div className="backup-warning flex flex-wrap items-start gap-2.5">
            <TriangleAlert size={16} aria-hidden className="shrink-0 mt-0.5" />
            <div className="grow">
              <strong>自动备份清理需要检查</strong>
              {manager.cleanup && <p>{manager.cleanup}</p>}
              {notice && <p>{notice}</p>}
              <p>重新检查不会删除文件。</p>
            </div>
            <button
              type="button"
              className="mini self-center ml-auto"
              disabled={blocked}
              onClick={() => {
                setIssue("");
                void manager
                  .recheck()
                  .catch(() => setIssue("正在处理数据，请稍后重新检查。"));
              }}
            >
              重新检查
            </button>
          </div>
        )}
      </div>
      <div>
        <div className="setting-row">
          <strong className="grow">历史备份</strong>
          {listing && (
            <span className="muted text-caption">
              {entries.length} 份 · {formatBytes(total)}
            </span>
          )}
          <IconButton
            title="刷新备份列表"
            ref={refresh}
            aria-describedby={error ? "backup-read-error" : undefined}
            aria-busy={isFetching}
            disabled={busy || isFetching}
            disabledHint="正在处理，请稍候"
            onClick={() => {
              setIssue("");
              interaction.current++;
              manual.current = document.activeElement === refresh.current;
              // 手动连点合并在途请求；写入后的强制失效仍由管理器负责。
              void refetch({ cancelRefetch: false });
            }}
          >
            <RefreshCw className={isFetching ? "animate-spin" : undefined} />
          </IconButton>
        </div>
        {issue && (
          <p className="danger text-caption" role="alert">
            {issue}
          </p>
        )}
        {error && (
          <p
            id="backup-read-error"
            ref={failure}
            className="danger"
            role="alert"
          >
            {receipt && receipt.message + "。"}
            {typeof error === "string"
              ? error
              : "读取备份失败，请检查目录和权限"}
            {listing
              ? "。列表尚未更新，请刷新备份列表。"
              : "。请刷新备份列表。"}
          </p>
        )}
        {edit &&
          !isFetching &&
          !entries.some((entry) => entry.id === edit.entry.id) && (
            <div className="backup-item">{editor}</div>
          )}
        {!listing ? (
          !error && (
            <p className="muted" role="status">
              正在读取备份…
            </p>
          )
        ) : !entries.length ? (
          <p className="muted">暂无本机备份</p>
        ) : (
          <div
            className="backup-list scroll"
            data-notice-region
            aria-busy={isFetching}
            ref={list}
          >
            {named.map((row) => {
              const { entry, name } = row;
              const target = describe(row);
              if (edit?.entry.id === entry.id)
                return (
                  <div key={entry.id} className="setting-row backup-item">
                    {editor}
                  </div>
                );
              return (
                <div className="setting-row backup-item" key={entry.id}>
                  <div className="grow">
                    <HoverTip content={name} overflowOnly>
                      <span
                        ref={
                          receipt?.target === entry.id ? pendingRow : undefined
                        }
                        tabIndex={0}
                        className="truncate block"
                        aria-label={target !== name ? target : undefined}
                      >
                        {name}
                      </span>
                    </HoverTip>
                    <p className="muted">
                      {new Date(entry.createdAt).toLocaleString("zh-CN")} ·{" "}
                      {formatBytes(entry.bytes)} · {kindLabel[entry.kind]} ·{" "}
                      {entry.kind === "safety" ? "个人 JSON" : "双库"}
                      {entry.kind === "auto" && entry.protected && " · 已保留"}
                      {entry.valid ? (
                        " · 恢复前校验"
                      ) : (
                        <span className="danger"> · 异常，请检查文件</span>
                      )}
                    </p>
                  </div>
                  <div className="backup-actions flex items-center shrink-0 gap-1">
                    {/* 只传受控 ID 打开目录。即使某一份无法恢复，也保留在磁盘中检查它的入口。 */}
                    <IconButton
                      title="打开所在位置"
                      aria-label={"打开所在位置 · " + target}
                      disabled={blocked}
                      disabledHint={reason}
                      onClick={() => {
                        const request = ++interaction.current;
                        setIssue("");
                        void reveal("entry", entry.id).catch((reason) => {
                          if (request === interaction.current)
                            setIssue(openFailure(reason));
                        });
                      }}
                    >
                      <FolderOpen />
                    </IconButton>
                    {entry.valid && (
                      <>
                        <IconButton
                          title="修改名称"
                          aria-label={"修改名称 · " + target}
                          disabled={changing}
                          disabledHint={reason}
                          data-rename-id={entry.id}
                          onClick={() => {
                            interaction.current++;
                            setIssue("");
                            setEdit({ entry, original: name, name });
                          }}
                        >
                          <Pencil />
                        </IconButton>
                        <IconButton
                          title="删除备份"
                          className="icon danger"
                          aria-label={"删除备份 · " + target}
                          aria-haspopup="dialog"
                          disabled={changing}
                          disabledHint={reason}
                          onClick={() => {
                            interaction.current++;
                            setIssue("");
                            setAction({ kind: "remove", entry });
                          }}
                        >
                          <Trash2 />
                        </IconButton>
                        <button
                          className="btn ghost"
                          disabled={changing}
                          aria-label={"恢复「" + target + "」"}
                          aria-haspopup="dialog"
                          onClick={() => void inspect(entry)}
                        >
                          <RotateCcw />
                          恢复
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {action && (
        <BackupDialog
          manager={manager}
          action={action}
          busy={busy}
          close={(result) => {
            if (result) {
              if (action.kind === "create" && result.created)
                setReceipt({
                  message: "本机备份已创建",
                  target: result.created,
                });
              if (action.kind === "remove") {
                const index = entries.findIndex(
                  (item) => item.id === action.entry.id,
                );
                const neighbor =
                  index < 0
                    ? undefined
                    : (entries[index + 1] ?? entries[index - 1]);
                // 按打开对话框时的相邻 ID 回到可读位置，无剩余项才回到列表上方。
                setReceipt({
                  message: "备份已删除",
                  target: neighbor?.id ?? "",
                });
              }
            }
            setAction(undefined);
          }}
        />
      )}
    </section>
  );
}
