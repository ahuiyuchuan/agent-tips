/**
 * 鼠标悬停或键盘聚焦立即展示动作名称。使用 Portal 避免被卡片或滚动区域裁切。
 * @author ahui
 */
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  forwardRef,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactElement,
} from "react";
/** 提示只解释操作，禁用原因和错误应直接显示在页面上。 */
export function HoverTip({
  content,
  overflowOnly = false,
  delay = 0,
  side = "top",
  children,
}: {
  /** 长模板允许按需生成摘要，关闭时不解析非可见内容。 */
  content: string | (() => string);
  overflowOnly?: boolean;
  delay?: number;
  side?: "top" | "right" | "left";
  children: ReactElement;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const text = typeof content === "string" ? content : open ? content() : "";
  return (
    <Tooltip.Root
      delayDuration={delay}
      disableHoverableContent
      open={open}
      onOpenChange={(next) => {
        const node = ref.current;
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
      <Tooltip.Trigger asChild ref={ref}>
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className={
            "hover-tip" +
            (text.length > 28 || text.includes("\n") ? " long-tip" : "")
          }
          side={side}
          sideOffset={5}
          collisionPadding={6}
        >
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
/** 使用同一份短文案提供辅助名称和浮层，避免与原生 title 重叠。 */
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { title: string }
>(function IconButton({ title, className = "icon", ...props }, ref) {
  return (
    <HoverTip content={title}>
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
