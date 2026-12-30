/**
 * 列表重排会卸载跨组的旧节点。只在目标存在时继续原动作，绝不按同名、正文或旧下标推断对象。
 * @author ahui
 */
import { builderViewport, revealItem } from "../components/ui/scroll";
import { useLayoutEffect, useRef, type MouseEvent } from "react";

/**
 * @param records 本次可排序的原始记录集，提交后由持有者替换。
 * @param waiting 正在等待写入的可见状态，控件真正恢复可用后才能交还键盘焦点。
 * @returns 在发起收藏、删除或复制时记录当前按钮和提交结果。重新复制历史的目标取自本次提交的 ID。
 */
export function useRowAnchor(records: readonly unknown[], waiting = false) {
  const pending = useRef<{
    records: readonly unknown[];
    restore: () => void;
    cancel: () => void;
  }>();
  useLayoutEffect(() => () => pending.current?.cancel(), []);
  useLayoutEffect(() => {
    const task = pending.current;
    if (!task || waiting || records === task.records) return;
    task.cancel();
    task.restore();
  }, [records, waiting]);
  return (
    event: MouseEvent<HTMLButtonElement>,
    saved: Promise<boolean> | void,
    nextId?: string,
  ) => {
    const control = event.currentTarget;
    const row = control.closest<HTMLElement>("[data-row-id]");
    const list =
      row && (builderViewport(row) ?? row.closest<HTMLElement>(".scroll"));
    if (!row || !list || waiting) return;
    const id = nextId ?? row.dataset.rowId;
    const keyboard = event.detail === 0 && document.activeElement === control;
    const rows = () =>
      Array.from(list.querySelectorAll<HTMLElement>("[data-row-id]"));
    const before = rows();
    const i = before.indexOf(row);
    const nearby = before[i + 1] ?? before[i - 1];
    const offset = nearby?.getBoundingClientRect().top;
    // 只跟随实际写入。列表可能保持同一引用直至下次无关操作，不能让失败请求在那时抢回焦点。
    // 动态排序本身也可能触发 scroll，故仅响应用户发起的下一次手势或导航。
    pending.current?.cancel();
    const controller = new window.AbortController();
    const cancel = () => {
      controller.abort();
      if (pending.current?.cancel === cancel) pending.current = undefined;
    };
    for (const name of [
      "wheel",
      "touchmove",
      "pointerdown",
      "keydown",
      "focusin",
    ])
      document.addEventListener(name, cancel, {
        capture: true,
        passive: true,
        signal: controller.signal,
      });
    saved?.then((success) => {
      if (!success) cancel();
    }, cancel);
    pending.current = {
      records,
      cancel,
      restore: () => {
        // 调用方仍在当前列表且用户没有另选控件。再次输入、打开浮层或主动滚动时不抢回。
        if (
          !list.isConnected ||
          list.closest('[hidden],[inert],[aria-hidden="true"]') ||
          (document.activeElement !== control &&
            document.activeElement !== document.body)
        )
          return;
        const after = rows();
        const neighbor =
          nearby && after.find((n) => n.dataset.rowId === nearby.dataset.rowId);
        if (!keyboard) {
          // 浏览器可能按首条可见记录自动补偿插入高度，滚动量变化并不能证明用户已滚动。
          // 上面的真实手势已会取消跟随，这里只校正原邻项实际剩余的位移，避免补偿两次。
          if (neighbor && offset !== undefined) {
            const delta = neighbor.getBoundingClientRect().top - offset;
            if (delta) list.scrollTop += delta;
          }
          return;
        }
        const target = after.find((n) => n.dataset.rowId === id);
        // 删除后或取消收藏导致目标不再可见，优先回到相邻的只读入口，不把焦点交给下一个删除键。
        const action =
          target &&
          Array.from(
            target.querySelectorAll<HTMLButtonElement>(
              "button[data-row-action]:not(:disabled)",
            ),
          ).find(
            (button) => button.dataset.rowAction === control.dataset.rowAction,
          );
        const safe =
          action ??
          (target ?? neighbor)?.querySelector<HTMLButtonElement>(
            'button[data-row-action="open"]',
          ) ??
          list.parentElement?.querySelector<HTMLInputElement>(".search input");
        safe?.focus({ preventScroll: true });
        if (safe && list.contains(safe)) {
          const bar = safe
            .closest(".fragment-picker")
            ?.querySelector<HTMLElement>(".fragment-toolbar");
          revealItem(
            list,
            safe,
            bar && getComputedStyle(bar).position === "sticky"
              ? bar.offsetHeight
              : 0,
          );
        }
      },
    };
  };
}

/**
 * 供同步增删的持有者在提交列表变化时指定安全的后继控件。弹窗确认在真正移除时调用，
 * 等 React 更新完节点再解析目标，避免焦点落到已卸载的按钮或相邻的删除入口。
 * @returns 登记本次重绘后的目标。写入中的异步场景仍用记录版本和稳定 ID 校验。
 */
export function useListFocus() {
  const pending = useRef<{
    owner: Element | null;
    find: () => HTMLElement | null | undefined;
  }>();
  useLayoutEffect(() => {
    const task = pending.current;
    if (!task) return;
    pending.current = undefined;
    const active = document.activeElement;
    if (
      active !== document.body &&
      active !== task.owner &&
      !active?.matches('[role="dialog"]')
    )
      return;
    const target = task.find();
    if (
      !target?.isConnected ||
      target.matches(":disabled") ||
      target.closest("[hidden],[inert]")
    )
      return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });
  return (find: () => HTMLElement | null | undefined) => {
    pending.current = { owner: document.activeElement, find };
  };
}
