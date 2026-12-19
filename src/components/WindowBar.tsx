/**
 * 统一桌面标题栏与窗口操作，浏览器预览不调用桌面权限。
 * @author ahui
 */
import { IconButton } from "./ui/HoverTip";
import { Maximize2, Minus, X, type LucideIcon } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import type { ReactNode } from "react";

/** 窗口按钮与业务操作分开，避免将点击按钮识别为拖动窗口。 */
export function WindowBar({
  title,
  icon: Icon,
  children,
  extra,
}: {
  title: string;
  icon: LucideIcon;
  children?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <header data-tauri-drag-region>
      <div className="header-title" data-tauri-drag-region>
        <Icon />
        <h1 data-tauri-drag-region>{title}</h1>
      </div>
      {extra}
      <div className="flex-1 self-stretch min-w-4" data-tauri-drag-region />
      {children && <div className="header-actions">{children}</div>}
      <div className="window-buttons">
        {(
          [
            ["最小化", Minus, "minimize"],
            ["最大化 / 还原", Maximize2, "toggleMaximize"],
            ["关闭窗口", X, "close"],
          ] as const
        ).map(([name, Symbol, method]) => (
          <IconButton
            className="window-action"
            key={method}
            title={name}
            onClick={() => {
              if (isTauri())
                void getCurrentWindow()
                  [method]()
                  .catch(() => toast.error("窗口操作失败"));
              else toast.info("请在桌面端使用窗口控制");
            }}
          >
            <Symbol />
          </IconButton>
        ))}
      </div>
    </header>
  );
}
