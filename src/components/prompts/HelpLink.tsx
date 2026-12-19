/**
 * 来源帮助使用固定标识。表单、搜索词和来源地址一律不进入打开帮助的参数。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import type { ReactNode } from "react";

type Topic =
  | "setup"
  | "contribute"
  | "example"
  | "address"
  | "bearer"
  | "gitlab"
  | "token"
  | "http"
  | "format";
let opening = false;
let last: { target: Topic; at: number } | undefined;

/**
 * @param target Rust 白名单中的教程、章节或目录示例。由桌面端选择固定的 GitHub 文档分支。
 * @returns 等待系统接收打开请求，失败仅显示脱敏提示，保持表单及滚动位置。
 */
export async function openHelp(target: Topic) {
  if (opening || (last?.target === target && performance.now() - last.at < 600))
    return;
  if (!isTauri()) {
    toast.info("请在桌面应用中打开配套帮助");
    return;
  }
  opening = true;
  last = { target, at: performance.now() };
  try {
    await invoke("open_help", { target });
  } catch {
    last = undefined;
    toast.error("无法打开帮助，请检查默认浏览器设置。");
  } finally {
    opening = false;
  }
}

/** 独立文字按钮可放在字段标题右侧，避免触发所在表单或输入框。 */
export function HelpLink({
  target,
  children,
}: {
  target: Topic;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="online-help"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.repeat || e.nativeEvent.isComposing))
          e.preventDefault();
      }}
      onClick={() => void openHelp(target)}
    >
      {children}
      <ExternalLink aria-hidden />
    </button>
  );
}
