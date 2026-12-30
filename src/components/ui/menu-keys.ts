/**
 * 行操作、资料和文本菜单共用键盘规则。只拦截会误触发业务动作的按键，导航与聚焦交还给 Radix。
 * @author ahui
 */
import type { KeyboardEvent as ReactKeyEvent } from "react";

/**
 * Radix 浮层在捕获阶段先于输入框处理 Esc。只允许独立且首次按下的 Esc 继续交给当前层。
 * @param event 浮层的原生键盘事件。输入法候选、长按和其他组合键均不跨层取消。
 * @returns 已保护当前浮层时为 true。普通 Esc 仍由各层按搜索、编辑或确认规则处理。
 */
export function guardLayerEscape(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.metaKey
  ) {
    event.preventDefault();
    return true;
  }
  return false;
}

/**
 * 部分 WebView 不会为键盘菜单键产生 contextmenu 事件。按当前控件的可见位置打开已有菜单，
 * 阻止原生重复触发。目标必须属于当前触发器，避免嵌套浮层沿 React 父链打开第二个菜单。
 * @param event 接收键盘事件的菜单触发器或其中的可聚焦元素
 * @param owner 默认只处理触发器自身的 DOM 子树。全局文本菜单可以指定已核实的前台输入框，
 * 让通过 Portal 挂载的编辑器也能接收菜单键。工单、资料等局部菜单保留原触发器边界。
 */
export function openContextMenu(
  event: ReactKeyEvent<HTMLElement>,
  owner: HTMLElement = event.currentTarget,
) {
  const target = event.target;
  if (
    event.defaultPrevented ||
    !(
      (event.key === "F10" && event.shiftKey) ||
      (event.key === "ContextMenu" && !event.shiftKey)
    ) ||
    !(target instanceof HTMLElement) ||
    !owner.contains(target) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  if (event.repeat) return;
  const box = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      // 多行正文可高于滚动区，底边可能位于窗口之外。锚点取与视口相交部分的中点，
      // 为两边留出空间，具体方向和碰撞避让仍由 Radix 负责。
      clientX:
        (Math.max(0, box.left) + Math.min(window.innerWidth, box.right)) / 2,
      clientY:
        (Math.max(0, box.top) + Math.min(window.innerHeight, box.bottom)) / 2,
    }),
  );
}

/**
 * 组词确认、长按和带修饰键的回车或空格不能落到菜单动作上。
 * @param event 在菜单内容捕获阶段检查的按键，方向键、Home、End 仍可连续导航
 */
export function guardMenuAction(event: ReactKeyEvent<HTMLElement>) {
  if (
    (event.key === "Enter" || event.key === " ") &&
    (event.repeat ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey)
  ) {
    event.preventDefault();
    event.stopPropagation();
  }
}
