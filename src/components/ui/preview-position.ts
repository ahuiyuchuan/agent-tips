/**
 * 正文的阅读位置只用生成器的 UTF-16 区间和浏览器实际换行计算，不按内容搜索相似的片段。
 * @author ahui
 */

/** 指定字符相对可读区顶边的位置，来源标题由 CSS 绘制，不参与字符计数。 */
export interface ReadingPosition {
  offset: number;
  inset: number;
}

/**
 * 从纯文本节点取得按原文编号的单字符范围。遇到非正文 DOM 或无法测量的环境时交由调用方安全回退。
 * @param body 当前预览的纯文本容器
 * @param text 生成器输出，必须和 DOM 文本逐字符一致
 * @returns 读取某个 UTF-16 位置的矩形或 undefined，不改变系统或页面选区
 */
function textRects(body: HTMLElement, text: string) {
  if (!text || body.textContent !== text) return;
  const range = document.createRange();
  if (!range.getBoundingClientRect) return;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: { node: Node; start: number; end: number }[] = [];
  let start = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (length) nodes.push({ node, start, end: start + length });
    start += length;
  }
  return (offset: number) => {
    const item = nodes.find((entry) => entry.end > offset);
    if (!item) return;
    range.setStart(item.node, offset - item.start);
    range.setEnd(item.node, offset - item.start + 1);
    return range.getBoundingClientRect();
  };
}

/**
 * 只在用户主动展开或编辑时测量。优先采用仍在视口内的定位目标，否则使用当前首行。
 * @param panel 当前预览滚动容器
 * @param text 当前完整正文
 * @param located 用户最后点名的来源块
 * @returns 阅读位置。视口不可测量时只保留能确定的来源起点
 */
export function readPosition(
  panel: HTMLElement,
  text: string,
  located?: HTMLElement,
): ReadingPosition {
  const rect = panel.getBoundingClientRect();
  const outer = panel.closest(".workspace")?.getBoundingClientRect();
  const top = Math.max(rect.top, outer?.top ?? rect.top);
  const bottom = Math.min(rect.bottom, outer?.bottom ?? rect.bottom);
  if (located && panel.contains(located)) {
    const block = located.getBoundingClientRect();
    if ((block.top >= top - 1 && block.top < bottom) || !panel.clientHeight)
      return { offset: Number(located.dataset.sourceStart), inset: 0 };
  }
  const fallback = { offset: 0, inset: 0 };
  const body = panel.querySelector<HTMLElement>(".preview-text");
  if (!body || (!panel.scrollTop && top === rect.top) || top >= bottom)
    return fallback;
  const measure = textRects(body, text);
  if (!measure) return fallback;
  // 二分查找首行，长正文只测量对数次。忽略装饰产生的空白，避免落在代理对中间。
  let left = 0,
    right = text.length - 1;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    const row = measure(mid);
    if (!row) return fallback;
    if (row.bottom <= top) left = mid + 1;
    else right = mid;
  }
  if (left > 0 && /[\uDC00-\uDFFF]/.test(text[left])) left--;
  const first = measure(left);
  return first ? { offset: left, inset: first.top - top } : fallback;
}

/**
 * 展开后的宽度与原预览不同，按同一段或同一字符重新对齐，不能按滚动百分比猜测模板位置。
 * @param panel 新预览滚动容器
 * @param text 已核对版本的正文
 * @param position 原阅读位置
 */
export function restoreReading(
  panel: HTMLElement,
  text: string,
  position: ReadingPosition,
) {
  const target = panel.querySelector<HTMLElement>(
    '[data-source-start="' + position.offset + '"]',
  );
  const body = panel.querySelector<HTMLElement>(".preview-text");
  const rect =
    target?.getBoundingClientRect() ??
    (body && textRects(body, text)?.(position.offset));
  if (rect)
    panel.scrollTop +=
      rect.top - panel.getBoundingClientRect().top - position.inset;
}

/**
 * 浏览器允许把光标移到可见区域之外。用同宽、同排版的纯文本段测量光标行，
 * 不反复改动受控输入框的 value，避免清空撤销栈或触发虚假的输入。
 * @param area 当前窗口主动开始编辑或插入资料的文本框
 * @param offset 规范化换行后的 UTF-16 偏移，已排除只读工单尾部
 */
export function showCaret(area: HTMLTextAreaElement, offset: number) {
  area.setSelectionRange(offset, offset);
  if (!offset || !area.clientHeight || area.scrollHeight <= area.clientHeight)
    return;
  const style = getComputedStyle(area);
  const mirror = document.createElement("div");
  mirror.setAttribute("aria-hidden", "true");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    top: "0",
    left: "0",
    boxSizing: "border-box",
    width: area.clientWidth + "px",
    padding: style.padding,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    wordBreak: style.wordBreak,
  });
  // 仅在用户主动切换编辑或插入本地路径时测量一次。标记位不写入用户正文，测量后同步释放。
  const caret = document.createElement("span");
  caret.textContent = area.value.slice(offset, offset + 1) || "\u200b";
  mirror.append(area.value.slice(0, offset), caret);
  document.body.append(mirror);
  try {
    const rect = caret.getBoundingClientRect();
    if (
      rect.bottom > area.scrollTop + area.clientHeight ||
      rect.top < area.scrollTop
    )
      area.scrollTop = rect.top - (parseFloat(style.lineHeight) || rect.height);
  } finally {
    mirror.remove();
  }
}
