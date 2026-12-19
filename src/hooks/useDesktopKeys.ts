/**
 * 桌面操作以当前可见的最上层业务区域为准，输入法、已有弹层和编辑器保留自己的快捷键。
 * @author ahui
 */
import { useEffect, useRef } from "react";
import { stepZoom } from "../lib/interfacePrefs";

/** 按物理键兼容小键盘及不同布局，优先使用实际字符。 */
export function useDesktopKeys(
  general: () => void,
  back?: () => void,
  enabled = true,
) {
  const handlers = useRef({ general, back });
  handlers.current = { general, back };
  useEffect(() => {
    if (!enabled) return;
    // 某些 Windows 输入环境下，WebView2 只收到 Ctrl + 逗号的松开事件。
    // 仅允许在本窗口从 Ctrl 开始、目标未变且没有收到逗号按下的手势补触发一次。
    // 捕获阶段先撤销旧记录，防止编辑器消费按下事件后又被松开事件穿透。
    let controlTarget: EventTarget | null = null;
    const disarm = () => {
      controlTarget = null;
    };
    const track = (event: KeyboardEvent) => {
      controlTarget =
        event.key === "Control" &&
        !event.repeat &&
        !event.isComposing &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        event.keyCode !== 229
          ? event.target
          : null;
    };
    const shortcut = (event: KeyboardEvent) => {
      if (event.type === "keyup") {
        const armed = !!controlTarget && controlTarget === event.target;
        disarm();
        if (!armed || !event.ctrlKey) return;
      }
      if (event.defaultPrevented || event.altKey) return;
      const ctrl = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const escape = key === "escape" && !ctrl && !event.shiftKey;
      if (!escape && !ctrl) return;
      const zoom =
        key === "+" || key === "=" || event.code === "NumpadAdd"
          ? 1
          : key === "-" || event.code === "NumpadSubtract"
            ? -1
            : key === "0" || event.code === "Numpad0"
              ? 0
              : undefined;
      const search = !event.shiftKey && key === "f";
      const settings =
        !event.shiftKey &&
        (key === "," ||
          key === "，" ||
          event.code === "Comma" ||
          event.keyCode === 188);
      if (event.type === "keyup" && !settings) return;
      if (!escape && !search && !settings && zoom === undefined) return;
      if (!escape) event.preventDefault();
      if (event.isComposing || event.keyCode === 229 || event.repeat) return;
      if (!escape && zoom !== undefined) {
        stepZoom(zoom);
        return;
      }
      if (
        document.querySelector(
          '[role="alertdialog"],[role="menu"],[role="listbox"],[data-dragging=true]',
        )
      )
        return;
      const dialog = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="dialog"]:not([hidden],[aria-hidden="true"])',
        ),
      ).at(-1);
      if (search) {
        const field = Array.from(
          (dialog ?? document).querySelectorAll<HTMLInputElement>(
            '[role="search"] input:not(:disabled),input[type="search"]:not(:disabled)',
          ),
        ).find(
          (node) =>
            !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
            getComputedStyle(node).visibility !== "hidden" &&
            (!node.checkVisibility || node.checkVisibility()),
        );
        field?.focus();
        field?.select();
        return;
      }
      if (
        dialog ||
        (escape && document.querySelector('[role="tooltip"]')) ||
        document.querySelector('[data-search-blocked="true"]:not(.settings)')
      )
        return;
      if (settings) {
        if (!(
          event.target instanceof Element &&
          event.target.closest('input[type="password"],[contenteditable=true]')
        ))
          handlers.current.general();
      } else if (escape && handlers.current.back) {
        event.preventDefault();
        handlers.current.back();
      }
    };
    window.addEventListener("keydown", track, true);
    window.addEventListener("keydown", shortcut);
    window.addEventListener("keyup", shortcut);
    window.addEventListener("blur", disarm);
    window.addEventListener("compositionstart", disarm, true);
    window.addEventListener("pointerdown", disarm, true);
    return () => {
      window.removeEventListener("keydown", track, true);
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("keyup", shortcut);
      window.removeEventListener("blur", disarm);
      window.removeEventListener("compositionstart", disarm, true);
      window.removeEventListener("pointerdown", disarm, true);
    };
  }, [enabled]);
}
