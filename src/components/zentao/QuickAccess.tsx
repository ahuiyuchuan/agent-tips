/**
 * 标题栏只展示同一窗口会话的服务端总数，不读取面板筛选条数。
 * 使用非模态浮层保留标题栏切换、关闭和拖动窗口能力。
 * @author ahui
 */
import { useEffect, useRef, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  ListChecks,
  Bug,
  RefreshCw,
  ListTodo,
  Settings2,
  X,
} from "lucide-react";
import { SegmentedControl } from "../ui/segmented-control";
import { IconButton, HoverTip } from "../ui/HoverTip";
import { kinds, names, type Kind } from "../../lib/zentao";
import type { Zen } from "../../hooks/useZentao";

/** 关闭面板不清选择，Esc 优先交给文本、下拉菜单及其余子浮层。 */
export function QuickAccess({
  zen: z,
  configured,
  opened,
  full,
  open,
  close,
  settings,
  children,
}: {
  zen: Zen;
  configured: boolean;
  opened: boolean;
  full: boolean;
  open: () => void;
  close: () => void;
  settings: () => void;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { data, session, busy, error, expired, kind } = z;
  const status = !configured
    ? "尚未配置服务器"
    : z.connecting
      ? "正在认证"
      : error ||
        (!session
          ? "尚未登录"
          : busy
            ? data
              ? "正在刷新，显示上次结果"
              : "正在加载"
            : expired
              ? "正在自动更新工单列表"
              : data
                ? "已连接"
                : "待加载");
  const old = !!data && !!error;
  const hint = [
    "地盘 → 待处理 → 指派给我",
    session && session.name + " (" + session.account + ")",
    status,
    data &&
      (old ? "上次成功" : "更新于") +
        " " +
        new Date(data.time).toLocaleString("zh-CN"),
  ]
    .filter(Boolean)
    .join("\n");
  const choose = (k: Kind, selected = false) => {
    z.setKind(k);
    if (selected) {
      z.setShowSelected(true);
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(".zen-details");
        if (el) el.scrollTop = 0;
      });
    }
    if (!full && !opened) open();
    else if (!selected)
      document
        .querySelector<HTMLInputElement>(".zen-panel .search input")
        ?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.repeat ||
        e.defaultPrevented ||
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        document.activeElement?.matches(
          "textarea,input,[contenteditable=true]",
        ) ||
        document.querySelector(
          "[role=menu],[role=listbox],[role=dialog]:not(.zen-popover)",
        )
      )
        return;
      if (e.code !== "Digit1" && e.code !== "Digit2") return;
      e.preventDefault();
      const k = e.code === "Digit1" ? "task" : "bug";
      if (opened && k === kind) close();
      else choose(k);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  return (
    <Popover.Root
      open={opened}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Popover.Anchor asChild>
        <div
          ref={anchor}
          className="zen-access"
          data-stale={old}
          data-unavailable={!!error || !session}
        >
          {opened && !full ? (
            // 浮层已经提供任务 / Bug 分组，标题栏只保留关闭入口，避免同一组标签重复出现。
            <IconButton title="关闭禅道选择" onClick={close}>
              <X />
            </IconButton>
          ) : (
            <SegmentedControl<Kind>
              label="禅道快捷入口"
              className="stage-list zen-top"
              value={opened || full ? kind : undefined}
              onValueChange={choose}
              onRepeat={() => {
                if (opened) close();
                else if (full)
                  document
                    .querySelector<HTMLInputElement>(".zen-panel .search input")
                    ?.focus();
              }}
              items={kinds.map((k) => {
                const Icon = k === "task" ? ListTodo : Bug;
                const total = k === "task" ? data?.task_total : data?.bug_total;
                return {
                  value: k,
                  hint:
                    names[k] +
                    " · Alt + " +
                    (k === "task" ? 1 : 2) +
                    "\n" +
                    hint,
                  label: (
                    <>
                      <Icon />
                      <span className="zen-top-name">{names[k]}</span>
                      <span
                        className="zen-count"
                        aria-label={names[k] + "待处理 " + (total ?? "未知")}
                      >
                        {total ?? (busy ? "…" : "—")}
                      </span>
                    </>
                  ),
                };
              })}
            />
          )}
          <IconButton
            title={session ? "刷新任务和 Bug" : status + " · 前往禅道连接"}
            disabled={busy || z.connecting}
            onClick={session ? () => void z.load("refresh") : settings}
          >
            {session ? (
              <RefreshCw className={busy ? "animate-spin" : ""} />
            ) : (
              <Settings2 />
            )}
          </IconButton>
          {(old || error || !session) && (
            <HoverTip content={hint}>
              <span className="zen-status" role="status">
                {old
                  ? "旧数据"
                  : error
                    ? "异常"
                    : z.connecting
                      ? "认证中"
                      : configured
                        ? "未登录"
                        : "未配置"}
              </span>
            </HoverTip>
          )}
          {!!z.selected.length && (
            <HoverTip content={"管理已选 " + z.selected.length + " 条"}>
              <button
                className="mini zen-selected"
                onClick={() => choose(kind, true)}
                aria-label={"管理已选 " + z.selected.length + " 条"}
              >
                <ListChecks />
                {z.selected.length}
              </button>
            </HoverTip>
          )}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          ref={panel}
          side="bottom"
          align="start"
          sideOffset={10}
          collisionPadding={10}
          aria-label="禅道快捷选择"
          className="zen-popover"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (
              panel.current?.querySelector<HTMLInputElement>(".search input") ??
              panel.current
            )?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (
              !document.querySelector("[role=dialog]:not(.zen-popover)") &&
              (!document.activeElement ||
                document.activeElement === document.body ||
                panel.current?.contains(document.activeElement))
            )
              anchor.current
                ?.querySelectorAll("button")
                [kind === "task" ? 0 : 1]?.focus({ preventScroll: true });
          }}
          onInteractOutside={(e) => {
            const el = e.target;
            if (
              el instanceof Element &&
              (anchor.current?.contains(el) ||
                el.closest(
                  "[role=dialog],[role=listbox],[role=menu],.shade,[data-radix-popper-content-wrapper]",
                ))
            )
              e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (
              // Radix 在捕获阶段收到 Esc，先让手柄取消拖拽，保留面板及当前筛选。
              e.isComposing ||
              panel.current?.querySelector("[data-dragging=true]") ||
              (e.target instanceof HTMLInputElement &&
                e.target.closest(".search") &&
                e.target.value)
            )
              e.preventDefault();
          }}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
