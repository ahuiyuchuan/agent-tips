/**
 * 主目录和设置目录共享本机侧栏偏好。只有手动操作才保存，不把窗口缩放产生的临时状态当成偏好。
 * @author ahui
 */
import { useCallback, useEffect, useState } from "react";

export const sidebarKey = "agent-tips.sidebar.collapsed";
const narrow = "(max-width: 959px)";

/** 首次使用时跟随可用窗口宽度；存储不可用时仍支持本窗口切换。 */
export function useSidebarCollapsed() {
  const [manual, setManual] = useState<boolean | undefined>(() => {
    try {
      const value = localStorage.getItem(sidebarKey);
      if (value === "true" || value === "false") return value === "true";
    } catch {
      /* 存储受限时按窗口宽度初始化。 */
    }
  });
  const [compact, setCompact] = useState(() => matchMedia(narrow).matches);
  const collapsed = manual ?? compact;
  const toggle = useCallback(() => {
    const next = !collapsed;
    setManual(next);
    try {
      localStorage.setItem(sidebarKey, String(next));
    } catch {
      /* 本次选择仍在内存中生效。 */
    }
  }, [collapsed]);
  useEffect(() => {
    const media = matchMedia(narrow);
    const resize = () => setCompact(media.matches);
    // 设置页和主工作台分别挂载侧栏，手动恢复偏好后当前侧栏也应立即跟随窗口宽度。
    const reset = () => setManual(undefined);
    window.addEventListener("agent-tips:reset-sidebar", reset);
    media.addEventListener("change", resize);
    return () => {
      window.removeEventListener("agent-tips:reset-sidebar", reset);
      media.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.shiftKey ||
        e.altKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key !== "\\"
      )
        return;
      if (
        document.activeElement?.matches(
          "input, textarea, [contenteditable=true]",
        ) ||
        document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')
      )
        return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [toggle]);
  return { collapsed, toggle };
}
