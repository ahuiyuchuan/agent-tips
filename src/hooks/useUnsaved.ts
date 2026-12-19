/** 用编辑器实际差异登记关闭保护，不收集任何字段值或凭据。@author ahui */
import { useLayoutEffect, useRef } from "react";
const editors = new Map<object, string>();
/** 保留各表单原有 Esc/返回逻辑，桌面退出只问一次最上层，再处理工作台。 */
export function useUnsaved(changed: boolean, label: string) {
  const key = useRef({}).current;
  useLayoutEffect(() => {
    if (changed) editors.set(key, label);
    return () => {
      editors.delete(key);
    };
  }, [key, changed, label]);
}
/** 最后登记的表单位于前面。取消退出不重置任何表单。 */
export function pendingEditors() {
  return [...editors.values()].reverse();
}
