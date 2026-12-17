/**
 * 统一测量分段选择和页面页签。首帧、恢复选择和尺寸调整直接定位，仅相邻操作间的选项切换启用滑动。
 * @author ahui
 */
import { useLayoutEffect, useRef } from "react";

/** 容器和所有选项都可能影响位置，例如任务数变化会挪动后一项。指示块本身不参加测量，避免反馈循环。 */
export function useSlidingIndicator(
  value: string | undefined,
  itemsKey: string,
) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const bar = ref.current!;
    const indicator = bar.firstElementChild as HTMLElement;
    const target = bar.querySelector<HTMLElement>(
      'button[aria-pressed="true"]',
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

/** 留在同一 DOM 节点上，连续切换时浏览器可从当前插值继续过渡。 */
export function SegmentThumb() {
  return <span aria-hidden="true" className="segment-indicator" />;
}
