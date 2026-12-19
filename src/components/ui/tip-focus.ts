/**
 * 只在按下导航键到松开键之间，将焦点移动视为键盘阅读意图。
 * 弹窗和菜单自动归还焦点时也会触发 focus；只靠 :focus-visible 无法区别 Esc 回焦。
 * @author ahui
 */
import { useEffect, useLayoutEffect } from "react";

const navigationKeys = new Set([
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
let navigating = false;
let subscribers = 0;
let dismissActive: (() => void) | undefined;

function keyDown(event: KeyboardEvent) {
  navigating =
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    navigationKeys.has(event.key);
}
function reset() {
  navigating = false;
}

/** 同一窗口内所有提示共用一组捕获监听。卸载最后一个提示时清理，不为每行按钮注册全局事件。 */
function subscribe() {
  if (++subscribers === 1) {
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", reset, true);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
  }
  return () => {
    if (--subscribers === 0) {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", reset, true);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
      reset();
    }
  };
}

/**
 * Radix 会协调同类气泡，但问号说明与动作提示是两种独立浮层。新提示显示时结束上一次阅读，
 * 避免从问号直接移到按钮时两层重叠。只登记当前可见层，关闭或卸载立即释放。
 * @param open 当前提示是否显示。
 * @param dismiss 关闭当前提示，并取消可能存在的延时关闭任务。
 * @returns 在焦点事件中读取当前导航意图的函数。按键本身不会让列表重新渲染。
 */
export function useTipFocus(open: boolean, dismiss: () => void) {
  useEffect(subscribe, []);
  useLayoutEffect(() => {
    if (!open) return;
    dismissActive?.();
    dismissActive = dismiss;
    return () => {
      if (dismissActive === dismiss) dismissActive = undefined;
    };
  }, [open, dismiss]);
  return () => navigating;
}
