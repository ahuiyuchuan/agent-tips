/**
 * 来源管理仅展示账户配置的安全字段。每次编辑独立挂载，退出时清理临时令牌与测试结果。
 * 列表操作只按已保存来源的身份处理，复制接入说明与工作台复制、历史和统计完全隔离。
 * @author ahui
 */
import { guardLayerEscape } from "../ui/menu-keys";
import { writeClipboardText } from "../../lib/clipboard";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Database,
  Globe,
  LockKeyhole,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type {
  OnlineLibrary,
  Settings,
  Source,
} from "../../hooks/useOnlinePrompts";
import { onlineError } from "../../lib/online/errors";
import { sourceInstructions } from "../../lib/online/source";
import { Actions, Modal, useDialogReturnFocus } from "../ui";
import { revealConfirmError } from "../ui/scroll";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { HelpTip } from "../ui/HelpTip";
import { Switch } from "../ui/switch";
import { HelpLink } from "./HelpLink";
import { SourceEditor, type SourceEditorHandle } from "./SourceEditor";
import { useSavedNotice } from "./useSavedNotice";
import "../../styles/sources.css";

const empty: Source = {
  id: "",
  name: "",
  url: "",
  auth: "none",
  hasToken: false,
};

interface Props {
  online: OnlineLibrary;
  close: () => void;
  /** 从错误提示进入时只能直接编辑相应自定义来源，不回退至其他来源。 */
  editId?: string;
  /** 仅从本地页进入时需要提供快速跳转；在线页不显示重复动作。 */
  onView?: () => void;
  onCheckUpdate?: () => void;
}

/**
 * 使用与应用弹窗相同的 Radix 焦点约束。可点击的保存反馈在抽屉内部，不允许穿透遮罩。
 * @param props 当前来源管理能力与关闭入口。进入后通过真实保存结果定位，绝不依据来源名称推断 ID。
 * @returns 只读官方来源、自定义来源及自动刷新选项所在的抽屉。
 */
