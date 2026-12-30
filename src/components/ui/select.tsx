/**
 * 全局单选控件。统一处理浮层定位、滚动按钮和选中标记。
 * 空字符串是通用筛选和默认组合的有效值，内部统一加前缀以区别于 Radix 的空占位符。
 * @author ahui
 */
import { guardLayerEscape, guardMenuAction } from "./menu-keys";
import { HoverTip } from "./HoverTip";
import * as SelectPrimitive from "@radix-ui/react-select";
import { ChevronDown, ChevronUp, Check } from "lucide-react";
interface Props {
  /** 和原生输入框一致，把字段标签、无效标记及错误说明关联到实际可聚焦的触发器。 */
  id?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
}

/** 选项存业务 ID，显示独立名称。悬浮层跟随可用空间翻转，长列表可用方向键和文字查找。 */
export function Select({
  label,
  value,
  options,
  onChange,
  className = "",
  placeholder = "请选择",
  disabled,
  ...field
}: Props) {
  const selected = options.find(([id]) => id === value);
  return (
    <SelectPrimitive.Root
      disabled={disabled || !options.length}
      value={selected ? "v" + value : ""}
      onValueChange={(id) => onChange(id.slice(1))}
    >
      <HoverTip content={selected?.[1] ?? placeholder} overflowOnly>
        <SelectPrimitive.Trigger
          {...field}
          className={"field select-trigger " + className}
          aria-label={label}
        >
          <SelectPrimitive.Value data-clip placeholder={placeholder} />
          <SelectPrimitive.Icon asChild>
            <ChevronDown />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
      </HoverTip>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          onEscapeKeyDown={guardLayerEscape}
          onKeyDownCapture={guardMenuAction}
          position="popper"
          collisionPadding={6}
          className="select-popup"
        >
          <SelectPrimitive.ScrollUpButton className="select-scroll">
            <ChevronUp />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="select-viewport">
            {options.map(([id, text]) => (
              <SelectPrimitive.Item
                key={id}
                value={"v" + id}
                textValue={text}
                className="select-option"
              >
                <SelectPrimitive.ItemIndicator className="select-mark">
                  <Check />
                </SelectPrimitive.ItemIndicator>
                <SelectPrimitive.ItemText>{text}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="select-scroll">
            <ChevronDown />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
