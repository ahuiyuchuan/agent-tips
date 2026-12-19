/**
 * 模板变量按钮与文件引用按钮共享模板分隔符边界处理，避免把新变量嵌套进旧变量。
 * 区间均使用 DOM textarea 同样的 UTF-16 半开索引。
 * @author ahui
 */

/**
 * 把选区所有相交的变量视作整体，保留选中范围之外的字符。光标在标记两端时可继续插入相邻项。
 * @param text 编辑前原文。
 * @param start 选区起点，按 UTF-16 计。
 * @param end 选区终点，不含该位置。
 * @returns 可整体替换的选区，允许光标折叠。
 */
export function templateSafeRange(text: string, start: number, end: number) {
  let left = Math.max(0, Math.min(start, text.length)),
    right = Math.max(left, Math.min(end, text.length));
  for (const token of text.matchAll(/\{\{[^{}\r\n]*\}\}/g)) {
    const after = token.index + token[0].length;
    if (token.index >= right) break;
    if (left < after) {
      left = Math.min(left, token.index);
      right = Math.max(right, after);
    }
  }
  return { start: left, end: right };
}

/**
 * 在选区插入变量。重复点击时替换当前标记，避免把花括号嵌套进变量名。
 * @param text 模板正文。
 * @param start textarea 选区起点。
 * @param end textarea 选区终点。
 * @param name 要插入的变量名，不含花括号。
 * @returns 更新后的正文与应选中的变量名 UTF-16 区间。
 */
export function insertTemplateVariable(
  text: string,
  start: number,
  end: number,
  name: string,
) {
  const range = templateSafeRange(text, start, end);
  const inserted = "{{" + name + "}}";
  const value = text.slice(0, range.start) + inserted + text.slice(range.end);
  const selectionStart = range.start + 2;
  return {
    text: value,
    selectionStart,
    selectionEnd: selectionStart + name.length,
  };
}
