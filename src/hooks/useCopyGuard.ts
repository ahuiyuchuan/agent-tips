/**
 * 独立填写、在线预览和工单预览的本次复制有效期。
 * @author ahui
 */
import { useLayoutEffect, useRef, type DependencyList } from "react";

/** 工作台本身按修订号校验。只在局部编辑不会触发外层渲染时附带失效通知。 */
export type CopyGuard = (() => boolean) & { readonly signal?: AbortSignal };

/**
 * @param revision 固定顺序的输入、选择及正文版本。只传对本次结果有影响的稳定值。
 * @returns 在确认复制时取用的校验函数工厂。更改内容后即使改回相同文字，也不能重新激活旧操作。
 * 仅在实际提交时创建信号，离开该轮输入时立即通知外层撤下补记动作。不会尝试撤销已经提交的系统写入。
 */
export function useCopyGuard(revision: DependencyList) {
  const pending = useRef<AbortController>();
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = undefined;
    },
    revision,
  );
  return (): CopyGuard => {
    const { signal } = (pending.current ??= new AbortController());
    return Object.assign(() => !signal.aborted, { signal });
  };
}
