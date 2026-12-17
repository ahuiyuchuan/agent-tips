/**
 * 统一设置开关。轨道与点击热区分离，在密集行中仍支持键盘切换。
 * @author ahui
 */
import * as Primitive from "@radix-ui/react-switch";
/** 由持久化偏好控制，写入失败时保留上次成功状态。 */
export function Switch({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id?: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Primitive.Root
      id={id}
      aria-label={label}
      className="ui-switch"
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
    >
      <Primitive.Thumb />
    </Primitive.Root>
  );
}
