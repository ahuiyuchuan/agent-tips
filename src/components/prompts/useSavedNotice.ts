/**
 * 来源抽屉与在线详情的保存反馈需要在模态层内操作。只在各自组件内计时，不影响普通提示。
 * @author ahui
 */
import { useEffect, useState, type HTMLAttributes } from "react";

/**
 * @returns 当前成功结果、发布或清除结果的方法，以及放在反馈区域上的暂停事件。
 *   T 由当前保存动作决定，来源身份核对和本地副本定位仍由调用方完成。
 */
export function useSavedNotice<T>() {
  const [notice, publish] = useState<T>();
  const [holding, setHolding] = useState(false);

  useEffect(() => {
    if (notice === undefined || holding) return;
    const timer = window.setTimeout(() => publish(undefined), 7500);
    return () => window.clearTimeout(timer);
  }, [notice, holding]);

  // 鼠标移出时键盘可能仍停留在操作按钮上，反之亦然。两者都离开后重新给足阅读时间。
  const interactions: HTMLAttributes<HTMLDivElement> = {
    onMouseEnter: () => setHolding(true),
    onMouseLeave: (event) =>
      setHolding(event.currentTarget.contains(document.activeElement)),
    onFocus: () => setHolding(true),
    onBlur: (event) => setHolding(event.currentTarget.matches(":hover")),
  };
  const setNotice = (value: T | undefined) => {
    setHolding(false);
    publish(value);
  };
  return { notice, setNotice, interactions };
}
