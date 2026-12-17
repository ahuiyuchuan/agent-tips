/**
 * 说明卡解释业务规则。悬停 300ms、点击问号或用键盘激活均可阅读，支持 Esc 和点击外部关闭。
 * @author ahui
 */
import * as Popover from "@radix-ui/react-popover";
import { CircleHelp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** 浮层只展示纯文本，不抢占正在编辑的输入焦点。 */
export function HelpTip({
  title,
  children,
}: {
  title: string;
  children: string;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number>();
  const pinned = useRef(false);
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => stop, []);
  const leave = () => {
    stop();
    if (!pinned.current)
      timer.current = window.setTimeout(() => setOpen(false), 160);
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(v) => {
        stop();
        pinned.current = v;
        setOpen(v);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="help-trigger"
          aria-label={title}
          onPointerEnter={(e) => {
            stop();
            if (e.pointerType === "mouse")
              timer.current = window.setTimeout(() => setOpen(true), 300);
          }}
          onPointerLeave={leave}
          onClick={(e) => {
            if (open && !pinned.current) {
              e.preventDefault();
              pinned.current = true;
              stop();
            }
          }}
        >
          <CircleHelp />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="help-card"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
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
