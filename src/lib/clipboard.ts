/**
 * 系统文本写入只报告是否成功，不读取剪贴板，不记录正文，不承担历史和使用次数统计。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

let writing = false;

/**
 * 原生返回明确的成功凭据后才结束；兼容旧桌面端和浏览器。互斥拒绝重入，
 * 避免排队的旧文本在切换来源、重置或另一笔复制之后覆盖新内容。
 * @param text 原始纯文本。系统以 NUL 结尾，拒绝会被截断的内容。
 * @param valid 调用者的来源或工单仍然有效时才允许降级再次尝试。
 * @throws 正在复制、内容失效或两种写入都失败时拒绝，调用者保留手动复制入口。
 */
export async function writeClipboardText(
  text: string,
  valid: () => boolean = () => true,
): Promise<void> {
  if (writing || text.includes("\0") || !valid())
    throw Error("请核对内容后重试");
  writing = true;
  try {
    if (isTauri()) {
      try {
        if ((await invoke<boolean>("write_clipboard_text", { text })) === true)
          return;
      } catch {
        /* 系统暂时占用时，允许当前页面尝试浏览器权限路径。 */
      }
    }
    if (!valid()) throw Error("内容已变化");
    await navigator.clipboard.writeText(text);
  } finally {
    writing = false;
  }
}
