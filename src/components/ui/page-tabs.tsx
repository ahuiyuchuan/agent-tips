/**
 * 页面级导航。页签和面板一一对应，页面负责保留各面板的滚动、搜索及草稿状态。
 * @author ahui
 */
import type { ReactNode } from "react";
import { navigateSelection, useSlidingIndicator } from "./sliding-indicator";

interface Props<T extends string> {
  label: string;
  /** 同一页面内唯一。面板 id 为「前缀-panel-值」，aria-labelledby 为「前缀-tab-值」。 */
  tabPrefix: string;
  items: readonly { value: T; label: ReactNode; disabled?: boolean }[];
  value: T;
  onValueChange: (value: T) => void;
}

/**
 * 用当前页签作为整组唯一的 Tab 入口。原选项不可用时允许从首个可用项进入，
 * 不替用户切换内容，也不把同行工具按钮纳入方向键导航。
 * @param props 页面标签、面板前缀、可用选项、当前页面和切换回调。
 * @returns 带下划线的页签栏，不包含业务面板。
 */
export function PageTabs<T extends string>({
  label,
  tabPrefix,
  items,
  value,
  onValueChange,
}: Props<T>) {
  const ref = useSlidingIndicator(value, items);
  const entry = items.some((item) => item.value === value && !item.disabled)
    ? value
    : items.find((item) => !item.disabled)?.value;
  return (
    <div
      ref={ref}
      role="tablist"
      className="page-tabs"
      aria-label={label}
      onKeyDown={navigateSelection}
    >
      <span className="tab-underline" aria-hidden="true" />
      {items.map((item) => (
        <button
          type="button"
          key={item.value}
          id={tabPrefix + "-tab-" + item.value}
          role="tab"
          aria-controls={tabPrefix + "-panel-" + item.value}
          aria-selected={value === item.value}
          tabIndex={entry === item.value ? 0 : -1}
          disabled={item.disabled}
          onClick={() => {
            if (value !== item.value) onValueChange(item.value);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
