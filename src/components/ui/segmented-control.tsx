/**
 * 页内模式选择及分类筛选。选中项是按下的按钮，切换整个页面使用 PageTabs。
 * @author ahui
 */
import { HoverTip } from "./HoverTip";
import type { ReactNode } from "react";
import { navigateSelection, useSlidingIndicator } from "./sliding-indicator";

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
  const ref = useSlidingIndicator(value, items);
  return (
    <div
      ref={ref}
      className={"segments " + className}
      role="group"
      aria-label={label}
      onKeyDown={navigateSelection}
    >
      <span className="segment-indicator" aria-hidden="true" />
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
          <HoverTip key={item.value} content={item.hint}>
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
