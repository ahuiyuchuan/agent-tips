/**
 * 数据设置里的目录入口和本机副本。列表只缓存必要的元数据，预览个人副本继续走个人恢复面板。
 * @author ahui
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import {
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
  capacities,
  counts,
  formatBytes,
  intervals,
  retentionNotice,
  type BackupEntry,
  type BackupPolicy,
} from "../../lib/backups";
import { writeClipboardText } from "../../lib/clipboard";
import { Actions, FieldLabel, Modal } from "../ui";
import { HelpTip } from "../ui/HelpTip";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { Select } from "../ui/select";
import { Switch } from "../ui/switch";
import "../../styles/backups.css";

type Folder = "data" | "backups";
const locations = { data: "数据目录", backups: "备份目录" } as const;

// 系统打开位置时仅传用途和受控 ID，显示出来的路径不能反向交给原生层执行。
async function reveal(target: Folder | "entry", id?: string) {
  try {
    await invoke("backup_open", { target, id });
  } catch (error) {
    toast.error(
      typeof error === "string"
        ? error
        : "无法打开所在位置，请检查目录和访问权限。",
    );
  }
}

/** 路径使用可展开按钮，避免悬浮摘要自动展示本机隐私信息，复制失败仍可手动选择。 */
export function BackupStorageSection({ manager }: { manager: BackupManager }) {
  const { data, error, refetch } = useQuery({
    queryKey: ["backup-locations"],
    queryFn: () => invoke<Record<Folder, string>>("backup_locations"),
    enabled: manager.desktop,
    networkMode: "always",
    gcTime: 0,
  });
  const [expanded, setExpanded] = useState<Folder>();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!manager.desktop) return null;
  const copy = async (folder: Folder) => {
    if (!data) return;
    try {
      await writeClipboardText(data[folder], () => mounted.current);
      if (mounted.current) toast.success("已复制" + locations[folder] + "路径");
    } catch {
      if (!mounted.current) return;
      setExpanded(folder);
      toast.error("无法写入剪贴板，请手动选择路径复制。");
    }
  };
  return (
    <section className="settings-card" aria-label="本机存储位置">
      {error ? (
        <div className="setting-row">
          <p className="danger grow" role="alert">
            本机目录读取失败，请检查访问权限。
          </p>
          <button className="btn" onClick={() => void refetch()}>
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
                      setExpanded(show ? undefined : folder);
                    }}
                  >
                    {data[folder]}
                  </button>
                </HoverTip>
              </div>
              <div className="flex gap-1 shrink-0">
                <IconButton
                  title={"复制" + title + "路径"}
                  onClick={() => void copy(folder)}
                >
                  <Copy />
                </IconButton>
                <IconButton
                  title={"打开" + title}
                  onClick={() => void reveal(folder)}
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
  rename: ["修改备份名称", "保存名称"],
  remove: ["删除这份备份？", "确认删除"],
  restore: ["恢复本机备份？", "备份并恢复"],
  policy: ["更改自动清理范围？", "确认更改"],
};
type Action =
  | { kind: "create" }
  | { kind: "rename" | "remove"; entry: BackupEntry }
  | { kind: "restore"; entry: BackupEntry; plan: RestorePlan }
  | { kind: "policy"; next: BackupPolicy };

