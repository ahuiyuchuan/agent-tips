/**
 * 前台监听只响应当前窗口。托盘搜索由原生菜单主动唤起。
 * 两者均不接管系统按键，也不向已打开的业务弹窗注入快捷操作。
 * @author ahui
 */
import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { doubleShift } from "../lib/shortcuts";
import { currentDesktopWindow } from "../lib/windowPreferences";

type Status = "off" | "registering" | "active" | "failed" | "unavailable";

/**
 * @param enabled 保留旧调用方参数。当前只保留应用内双击 Shift，桌面全局监听不再安装。
 * @param canOpen 工作台是否空闲，菜单和快捷键打开搜索前都会检查。
 * @param open 展示搜索。保留原回调签名，当前不接管外部窗口焦点。
 * @returns 兼容旧设置页的状态值。应用内双击 Shift 始终由本窗口处理。
 */
export function useSearchShortcut(
  enabled: boolean,
  canOpen: () => boolean,
  open: (focus?: number) => void,
) {
  const [status, setStatus] = useState<Status>("off");
  const current = useRef({ canOpen, open });
  current.current = { canOpen, open };
  useEffect(() => {
    let disposed = false;
    let composing = false;
    const gesture = doubleShift();
    const blocked = (background = false) => {
      if (
        disposed ||
        !current.current.canOpen() ||
        document.querySelector(
          '[role="menu"], [data-dragging=true], [data-search-blocked=true]',
        )
      )
        return true;
      // 托盘再次唤起已打开的搜索时保留查询词。其余弹窗和选择器继续独占焦点。
      return Array.from(
        document.querySelectorAll('[role="dialog"],[role="listbox"]'),
      ).some(
        (node) =>
          !background ||
          !(
            node.matches(".search-results") ||
            node.querySelector(".search-results")
          ),
      );
    };
    const key = (event: KeyboardEvent) => {
      if (composing || (event.key === "Shift" && blocked())) {
        gesture.reset();
        return;
      }
      if (gesture.handle(event)) current.current.open();
    };
    const interrupt = (event: Event) => {
      if (event.type !== "pointerdown")
        composing = event.type === "compositionstart";
      gesture.reset();
    };
    const interrupts = [
      "pointerdown",
      "blur",
      "compositionstart",
      "compositionend",
    ];
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    interrupts.forEach((name) =>
      window.addEventListener(name, interrupt, true),
    );
    // 托盘菜单始终可以主动打开搜索，与是否安装桌面按键监听无关。原生菜单已经完成窗口唤回。
    let offTray: (() => void) | undefined;
    if (isTauri()) {
      const target = currentDesktopWindow();
      if (target?.listen)
        void target
          .listen("agent-tips:tray-search", () => {
            if (!disposed && !blocked(true)) current.current.open();
          })
          .then((off) => {
            if (disposed) off();
            else offTray = off;
          })
          .catch(() => {
            if (!disposed)
              toast.error("托盘搜索暂不可用，请使用应用内搜索入口。");
          });
    }
    setStatus(enabled ? "active" : "off");
    return () => {
      disposed = true;
      offTray?.();
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      interrupts.forEach((name) =>
        window.removeEventListener(name, interrupt, true),
      );
    };
  }, [enabled]);
  return status;
}
