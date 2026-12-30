/**
 * 快速写入不需要让整列操作闪烁。这个状态只控制列表外观，业务入口仍在提交当帧互斥。
 * @author ahui
 */
import { useEffect, useState } from "react";

/** @returns 等待连续超过 300 毫秒时显示禁用，完成时立即恢复。切换或卸载会取消旧计时。 */
export function useDelayedFlag(pending: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pending) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), 300);
    return () => window.clearTimeout(timer);
  }, [pending]);
  return pending && visible;
}
