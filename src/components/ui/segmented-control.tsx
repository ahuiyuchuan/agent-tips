/**
 * 页内单选与整页切换共用键盘操作和测量逻辑。页签用下划线，分段控件用小阴影选中块。
 * @author ahui
 */
import { HoverTip } from "./HoverTip";
import type { ReactNode } from "react";
import { SegmentThumb, useSlidingIndicator } from "./sliding-indicator";

interface Props<T extends string> {
  label: string;
  value: T | undefined;
  items: readonly {
    value: T;
    label: ReactNode;
    hint?: string;
    disabled?: boolean;
  }[];
  onValueChange: (value: T) => void;
  onRepeat?: () => void;
  className?: string;
  children?: ReactNode;
}

/** 用实际值标记选中项。自定义模板没有预设阶段时不强行高亮；重复激活当前项不会重置表单或筛选条件。 */
export function SegmentedControl<T extends string>({
  label,
  value,
  items,
  onValueChange,
  onRepeat,
  className = "stage-list",
  children,
}: Props<T>) {
  const ref = useSlidingIndicator(
    value,
    JSON.stringify(items.map((item) => item.value)),
  );
  return (
    <div
      ref={ref}
      className={"segments " + className}
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey
        )
          return;
        const key = event.key;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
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
        buttons[next].focus({ preventScroll: true });
        buttons[next].click();
      }}
    >
      <SegmentThumb />
      {items.map((item) => {
        const button = (
          <button
            type="button"
            key={item.value}
            disabled={item.disabled}
            aria-pressed={value === item.value}
            onClick={() => {
              if (value !== item.value) onValueChange(item.value);
              else onRepeat?.();
            }}
          >
            {item.label}
          </button>
        );
        return item.hint ? (
          <HoverTip key={item.value} content={item.hint} delay={320}>
            {button}
          </HoverTip>
        ) : (
          button
        );
      })}
      {children}
    </div>
  );
}