export function SourceManagerPanel({
  online,
  close,
  editId,
  onView,
  onCheckUpdate,
}: Props) {
  const { settings } = online;
  const restoreFocus = useDialogReturnFocus();
  const [editing, setEditing] = useState(() =>
    settings?.sources.find((s) => s.id === editId && s.id !== "official"),
  );
  const [confirm, setConfirm] = useState<{
    source: Source;
    kind: "delete" | "share";
  }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const { notice, setNotice, interactions } = useSavedNotice<Settings>();
  const title = useRef<HTMLHeadingElement>(null);
  const editor = useRef<SourceEditorHandle>(null);
  // 保存完成和查询通知不一定在同一帧。普通返回只需要目标 ID，保存返回还必须认准本次配置。
  const returnTarget = useRef<{
    id: string;
    previous?: Settings;
    result?: Settings;
    waitingAt?: Element | null;
  }>();
  const lock = useRef(false);
  const alive = useRef(false);
  const blocked = pending || online.busy;
  const target = settings?.sources.find((s) => s === confirm?.source);
  // 原生剪贴板返回前可能收到设置恢复或来源替换。重试与反馈都必须绑定原确认对象。
  const sharing = useRef(target);
  useLayoutEffect(() => {
    sharing.current = target;
    return () => {
      sharing.current = undefined;
    };
  }, [target]);
  const next =
    target &&
    settings?.sources.find((s) => s.id !== "official" && s.id !== target.id);
  const share =
    target && confirm?.kind === "share"
      ? sourceInstructions(target)
      : undefined;
  const saved =
    notice === settings &&
    settings?.sources.find((s) => s.id === settings.current);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // 恢复设置或删除来源会替换整个配置快照，同时废弃已打开的分享和删除确认。
  useEffect(() => {
    if (confirm && !target) {
      setConfirm(undefined);
      setError("");
    }
  }, [confirm, target]);
  useLayoutEffect(() => {
    const destination = returnTarget.current;
    if (editing || blocked || !destination) return;
    if (destination.result && settings !== destination.result) {
      // 只有提交前的旧列表可以等待。外部配置替换、结果过期时即使 ID 相同也不能再抢焦点。
      if (settings !== destination.previous || destination.result !== notice)
        returnTarget.current = undefined;
      else destination.waitingAt ??= document.activeElement;
      return;
    }
    returnTarget.current = undefined;
    // 只有查询晚到时才可能已经开始下一次操作。焦点仍停在用户选择的有效按钮上时不再补定位。
    if (
      destination.waitingAt &&
      document.activeElement !== destination.waitingAt &&
      document.activeElement?.closest("button:enabled, [role=menuitem]")
    )
      return;
    const row = document.getElementById(destination.id);
    const focus = row ?? document.getElementById("add-source") ?? title.current;
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView?.({ block: "nearest" });
  }, [editing, blocked, settings, notice]);

  const edit = (source: Source) => {
    if (blocked || lock.current) return;
    setError("");
    setNotice(undefined);
    returnTarget.current = undefined;
    setEditing(source);
  };
  const back = (locate?: string, result?: Settings) => {
    const id = locate || editing?.id;
    returnTarget.current = {
      id: id ? "source-row-" + id : "add-source",
      previous: settings,
      result,
    };
    setEditing(undefined);
  };
  const leave = (to: "close" | "back") => {
    if (lock.current || saving || confirm) return;
    if (editor.current) editor.current.leave(to);
    else close();
  };
  const dismiss = () => {
    if (lock.current) return;
    setConfirm(undefined);
    setError("");
  };

  // 开关、切换、删除与剪贴板写入共用短同步锁。操作拒绝时保留弹窗和预览以便重试。
  const run = async (action: () => Promise<unknown>, clipboard = false) => {
    if (lock.current || blocked) return;
    lock.current = true;
    setPending(true);
    setError("");
    setNotice(undefined);
    try {
      await action();
    } catch (reason) {
      if (alive.current && (!clipboard || sharing.current === target))
        setError(
          clipboard
            ? "复制失败，请重试或手动选择上方文字复制。"
            : onlineError(reason).message,
        );
    } finally {
      lock.current = false;
      if (alive.current) setPending(false);
    }
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(on) => {
        if (!on) leave("close");
      }}
    >
      <Dialog.Portal>
        {/* 抽屉占满窗口高度，标题区只保留本层关闭入口。外点仍由 leave 核对草稿。 */}
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="source-panel"
          onCloseAutoFocus={restoreFocus}
          onInteractOutside={(event) => {
            // 外点和关闭叉统一经 leave 检查编辑草稿，嵌套确认或提交期间不能越层关闭。
            if (lock.current || saving || confirm) event.preventDefault();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            // 直接从错误入口打开编辑时，由表单定位地址，避免抽屉二次覆盖焦点。
            if (!editing) title.current?.focus();
          }}
          onKeyDownCapture={(event) => {
            // Portal 内嵌套确认同样受此保护，按住 Enter 不会跨层确认、连续提交或影响中文选字。
            if (
              event.key === "Enter" &&
              event.repeat &&
              !event.nativeEvent.isComposing
            )
              event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (guardLayerEscape(event) || lock.current || saving || confirm)
              event.preventDefault();
            else if (editing) {
              event.preventDefault();
              leave("back");
            }
          }}
          aria-describedby={undefined}
        >
          <div className="source-panel-head">
            {editing && (
              <IconButton
                title="返回来源列表"
                disabled={saving}
                onClick={() => leave("back")}
              >
                <ArrowLeft />
              </IconButton>
            )}
            <Dialog.Title
              ref={title}
              tabIndex={-1}
              className="text-section font-semibold outline-none grow"
            >
              {editing ? (editing.id ? "编辑来源" : "添加来源") : "管理来源"}
            </Dialog.Title>
            <IconButton
              title="关闭来源管理"
              onClick={() => leave("close")}
              disabled={pending || saving}
            >
              <X />
            </IconButton>
          </div>
          {editing ? (
            <SourceEditor
              original={editing}
              online={online}
              editor={editor}
              close={close}
              setSaving={setSaving}
              back={back}
              onCheckUpdate={onCheckUpdate}
              saved={(result) => {
                back(result.current, result);
                setNotice(result);
              }}
            />
          ) : (
            <>
              <div className="scroll source-panel-body">
                {!settings ? (
                  <p role="status" className="muted">
                    {online.error ? (
                      <>
                        暂时无法读取来源设置。
                        <button
                          className="btn"
                          disabled={online.loading}
                          onClick={online.refresh}
                        >
                          重试
                        </button>
                      </>
                    ) : (
                      "正在读取来源设置…"
                    )}
                  </p>
                ) : (
                  <>
                    <div className="settings-card">
                      <div className="setting-row">
                        <label className="grow" htmlFor="source-enabled">
                          启用在线提示词库
                        </label>
                        <Switch
                          id="source-enabled"
                          label="启用在线提示词库"
                          checked={settings.enabled}
                          disabled={blocked}
                          onChange={(enabled) =>
                            void run(() => online.configure({ enabled }))
                          }
                        />
                      </div>
                      <div className="setting-row">
                        <div className="grow flex items-center gap-1">
                          <label htmlFor="source-auto">自动刷新</label>
                          <HelpTip title="什么时候自动刷新">
                            首次进入会获取当前目录。开启后，如果已有缓存满 6
                            小时，启动、进入在线库或返回应用时会检查更新。也可随时手动刷新。
                          </HelpTip>
                        </div>
                        <Switch
                          id="source-auto"
                          label="自动刷新"
                          checked={settings.autoRefresh}
                          disabled={blocked || !settings.enabled}
                          onChange={(autoRefresh) =>
                            void run(() => online.configure({ autoRefresh }))
                          }
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1">
                        <strong>提示词来源</strong>
                        <HelpTip title="不同来源如何切换">
                          点击来源即可切换，也可以在在线提示词库顶部选择。一次只显示一个来源，切换或移除来源不会删除本地副本。
                        </HelpTip>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        id="add-source"
                        disabled={blocked}
                        onClick={() => edit(empty)}
                      >
                        <Plus />
                        添加来源
                      </button>
                    </div>
                    <div className="settings-card">
                      {settings.sources.map((s) => {
                        const current = s.id === settings.current;
                        const official = s.id === "official";
                        const Icon = official
                          ? Globe
                          : s.auth === "none"
                            ? Database
                            : LockKeyhole;
                        const url = new URL(s.url);
                        const http = url.protocol === "http:";
                        return (
                          <div key={s.id} className="source-line">
                            <HoverTip
                              overflowOnly
                              content={s.name + "\n" + url.host}
                            >
                              <button
                                type="button"
                                className="source-option"
                                id={"source-row-" + s.id}
                                disabled={blocked}
                                aria-pressed={current}
                                aria-label={
                                  (current ? "已选择" : "切换到") + s.name
                                }
                                onClick={() => {
                                  if (!current)
                                    void run(() =>
                                      online.configure({ current: s.id }),
                                    );
                                }}
                              >
                                <Icon aria-hidden />
                                <span className="min-w-0 grow">
                                  <strong className="block truncate">
                                    {s.name}
                                  </strong>
                                  <span className="flex items-center muted text-caption">
                                    <span className="truncate">{url.host}</span>
                                    <span className="shrink-0">
                                      {" "}
                                      ·{" "}
                                      {official
                                        ? "官方来源"
                                        : s.auth === "none"
                                          ? "无需认证"
                                          : "令牌认证"}
                                    </span>
                                    {http && (
                                      <span className="source-risk shrink-0">
                                        {" "}
                                        · <AlertTriangle aria-hidden /> HTTP
                                      </span>
                                    )}
                                  </span>
                                </span>
                                {current && (
                                  <Check className="accent" aria-hidden />
                                )}
                              </button>
                            </HoverTip>
                            {!official && (
                              <Actions
                                name={s.name}
                                disabled={blocked}
                                items={[
                                  ["编辑来源", Pencil, () => edit(s)],
                                  [
                                    "复制接入说明",
                                    Copy,
                                    () => {
                                      setError("");
                                      setConfirm({ source: s, kind: "share" });
                                    },
                                  ],
                                  [
                                    "删除来源",
                                    Trash2,
                                    () => {
                                      setError("");
                                      setConfirm({ source: s, kind: "delete" });
                                    },
                                    "danger",
                                  ],
                                ]}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {!settings.enabled && (
                      <p className="muted text-caption">
                        在线功能已关闭。你可以先配置来源，启用后再使用。
                      </p>
                    )}
                    <div className="source-support">
                      <HelpLink target="setup">
                        如何搭建自己的提示词库？
                      </HelpLink>
                      <HelpLink target="example">查看并下载示例</HelpLink>
                    </div>
                  </>
                )}
              </div>
              {error && !confirm && (
                <p className="source-feedback text-caption danger" role="alert">
                  {error}
                </p>
              )}
              {saved && (
                <div
                  role="status"
                  className="source-feedback source-saved"
                  {...interactions}
                >
                  <Check aria-hidden className="accent" />
                  <span className="grow">已选择「{saved.name}」</span>
                  {settings?.enabled && onView && (
                    <button
                      type="button"
                      className="source-link shrink-0"
                      disabled={blocked}
                      onClick={() => {
                        if (!lock.current && notice === settings) {
                          close();
                          onView();
                        }
                      }}
                    >
                      立即查看
                    </button>
                  )}
                </div>
              )}
              <div className="buttons source-panel-footer">
                <button
                  type="button"
                  className="btn primary"
                  disabled={pending}
                  onClick={() => leave("close")}
                >
                  完成
                </button>
              </div>
            </>
          )}
          {confirm && target && (
            <Modal
              confirmation={share === undefined ? "danger" : "info"}
              title={share !== undefined ? "复制接入说明" : "删除提示词来源？"}
              locked={blocked}
              close={dismiss}
            >
              {share !== undefined ? (
                share ? (
                  <>
                    <p>
                      以下内容包含来源名称和目录地址，请仅与可信的团队成员共享。
                    </p>
                    <pre tabIndex={0} className="scroll source-preview">
                      {share}
                    </pre>
                  </>
                ) : (
                  <p className="source-risk">
                    来源名称或地址可能含有凭据，或 HTTP
                    地址尚未确认。请先编辑来源并核对后再复制。
                  </p>
                )
              ) : (
                <>
                  <p>
                    将移除「{target.name}
                    」的配置、凭据和目录缓存。已保存的本地提示词和组合仍可正常使用。
                  </p>
                  {target.id === settings?.current && (
                    <p className="text-caption muted mt-2">
                      {next
                        ? "将切换到「" + next.name + "」。"
                        : "当前来源被删除后将关闭在线功能，不会自动访问官方目录。"}
                    </p>
                  )}
                </>
              )}
              {error && (
                <p
                  ref={revealConfirmError}
                  role="alert"
                  className="text-caption danger mt-3"
                >
                  {error}
                </p>
              )}
              <div className="buttons mt-4">
                <button
                  type="button"
                  className="btn"
                  data-initial-focus
                  disabled={blocked}
                  onClick={dismiss}
                >
                  取消
                </button>
                {share !== "" && (
                  <button
                    type="button"
                    className={share ? "btn primary" : "btn danger"}
                    disabled={blocked}
                    onClick={() => {
                      if (share) {
                        void run(async () => {
                          const valid = () =>
                            alive.current && sharing.current === target;
                          await writeClipboardText(share, valid);
                          if (valid()) {
                            returnTarget.current = {
                              id: "source-row-" + target.id,
                            };
                            setConfirm(undefined);
                            toast.success(
                              "接入说明已复制，请仅与可信成员共享。",
                            );
                          }
                        }, true);
                      } else
                        void run(async () => {
                          // 键盘继续浏览的相邻入口独立于删除后生效的当前来源，不代替用户切换。
                          const entries = settings?.sources ?? [];
                          const index = entries.indexOf(target);
                          const neighbor =
                            entries[index + 1] ?? entries[index - 1];
                          await online.deleteSource(target.id);
                          if (alive.current) {
                            returnTarget.current = {
                              id: neighbor
                                ? "source-row-" + neighbor.id
                                : "add-source",
                            };
                            setConfirm(undefined);
                          }
                        });
                    }}
                  >
                    {share ? "复制说明" : "删除来源"}
                  </button>
                )}
              </div>
            </Modal>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
