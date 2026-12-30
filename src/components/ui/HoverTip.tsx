/**
 * 鼠标悬停或键盘聚焦立即展示动作名称。使用 Portal 避免被卡片或滚动区域裁切。
 * @author ahui
 */
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactElement,
} from "react";
import { guardLayerEscape } from "./menu-keys";
import { useTipFocus } from "./tip-focus";
import { previewText } from "../../lib/privacy";

/** 简短动作或禁用原因。风险和错误仍由业务页面直接说明。 */
export function HoverTip({
  content,
  overflowOnly = false,
  delay = 0,
  side = "bottom",
  children,
}: {
  /** 长模板允许按需生成摘要，关闭时不解析非可见内容。 */
  content: string | (() => string);
  overflowOnly?: boolean;
  delay?: number;
  side?: "top" | "bottom" | "right" | "left";
  children: ReactElement;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const dismiss = useCallback(() => setOpen(false), []);
  const disabled = !!children.props.disabled;
  // 仅在真正显示摘要或提供禁用说明时检查。不可见的列表项不应提前求值或扫描正文。
  const raw =
    open || (disabled && !overflowOnly)
      ? typeof content === "string"
        ? content
        : content()
      : "";
  const text = raw.trim() ? previewText(raw) : "";
  const visible = open && !!text;
  const keyboardFocus = useTipFocus(visible, dismiss);
  // 切换页面会保留列表 DOM。页面隐藏或文案为空时清理，刷新、收藏等状态原位切换提示文字。
  useLayoutEffect(() => {
    if (open && (!text || ref.current?.closest("[hidden],[inert]"))) dismiss();
  });
  useEffect(() => {
    if (!open) return;
    // 快捷键可在鼠标完全不动时开启弹窗。此时只有新弹窗收到焦点，原按钮不会触发离开。
    const closeOnFocusChange = (event: FocusEvent) => {
      if (
        event.target !== ref.current &&
        !(disabled && event.target === ref.current?.nextElementSibling)
      )
        dismiss();
    };
    document.addEventListener("focusin", closeOnFocusChange);
    return () => document.removeEventListener("focusin", closeOnFocusChange);
  }, [open, disabled, dismiss]);
  return (
    <Tooltip.Root
      delayDuration={delay}
      disableHoverableContent
      open={visible}
      onOpenChange={(next) => {
        const node = ref.current;
        // 延迟提示触发前，可能已打开菜单、开始拖拽，或将同一列表切到后台。
        if (
          next &&
          (!content ||
            !node?.isConnected ||
            node.matches('[aria-haspopup][aria-expanded="true"]') ||
            node.closest('[hidden],[inert],[aria-hidden="true"]') ||
            document.querySelector('[data-dragging="true"]') ||
            (!keyboardFocus() &&
              document.querySelector('.help-card[data-pinned="true"]')))
        )
          return;
        // 长标题、下拉选中项和缩略正文只在真正截断时显示完整值，避免短文本重复提示。
        if (
          next &&
          overflowOnly &&
          node &&
          ![node, ...node.querySelectorAll(".truncate, [data-clip]")].some(
            (el) =>
              el.scrollWidth > el.clientWidth ||
              el.scrollHeight > el.clientHeight,
          )
        )
          return;
        setOpen(next);
      }}
    >
      <Tooltip.Trigger
        asChild
        ref={ref}
        onFocus={(event) => {
          if (!keyboardFocus()) event.preventDefault();
        }}
        onPointerMove={(event) => {
          if (event.buttons) event.preventDefault();
        }}
      >
        {children}
      </Tooltip.Trigger>
      {disabled && !overflowOnly && text && (
        // 禁用按钮保留原生行为及 DOM 身份，避免保存恢复时丢失焦点锚点。
        // 键盘可经相邻的说明节点阅读，焦点框和提示仍定位到原按钮。
        <span
          className="sr-only disabled-tip"
          role="note"
          tabIndex={0}
          aria-disabled="true"
          aria-label={"暂不可用，" + text}
          onFocus={() => {
            if (keyboardFocus()) setOpen(true);
          }}
          onBlur={dismiss}
        />
      )}
      {/* 只挂载有正文的气泡。关闭时连同 Portal 一次卸载，避免在定位与动画开始之间
          清空正文却留下有内边距的外壳，也不为退场保留旧来源的摘要。触发器保持原位。 */}
      {visible && (
        <Tooltip.Portal>
          <Tooltip.Content
            className={
              "hover-tip" +
              (text.length > 28 || text.includes("\n") ? " long-tip" : "")
            }
            side={side}
            sideOffset={6}
            collisionPadding={8}
            onEscapeKeyDown={(event) => {
              guardLayerEscape(event);
              event.stopPropagation();
            }}
          >
            {text}
          </Tooltip.Content>
        </Tooltip.Portal>
      )}
    </Tooltip.Root>
  );
}
/** title 用于浮层，不传给原生按钮。读屏名称可单独补充记录名，禁用原因只在禁用期间展示。 */
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    title: string;
    disabledHint?: string;
  }
>(function IconButton(
  { title, disabledHint, className = "icon", ...props },
  ref,
) {
  return (
    <HoverTip content={props.disabled && disabledHint ? disabledHint : title}>
      <button
        type="button"
        className={className}
        ref={ref}
        aria-label={title}
        {...props}
      />
    </HoverTip>
  );
});
