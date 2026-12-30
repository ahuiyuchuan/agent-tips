/**
 * 桌面操作以当前可见的最上层业务区域为准，输入法、已有弹层和编辑器保留自己的快捷键。
 * @author ahui
 */
import { useEffect, useRef } from "react";
import { stepZoom } from "../lib/interfacePrefs";

/**
 * 只有实际移动焦点的导航键才切换到键盘模式，中文选字和文本域的光标编辑沿用原生提示。
 * 每个窗口由 App 注册一次，切换设置页时不重置；根组件卸载时解除捕获监听。
 */
export function useInputModality() {
  useEffect(() => {
    const root = document.documentElement;
    const keys = new Set([
      "Tab",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ]);
    const keyboard = (event: KeyboardEvent) => {
      if (
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        keys.has(event.key)
      )
        root.dataset.keyboard = "";
    };
    const pointer = () => {
      delete root.dataset.keyboard;
    };
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("pointerdown", pointer, true);
    return () => {
      pointer();
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("pointerdown", pointer, true);
    };
  }, []);
}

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
      // WebView 仍会将 Shift+Enter 或持续按住的回车转换为按钮点击，光靠业务快捷键判断挡不住。
      // 仅保护可激活控件。编辑框保留换行、选区与组词，标准复制键仍交给当前工作台或顶层弹窗。
      const target = event.target;
      if (
        (event.key === "Enter" || event.key === " ") &&
        target instanceof Element &&
        target.closest(
          'button,a[href],summary,[role="button"],[role="switch"],[role="checkbox"]',
        ) &&
        !target.closest("input,textarea,[contenteditable=true]")
      ) {
        const append =
          event.key === "Enter" &&
          event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !!target.closest('[aria-keyshortcuts~="Shift+Enter"]');
        if (
          event.repeat ||
          event.keyCode === 229 ||
          event.isComposing ||
          event.altKey ||
          (event.shiftKey && !append) ||
          (event.ctrlKey && event.metaKey) ||
          (event.key === " " && (event.ctrlKey || event.metaKey))
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      }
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
      if (
        event.defaultPrevented ||
        event.altKey ||
        (event.ctrlKey && event.metaKey)
      )
        return;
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
