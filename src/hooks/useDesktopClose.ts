/**
 * 保持窗口关闭订阅稳定。普通关闭先判断托盘，真正的退出才执行编辑器与草稿保护。
 * @author ahui
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type MutableRefObject,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { currentDesktopWindow } from "../lib/windowPreferences";
import { toast } from "sonner";

/**
 * @param allowClose 用户明确放弃修改或保存成功后，只放行下一次退出，不再隐藏到托盘。
 * @param prevent 本次关闭应当停止时返回 true，例如正在写盘或已经展示了确认界面。
 */
export function useDesktopClose(
  allowClose: MutableRefObject<boolean>,
  prevent: () => boolean,
) {
  const guard = useRef(prevent);
  useLayoutEffect(() => {
    guard.current = prevent;
  });
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let pending = false;
    const off: Array<() => void> = [];
    const track = (subscription: Promise<() => void>) => {
      void subscription
        .then((stop) => {
          if (disposed) stop();
          else off.push(stop);
        })
        .catch(() => {
          if (!disposed)
            toast.error("窗口事件监听失败，请先暂存草稿再退出。", {
              id: "window-events",
            });
        });
    };
    const current = currentDesktopWindow();
    if (!current?.onCloseRequested) return;
    track(
      current.onCloseRequested(async (event) => {
        if (disposed) {
          event.preventDefault();
          return;
        }
        if (allowClose.current) {
          allowClose.current = false;
          return;
        }
        if (pending) {
          event.preventDefault();
          return;
        }
        pending = true;
        try {
          // Tauri 等待此处理器返回后才决定是否销毁。隐藏失败时也阻止销毁，不能悄悄退出。
          const hidden = await invoke<boolean>("desktop_close");
          if (disposed || hidden) {
            event.preventDefault();
          } else if (guard.current()) {
            // 草稿、编辑器和写盘等待共用退出保护。先阻止销毁，再让后台窗口显示当前提示。
            event.preventDefault();
            await invoke("desktop_reveal_close");
          }
        } catch (error) {
          event.preventDefault();
          if (!disposed)
            toast.error(
              typeof error === "string"
                ? error
                : "无法完成关闭，请重试或检查托盘设置。",
              { id: "window-close" },
            );
        } finally {
          pending = false;
        }
      }),
    );
    if (current.listen) {
      track(
        current.listen<string>("agent-tips:window-warning", ({ payload }) => {
          if (!disposed) toast.info(payload, { id: "window-warning" });
        }),
      );
      track(
        current.listen<boolean>("agent-tips:window-active", ({ payload }) => {
          if (!disposed)
            document.documentElement.toggleAttribute(
              "data-window-hidden",
              !payload,
            );
        }),
      );
    }
    return () => {
      disposed = true;
      off.forEach((stop) => stop());
      document.documentElement.removeAttribute("data-window-hidden");
    };
  }, [allowClose]);
}
