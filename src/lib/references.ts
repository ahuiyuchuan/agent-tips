/**
 * 引用的唯一来源是用户可见的原始路径。按范围替换，防止同名文件、重复路径和美元符号影响其他正文。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { templateSafeRange } from "./template-insertion";
export type FileState =
  | "file"
  | "folder"
  | "locationOnly"
  | "missing"
  | "denied"
  | "unsupported"
  | "unknown";
export interface Reference {
  path: string;
  /** 正文中路径本身的 UTF-16 半开区间，便于预览原样保留外围文字。 */
  start: number;
  end: number;
  /** 连同 Markdown 标签或包围符的范围，仅移除引用时使用。 */
  outerStart: number;
  outerEnd: number;
}
export type MaterialKind = "file" | "folder";
export interface MaterialSelection {
  path: string;
  kind: MaterialKind;
}
export const descriptions: Record<FileState, string> = {
  file: "打开所在文件夹",
  folder: "打开文件夹",
  locationOnly: "仅支持定位",
  missing: "文件不存在，可能已移动或改名",
  denied: "无法访问，请检查权限",
  unsupported: "仅支持本地磁盘的普通路径",
  unknown: "未检查",
};
/** 兼容独占一行的旧路径、【路径】、<路径>、引号路径和 Markdown 链接。URL 和普通相对路径不触发磁盘检查。 */
export function references(text: string): Reference[] {
  const result: Reference[] = [];
  const pattern =
    /!?\[[^\]\r\n]*\]\((?:<([a-z]:[\\/][^>\r\n]*)>|([a-z]:[\\/](?:[^()\r\n]|\([^()\r\n]*\))*))\)|【([a-z]:[\\/][^】\r\n]*)】|<([a-z]:[\\/][^>\r\n]*)>|"([a-z]:[\\/][^"\r\n]*)"|^[ \t]*([a-z]:[\\/][^\r\n<>|"]*)[ \t]*$/gim;
  for (const match of text.matchAll(pattern)) {
    const path = match.slice(1).find(Boolean)?.trimEnd();
    if (!path) continue;
    const start = match.index + match[0].lastIndexOf(path);
    const end = start + path.length;
    const bare = match[6] !== undefined;
    result.push({
      start,
      end,
      path,
      outerStart: bare ? start : match.index,
      outerEnd: bare ? end : match.index + match[0].length,
    });
  }
  return result;
}
/** 首次出现决定展示顺序；保留原始大小写与反斜线，不将它们改写为 URL。 */
export function pathsIn(text: string) {
  return [...new Set(references(text).map((r) => r.path))];
}
/** 当前编辑器内重连同一引用的所有出现位置；删除仅移除路径与对应包围符，不修改磁盘。 */
export function replaceReference(text: string, path: string, next: string) {
  let updated = text;
  for (const ref of references(text).reverse()) {
    if (ref.path !== path) continue;
    const { start, end, outerStart, outerEnd } = ref;
    if (!next) {
      updated = updated.slice(0, outerStart) + updated.slice(outerEnd);
    } else if (text[start - 1] === "【" && /[【】]/.test(next)) {
      updated =
        updated.slice(0, outerStart) +
        "<" +
        next +
        ">" +
        updated.slice(outerEnd);
    } else {
      const inserted =
        text[start - 1] === "(" && /[()]/.test(next) ? "<" + next + ">" : next;
      updated = updated.slice(0, start) + inserted + updated.slice(end);
    }
  }
  return updated;
}
/** 本地文件名允许花括号，插入时使用明确边界，保留文件名原文。 */
export function insertReferences(
  text: string,
  start: number,
  end: number,
  paths: string[],
) {
  if (!paths.length) return { text, caret: end };
  // 路径落入变量名选区时替换整个变量标记，避免路径被误解析为另一个模板变量。
  const range = templateSafeRange(text, start, end);
  const inserted = [...new Set(paths)]
    .map((path) =>
      /[【】]/.test(path) ? "<" + path + ">" : "【" + path + "】",
    )
    .join("\n");
  return {
    text: text.slice(0, range.start) + inserted + text.slice(range.end),
    caret: range.start + inserted.length,
  };
}
/** 与原生 check_references 的单批限制一致。超限时不拆分、不截断，也不把部分结果说成全部可用。 */
export const referenceLimit = 256;

/** 检查队列与最终复制按各自真实的去重数量报告，不能把多区域的超限直接当作正文超限。 */
export function referenceLimitMessage(count: number) {
  return count > referenceLimit
    ? `共 ${count} 条不同路径，单次最多检查 ${referenceLimit} 条。请减少引用或关闭其他预览后再检查。`
    : "";
}

/** 只请求一次批量属性检查，网页调试不读取本机。超限、通信失败时拒绝，调用处保留原文及提示。 */
export async function inspect(paths: string[]) {
  if (!paths.length || !isTauri()) return new Map<string, FileState>();
  const limit = referenceLimitMessage(paths.length);
  if (limit) throw new Error(limit);
  const states = await invoke<FileState[]>("check_references", { paths });
  return new Map(
    paths.map((path, i) => [path, states[i] ?? "unknown"] as const),
  );
}
// 原生窗口归属于整个工作台，跨字段和重新关联也只能有一个待处理请求。
let choosing = false;
/** 普通资料和正文共用同一系统窗口。仅正文允许多选文件，专用字段直接限制可选类型。 */
export function chooseMaterials(multiple = false, kind?: MaterialKind) {
  if (!isTauri()) return Promise.reject("请在桌面端使用系统资料选择器");
  if (choosing) return Promise.resolve<MaterialSelection[]>([]);
  choosing = true;
  return invoke<MaterialSelection[]>("choose_materials", {
    multiple,
    kind,
  }).finally(() => {
    choosing = false;
  });
}
