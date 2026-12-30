/**
 * 仅调整业务区拥有的滚动位置。直接使用 scrollIntoView 会连带滚动所有祖先，在工作台还可能影响另一栏。
 * @author ahui
 */

/**
 * 单栏的编辑区由外层工作区滚动，双栏则自己滚动。依据当前布局判断，避免在逻辑中重写 CSS 断点。
 * @param item 编辑区或其内部条目
 * @returns 实际负责滚动的容器，离开工作台后返回 null
 */
export function builderViewport(item: Element) {
  const builder = item.closest<HTMLElement>(".builder");
  if (!builder) return null;
  return getComputedStyle(builder).overflowY === "visible"
    ? builder.closest<HTMLElement>(".workspace")
    : builder;
}

/**
 * 在指定容器内以最小位移显露条目。超长条目优先对齐开头，避免滚到正文尾部。
 * @param viewport 只允许调整这一层的水平与垂直偏移
 * @param item 已挂载在容器内的活动项
 * @param inset 需避让的吸顶工具栏高度，单位为 CSS 像素
 */
export function revealItem(viewport: HTMLElement, item: Element, inset = 0) {
  if (
    !viewport.contains(item) ||
    !viewport.clientHeight ||
    !viewport.clientWidth
  )
    return;
  const area = viewport.getBoundingClientRect(),
    row = item.getBoundingClientRect();
  const left = area.left + viewport.clientLeft,
    top = area.top + viewport.clientTop;
  if (viewport.scrollHeight > viewport.clientHeight) {
    const start = row.top - top - inset;
    const end = row.bottom - top - viewport.clientHeight;
    if (start < 0 || end > 0)
      viewport.scrollTop += Math.min(start, Math.max(0, end));
  }
  if (viewport.scrollWidth > viewport.clientWidth) {
    const start = row.left - left;
    const end = row.right - left - viewport.clientWidth;
    if (start < 0 || end > 0)
      viewport.scrollLeft += Math.min(start, Math.max(0, end));
  }
}

/**
 * 提交校验后让控件与对应的行内说明一起可见。先按滚动区的留白避开固定页脚，
 * 再确保实际可编辑的字段没有被过长的错误说明推走。调用前应先挂载说明。
 * @param field 首个错误字段；纯写入失败时没有需修正的字段，不改变焦点
 * @param message 与该字段关联的已渲染错误说明
 */
export function focusFieldError(
  field: HTMLElement | null,
  message: Element | null,
) {
  field?.focus({ preventScroll: true });
  message?.scrollIntoView?.({ block: "nearest" });
  field?.scrollIntoView?.({ block: "nearest" });
}

/**
 * 确认操作失败后只在错误插入时执行一次。短窗先露出失败原因，再把提交期间
 * 丢失或仍落在提交按钮上的焦点退回安全按钮，避免下一次回车再次执行删除或恢复。
 * @param message 当前确认层新出现的行内错误。卸载或被上层确认遮住时不移动焦点。
 */
export function revealConfirmError(message: HTMLElement | null) {
  const dialog = message?.closest('[role="dialog"]');
  if (!message || !dialog || dialog.closest('[aria-hidden="true"],[inert]'))
    return;
  const active = document.activeElement;
  const unsafe =
    !active ||
    active === document.body ||
    active === dialog ||
    (dialog.contains(active) && active.matches(".buttons button"));
  focusFieldError(
    unsafe
      ? dialog.querySelector<HTMLElement>("[data-initial-focus]:not(:disabled)")
      : null,
    message,
  );
}
