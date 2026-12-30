/**
 * 统一设置开关。轨道与点击热区分离，在密集行中仍支持键盘切换。
 * @author ahui
 */
import * as Primitive from "@radix-ui/react-switch";
/** 由持久化偏好控制，写入失败时保留上次成功状态。 */
export function Switch({
  id,
  label,
  describedBy,
  checked,
  disabled,
  onChange,
}: {
  id?: string;
  label: string;
  /** 无法读取状态等需要区别于「已关闭」的说明，引用同一行或本组已有的错误元素。 */
  describedBy?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Primitive.Root
      id={id}
      aria-label={label}
      aria-describedby={describedBy}
      className="ui-switch"
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
    >
      <Primitive.Thumb />
    </Primitive.Root>
  );
}
