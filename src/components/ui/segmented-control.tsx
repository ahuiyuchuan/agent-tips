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
    /** 完整名称只在文字确实被截断时显示，焦点仍归分段按钮。 */
    overflowOnly?: boolean;
    disabled?: boolean;
  }[];
  onValueChange: (value: T) => void;
  onRepeat?: () => void;
  /** 小号用于设置面板内的短枚举，默认档保留流程与分类原有空间。 */
  size?: "sm" | "md";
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
  size = "md",
  className = "stage-list",
  children,
}: Props<T>) {
  const ref = useSlidingIndicator(value, items);
  return (
    <div
      ref={ref}
      className={
        "segments " + className + (size === "sm" ? " segments-sm" : "")
      }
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
            data-value={item.value}
            aria-pressed={value === item.value}
            aria-description={item.overflowOnly ? undefined : item.hint}
            onClick={() => {
              if (value !== item.value) onValueChange(item.value);
              else onRepeat?.();
            }}
          >
            {item.label}
          </button>
        );
        return item.hint ? (
          <HoverTip
            key={item.value}
            content={item.hint}
            overflowOnly={item.overflowOnly}
          >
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
