/**
 * 统一测量分段选择和页面页签。首帧、恢复选择和尺寸调整直接定位，仅相邻操作间的选项切换启用滑动。
 * @author ahui
 */
import { revealItem } from "./scroll";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

/** 只在同组可用选项之间循环。忽略附加按钮、输入法和修饰键，Home / End 在边界不触发重复操作。 */
export function navigateSelection(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey
  )
    return;
  const { key } = event;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      ':scope > button:is([role="tab"],[aria-pressed]):enabled',
    ),
  );
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const next =
    key === "Home"
      ? 0
      : key === "End"
        ? buttons.length - 1
        : (index + (key === "ArrowRight" ? 1 : -1) + buttons.length) %
          buttons.length;
  if (next === index) return;
  buttons[next].focus({ preventScroll: true });
  buttons[next].click();
}

/** 容器和所有选项都可能影响位置，例如任务数变化会挪动后一项。指示块本身不参加测量，避免反馈循环。 */
export function useSlidingIndicator(
  value: string | undefined,
  items: readonly { value: string }[],
) {
  // 业务页常在渲染时构造选项数组；只有顺序和标识变化才需要重新绑定观察对象。
  const itemsKey = JSON.stringify(items.map((item) => item.value));
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const bar = ref.current!;
    const indicator = bar.firstElementChild as HTMLElement;
    const target = bar.querySelector<HTMLElement>(
      'button[aria-pressed="true"], button[role="tab"][aria-selected="true"]',
    );
    const animate =
      previous.current !== null &&
      previous.current !== target &&
      bar.contains(previous.current);
    previous.current = target;
    if (!target) {
      indicator.hidden = true;
      return;
    }
    indicator.hidden = false;
    // 按钮始终透明，白底仅来自下方的滑块。使用布局坐标避免文字在缩放比例下随合成图层跳动。
    const place = (move: boolean) => {
      // 选中项或密度变化后仅调整本组内部；分段与下划线均使用未滚动的布局坐标。
      revealItem(bar, target);
      const next = {
        left: target.offsetLeft + "px",
        top: target.offsetTop + "px",
        width: target.offsetWidth + "px",
        height: target.offsetHeight + "px",
      };
      if (
        Object.entries(next).every(
          ([key, v]) => indicator.style.getPropertyValue(key) === v,
        )
      )
        return;
      indicator.toggleAttribute(
        "data-slide",
        move && indicator.style.top === next.top,
      );
      Object.assign(indicator.style, next);
    };
    place(animate);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => place(false));
    observer.observe(bar);
    for (const item of bar.querySelectorAll("button")) observer.observe(item);
    return () => observer.disconnect();
  }, [value, itemsKey]);
  return ref;
}
