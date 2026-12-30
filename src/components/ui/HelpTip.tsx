/**
 * 说明卡解释业务规则。悬停 300ms 打开、移出 200ms 关闭；键盘导航立即阅读，点击固定。
 * @author ahui
 */
import * as Popover from "@radix-ui/react-popover";
import { CircleHelp } from "lucide-react";
import { useCallback, useLayoutEffect, useId, useRef, useState } from "react";
import { guardLayerEscape } from "./menu-keys";
import { useTipFocus } from "./tip-focus";

/**
 * 说明只接收文本，不承载表单或跳转。阅读时不抢占输入焦点，关闭时也不强行回焦。
 * @param title 简短的业务问题，同时作为问号按钮的无障碍名称。
 * @param side 默认向右展开。紧挨其他操作的工具栏优先向下，空间不足时由浮层自动避让。
 * @param children 规则正文。敏感内容和操作风险不应放在浮层中。
 * @returns 常驻的说明按钮和按需展示的说明卡。
 */
export function HelpTip({
  title,
  side = "right",
  children,
}: {
  title: string;
  side?: "right" | "bottom";
  children: string;
}) {
  const [mode, setMode] = useState<"reading" | "pinned">();
  const description = useId();
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>();
  const stop = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useLayoutEffect(() => stop, [stop]);
  const dismiss = useCallback(() => {
    stop();
    setMode(undefined);
  }, [stop]);
  const keyboardFocus = useTipFocus(!!mode, dismiss);
  // 页签可能保留原页面。Portal 不在隐藏容器内，必须同步收起固定卡片并取消待打开的任务。
  useLayoutEffect(() => {
    if (
      (mode || timer.current !== undefined) &&
      button.current?.closest("[hidden],[inert]")
    )
      dismiss();
  });
  const leave = () => {
    stop();
    if (mode === "reading") timer.current = window.setTimeout(dismiss, 200);
  };
  return (
    <Popover.Root
      open={!!mode}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <span className="sr-only" id={description}>
        {children}
      </span>
      <Popover.Trigger asChild>
        <button
          ref={button}
          type="button"
          className="help-trigger"
          aria-label={title}
          aria-describedby={description}
          aria-haspopup={false}
          onPointerEnter={(e) => {
            stop();
            if (mode || e.pointerType === "touch" || e.buttons) return;
            const trigger = e.currentTarget;
            timer.current = window.setTimeout(() => {
              timer.current = undefined;
              // 切换页面、弹出对话框后，后台仍挂载的说明按钮不能再打开浮层。
              if (
                !trigger.closest('[hidden],[inert],[aria-hidden="true"]') &&
                !document.querySelector('.help-card[data-pinned="true"]')
              )
                setMode("reading");
            }, 300);
          }}
          onPointerLeave={leave}
          onFocus={() => {
            if (!keyboardFocus() || mode === "pinned") return;
            stop();
            setMode("reading");
          }}
          onBlur={() => {
            if (mode !== "pinned") dismiss();
          }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            // 悬停打开后第一次点击仍是固定，避免触发器把刚读到的说明切回关闭。
            e.preventDefault();
            stop();
            setMode(mode === "pinned" ? undefined : "pinned");
          }}
        >
          <CircleHelp aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="help-card"
          role="tooltip"
          data-pinned={mode === "pinned"}
          side={side}
          align="start"
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(event) => {
            guardLayerEscape(event);
            event.stopPropagation();
          }}
          onPointerEnter={stop}
          onPointerLeave={leave}
        >
          <strong>{title}</strong>
          <p>{children}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
