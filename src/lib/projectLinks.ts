/**
 * 固定项目外链只向原生层传递受限目标。关于页和版本摘要共用同一份进行中记录。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";

type Destination =
  | { target: "home" | "issues" | "releases" | "latest" }
  | { target: "release"; tag: string };
const pending = new Map<string, Promise<boolean>>();

/**
 * @param destination 固定页面或发布标签，最终地址由桌面端校验生成。
 * @param feedback 一般入口共享短提示；只读恢复页没有提示宿主，改由调用者提供就地错误。
 * @returns 已交给系统打开时返回 true，预览环境或派发失败时返回 false。
 * 同一目标只共用尚未完成的派发，不阻塞其他版本，也不限制之后主动重试。
 */
export function openProjectLink(
  destination: Destination,
  feedback: "toast" | "inline" = "toast",
): Promise<boolean> {
  if (!isTauri()) {
    if (feedback === "toast") toast.info("请在桌面应用中打开项目链接");
    return Promise.resolve(false);
  }
  const key =
    destination.target === "release"
      ? "release:" + destination.tag
      : destination.target;
  const current = pending.get(key);
  if (current) return current;
  const request = invoke("open_link", destination)
    .then(() => true)
    .catch(() => {
      if (feedback === "toast")
        toast.error("无法打开浏览器，请检查默认浏览器设置后重试");
      return false;
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
