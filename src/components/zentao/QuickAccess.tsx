/**
 * 标题栏只展示同一窗口会话的服务端总数，不读取面板筛选条数。
 * 使用非模态浮层保留标题栏切换、关闭和拖动窗口能力。
 * @author ahui
 */
import { guardLayerEscape } from "../ui/menu-keys";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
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
import { kinds, names, matchesTicket, type Kind } from "../../lib/zentao";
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
      : error
        ? "暂时无法获取待办"
        : !session
          ? "尚未登录"
          : busy
            ? data
              ? "正在刷新，显示上次结果"
              : "正在加载"
            : expired
              ? "正在自动更新工单列表"
              : data
                ? "已连接"
                : "待加载";
  const old = !!data && !!error;
  const hint = [
    "地盘 → 待处理 → 指派给我",
    status,
    data &&
      (old ? "上次成功" : "更新于") +
        " " +
        new Date(data.time).toLocaleString("zh-CN"),
  ]
    .filter(Boolean)
    .join("\n");
  // 按真实触发点回焦。页头分段展开时会卸载，另存原始类型作为后继，不能使用关闭时的筛选类型。
  const purpose = useRef<{
    kind: Kind;
    manage: boolean;
    trigger?: Element | null;
  }>();
  const focusTarget = (manage: boolean) => {
    const root =
      panel.current ?? document.querySelector<HTMLElement>(".zen-panel");
    const target =
      (manage && root?.querySelector<HTMLElement>(".ticket-edit textarea")) ||
      root?.querySelector<HTMLElement>(".search input") ||
      root;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };
  const choose = (k: Kind, selected = false) => {
    z.setKind(k);
    if (selected) z.setShowSelected(true);
    if (!full && !opened) {
      purpose.current = {
        kind: k,
        manage: selected,
        trigger: document.activeElement,
      };
      open();
    } else if (selected) {
      const trigger = document.activeElement;
      requestAnimationFrame(() => {
        if (trigger === document.activeElement && panel.current)
          focusTarget(true);
      });
    } else focusTarget(false);
  };
  const view = z.views[kind];
  // 可见数取当前分页和筛选的交集，不以服务端总数或标题猜测，也不按已选数反复扫描全部待办。
  const selectedVisible = useMemo(() => {
    const links = new Set(
      data?.[kind === "task" ? "tasks" : "bugs"].map((row) => row.link),
    );
    const term = view.query.trim().toLowerCase();
    return z.selected.filter(
      (t) =>
        t.kind === kind &&
        links.has(t.link) &&
        matchesTicket(t, term, view.filter),
    ).length;
  }, [data, kind, view, z.selected]);
  const selectionSummary =
    "管理已选 " +
    z.selected.length +
    " 条，当前可见 " +
    selectedVisible +
    "，需核实 " +
    (error || expired
      ? z.selected.length
      : z.selected.filter((t) => t.warning).length);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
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
  // 全页已有类型、刷新及已选管理。保留 Alt 快捷键监听，但不再生成第二组入口。
  if (full && !opened) return null;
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
          {opened ? (
            // 浮层已经提供任务 / Bug 分组，标题栏只保留关闭入口，避免同一组标签重复出现。
            <IconButton title="关闭禅道选择" onClick={close}>
              <X />
            </IconButton>
          ) : (
            <SegmentedControl<Kind>
              label="禅道快捷入口"
              className="stage-list zen-top"
              value={undefined}
              onValueChange={choose}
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
          {!opened && (
            <IconButton
              title={session ? "刷新任务和 Bug" : "前往任务来源"}
              disabled={busy || z.connecting}
              aria-busy={busy || z.connecting}
              disabledHint={
                z.connecting ? "正在认证，请稍候" : "正在刷新任务和 Bug"
              }
              onClick={session ? () => void z.load("refresh") : settings}
            >
              {session ? (
                <RefreshCw className={busy ? "animate-spin" : ""} />
              ) : (
                <Settings2 />
              )}
            </IconButton>
          )}
          {!opened && (old || error || !session) && (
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
          {!!z.selected.length && !z.restricted && (
            <HoverTip content={selectionSummary}>
              <button
                className="mini zen-selected"
                onClick={() => choose(kind, true)}
                aria-label={selectionSummary}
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
            purpose.current ??= {
              kind,
              manage: false,
              trigger: document.activeElement,
            };
            focusTarget(purpose.current.manage);
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const origin = purpose.current;
            purpose.current = undefined;
            if (
              !origin ||
              document.querySelector("[role=dialog]:not(.zen-popover)") ||
              (document.activeElement &&
                document.activeElement !== document.body &&
                !panel.current?.contains(document.activeElement) &&
                !anchor.current?.contains(document.activeElement))
            )
              return;
            const trigger = origin.trigger;
            const fallback =
              anchor.current?.querySelectorAll<HTMLElement>(".zen-top button")[
                origin.kind === "task" ? 0 : 1
              ];
            const target = origin.manage
              ? anchor.current?.querySelector<HTMLElement>(".zen-selected")
              : trigger instanceof HTMLElement &&
                  trigger.isConnected &&
                  trigger !== document.body &&
                  !trigger.matches(":disabled")
                ? trigger
                : undefined;
            (target ?? fallback)?.focus({ preventScroll: true });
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
              guardLayerEscape(e) ||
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