/** 破坏性操作必须给出当前对象、范围与安全退路。重试沿用同一份已校验摘要。 */
function BackupDialog({
  manager,
  action,
  close,
  busy,
  entries,
}: {
  manager: BackupManager;
  action: Action;
  close: (created?: string, removed?: boolean) => void;
  busy: boolean;
  entries: BackupEntry[];
}) {
  const [error, setError] = useState("");
  const entry = "entry" in action ? action.entry : undefined;
  const originalName = entry ? displayName(entry) : "";
  const [name, setName] = useState(originalName);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const renaming = action.kind === "rename";
  const [title, submit] = actions[action.kind];
  useUnsaved(renaming && name !== originalName, "备份名称");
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
          else toast.success("本机备份已创建");
          break;
        }
        case "rename": {
          const next = name.trim();
          if (!next) throw Error("请填写备份名称。");
          if (
            entries.some(
              (item) =>
                item.id !== action.entry.id &&
                displayName(item).toLowerCase() === next.toLowerCase(),
            )
          )
            throw Error("此名称已使用，请换一个名称。");
          await manager.rename(action.entry.id, next);
          toast.success("备份名称已保存");
          break;
        }
        case "remove":
          await manager.remove(action.entry.id);
          toast.success("备份已删除");
          break;
        case "restore":
          await manager.restore(action.plan);
          return;
        case "policy":
          if (!manager.changePolicy(action.next))
            throw Error("无法保存清理设置，请检查本机存储。");
      }
      close(created, action.kind === "remove");
    } catch (reason) {
      setError(
        typeof reason === "string"
          ? reason
          : reason instanceof Error && reason.name === "Error"
            ? reason.message
            : "操作未完成，请检查备份和磁盘空间。",
      );
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal
      title={title}
      locked={saving}
      close={() => close()}
      dismissOnOutsideClick={false}
    >
      <div className="scroll reset-impact" aria-busy={saving}>
        {entry && !renaming && (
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
        {action.kind === "rename" && (
          <>
            <div>
              <FieldLabel htmlFor="backup-name" required>
                备份名称
              </FieldLabel>
              <input
                className="field mt-2"
                id="backup-name"
                value={name}
                aria-required="true"
                maxLength={80}
                disabled={saving}
                aria-invalid={!!error}
                aria-describedby={error ? "backup-form-error" : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setError("");
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.repeat &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    void apply();
                  }
                }}
              />
            </div>
            <p className="muted text-caption">
              只修改列表中的显示名称，不更改原文件的位置。
              {action.entry.kind === "auto" &&
                !action.entry.protected &&
                "重命名后将保留这份备份，不再自动清理。"}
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
          <p className="danger" id="backup-form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="buttons mt-4">
        <button
          className="btn"
          disabled={saving}
          data-initial-focus={renaming ? undefined : true}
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

/** 列表按需读取，恢复前重新检查文件。读取失败和空目录分开呈现，禁止凭过期列表删除。 */
export function BackupListSection({
  manager,
  busy,
  dirty,
}: {
  manager: BackupManager;
  busy: boolean;
  dirty: boolean;
}) {
  const {
    data: entries = [],
    isFetching,
    error,
  } = useQuery({
    queryKey: backupListKey,
    queryFn: () => invoke<BackupEntry[]>("backup_list"),
    enabled: manager.desktop,
    networkMode: "always",
    staleTime: 0,
    gcTime: 0,
  });
  const [action, setAction] = useState<Action>();
  const [issue, setIssue] = useState("");
  const [created, setCreated] = useState<string>();
  const inspecting = useRef(false);
  const heading = useRef<HTMLButtonElement>(null);
  const focusAfterDelete = useRef(false);
  const newRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isFetching || busy) return;
    if (focusAfterDelete.current) {
      // 已删除行的菜单触发器不再存在，回到列表上方的可操作位置。
      focusAfterDelete.current = false;
      heading.current?.focus();
    } else if (created) {
      newRow.current?.scrollIntoView?.({ block: "nearest" });
      newRow.current
        ?.querySelector<HTMLElement>(".truncate")
        ?.focus({ preventScroll: true });
      setCreated(undefined);
    }
  }, [action, busy, created, isFetching]);
  if (!manager.desktop) return null;
  const total = entries.reduce((sum, item) => sum + item.bytes, 0);
  const inspect = async (entry: BackupEntry) => {
    if (inspecting.current || busy) return;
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
  const blocked = busy || isFetching;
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
          disabled={blocked}
          onClick={() => {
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
          {!error && !isFetching && (
            <span className="muted text-caption">
              {entries.length} 份 · {formatBytes(total)}
            </span>
          )}
          <IconButton
            title="刷新备份列表"
            disabled={blocked}
            disabledHint="正在处理，请稍候"
            onClick={() => {
              setIssue("");
              manager.refresh();
            }}
          >
            <RefreshCw />
          </IconButton>
        </div>
        {issue && (
          <p className="danger text-caption" role="alert">
            {issue}
          </p>
        )}
        {error ? (
          <p className="danger" role="alert">
            {typeof error === "string"
              ? error
              : "读取备份失败，请检查权限后刷新列表。"}
          </p>
        ) : !entries.length ? (
          <p className="muted">
            {isFetching ? "正在读取备份…" : "暂无本机备份"}
          </p>
        ) : (
          <div className="backup-list scroll" aria-busy={isFetching}>
            {entries.map((entry) => {
              const name = displayName(entry);
              const items: React.ComponentProps<typeof Actions>["items"] = [
                [
                  "打开所在位置",
                  FolderOpen,
                  () => void reveal("entry", entry.id),
                ],
              ];
              if (entry.valid)
                items.push(
                  [
                    "修改名称",
                    Pencil,
                    () => {
                      setIssue("");
                      setAction({ kind: "rename", entry });
                    },
                  ],
                  [
                    "删除备份",
                    Trash2,
                    () => {
                      setIssue("");
                      setAction({ kind: "remove", entry });
                    },
                  ],
                );
              return (
                <div
                  className="setting-row backup-item"
                  key={entry.id}
                  ref={created === entry.id ? newRow : undefined}
                >
                  <div className="grow">
                    <HoverTip content={name} overflowOnly>
                      <span tabIndex={0} className="truncate block">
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
                  <div className="flex items-center shrink-0 gap-1">
                    {entry.valid && (
                      <button
                        className="btn"
                        disabled={blocked}
                        aria-label={"恢复「" + name + "」"}
                        onClick={() => void inspect(entry)}
                      >
                        <RotateCcw />
                        恢复
                      </button>
                    )}
                    <Actions name={name} items={items} disabled={blocked} />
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
          entries={entries}
          busy={busy}
          close={(id, removed) => {
            focusAfterDelete.current = !!removed;
            setAction(undefined);
            if (id) setCreated(id);
          }}
        />
      )}
    </section>
  );
}
