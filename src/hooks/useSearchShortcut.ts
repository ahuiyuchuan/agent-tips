/**
 * 前台监听只响应当前窗口。后台由桌面服务判定手势，页面只接收一次唤起通知。
 * 两者均不接管系统按键，也不向已打开的业务弹窗注入快捷操作。
 * @author ahui
 */
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { toast } from "sonner";
import { doubleShift } from "../lib/shortcuts";

// 监听器由整个窗口共享。恢复出厂设置会重建工作台，旧订阅的释放必须排在新订阅之前。
let queue = Promise.resolve();
type Status = "off" | "registering" | "active" | "failed" | "unavailable";

/**
 * @param enabled 只控制桌面后台监听，关闭后仍可在前台唤起。
 * @param canOpen 工作台是否空闲，在捕获外部焦点前和真正显示搜索时各检查一次。
 * @param open 展示搜索。仅后台唤起时传入用于还原原窗口的焦点序号。
 * @returns 设置页所示的桌面监听状态。启用失败时保留应用内搜索。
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
    let opening = false;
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
      // 后台再次唤起已打开的搜索时保留查询词。其余弹窗和选择器继续独占焦点。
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
      if (opening || composing || (event.key === "Shift" && blocked())) {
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
    const foreground = async () => {
      if (opening || blocked(true)) return;
      opening = true;
      try {
        const focus = await invoke<number | null>("capture_search_focus").catch(
          () => null,
        );
        if (blocked(true)) return;
        const target = getCurrentWindow();
        await target.unminimize();
        await target.show();
        await target
          .setFocus()
          .catch(() =>
            toast.info("搜索已打开，若窗口未置前请使用应用内搜索入口"),
          );
        if (!blocked(true)) current.current.open(focus ?? undefined);
      } catch {
        if (!disposed) toast.error("无法显示搜索窗口，请使用应用内搜索入口");
      } finally {
        opening = false;
      }
    };

    let unlisten: UnlistenFn | undefined;
    let started = false;
    const desktop = enabled && isTauri();
    if (!desktop) setStatus(enabled ? "unavailable" : "off");
    else {
      setStatus("registering");
      queue = queue
        .then(async () => {
          if (disposed) return;
          unlisten = await listen("agent-tips:double-shift", () => {
            if (started && !disposed) void foreground();
          });
          if (disposed) return;
          await invoke("set_double_shift", { enabled: true });
          started = true;
          if (!disposed) setStatus("active");
        })
        .catch(() => {
          if (!disposed) {
            setStatus("failed");
            toast.error("桌面全局搜索启用失败，仍可在应用内搜索。");
          }
        });
    }
    return () => {
      disposed = true;
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      interrupts.forEach((name) =>
        window.removeEventListener(name, interrupt, true),
      );
      if (desktop)
        queue = queue
          .then(async () => {
            try {
              if (started) await invoke("set_double_shift", { enabled: false });
            } finally {
              unlisten?.();
            }
          })
          .catch(() => {
            toast.error("桌面全局搜索未能停止，请重启应用");
          });
    };
  }, [enabled]);
  return status;
}
