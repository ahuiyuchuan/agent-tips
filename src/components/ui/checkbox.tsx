/**
 * 复用浏览器的表单、标签和空格键语义，统一绘制显式选择、授权和全选的三态外观。
 * checked 始终由上层业务状态控制，半选只反映当前可见范围，不会自动同意授权。
 * @author ahui
 */
import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";

type Props = Omit<
  ComponentPropsWithoutRef<"input">,
  "type" | "checked" | "defaultChecked"
> & {
  checked: boolean;
  mixed?: boolean;
};

/** 组件卸载后不保留任何勾选记录，支持原生 fieldset 的整组禁用。 */
export function Checkbox({
  checked,
  mixed = false,
  className = "",
  ...props
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = mixed;
  });
  return (
    <input
      {...props}
      type="checkbox"
      ref={input}
      className={"ui-checkbox " + className}
      checked={checked}
      aria-checked={mixed ? "mixed" : checked}
    />
  );
}
