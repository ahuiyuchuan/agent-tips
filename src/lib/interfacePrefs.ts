/**
 * 本设备界面选项与个人备份分离。密度和缩放由同一个窗口级快照驱动，
 * 页面只保存枚举，不保存搜索、表单、来源地址或账号。
 * @author ahui
 */
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { setDesktopZoom, showDesktop } from "./windowPreferences";

export const levels = [90, 100, 110, 125] as const;
type Zoom = (typeof levels)[number];
type Prefs = {
  density: "compact" | "comfortable";
  zoom: Zoom;
  resume: boolean;
};
const key = "agent-tips.interface";
const pageKey = "agent-tips.last-page";
const defaults: Prefs = { density: "compact", zoom: 100, resume: false };

/** 严格校验持久化枚举，损坏记录不会让控件超出界面可操作范围。 */
export function readPreferences(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? "{}");
    return {
      density: p.density === "comfortable" ? "comfortable" : "compact",
      zoom: levels.includes(p.zoom) ? p.zoom : 100,
      resume: p.resume === true,
    };
  } catch {
    return defaults;
  }
}
let prefs = readPreferences();
let wanted = prefs.zoom;
let applying: Promise<void> | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
/** 所有设置入口和快捷键均订阅同一份实际值。 */
export function useInterfacePrefs() {
  return useSyncExternalStore(subscribe, () => prefs);
}
function publish(next: Prefs) {
  prefs = next;
  document.documentElement.dataset.density = prefs.density;
  listeners.forEach((fn) => fn());
}

/** 首次显示由本地数据及主题就绪驱动，不等待任何网络服务。 */
export async function revealWindow() {
  publish(prefs);
  try {
    await showDesktop(prefs.zoom);
  } catch (err) {
    toast.error(
      typeof err === "string"
        ? err
        : "无法应用窗口偏好，请按 Ctrl + 0 恢复缩放",
    );
  }
}

/** 保存失败不虚报持久化，缩放若已在系统生效仍允许本次窗口继续恢复到 100%。 */
export function changeInterface(patch: Partial<Omit<Prefs, "zoom">>) {
  const next = { ...prefs, ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
    publish(next);
  } catch {
    toast.error("无法保存界面偏好，请检查本机存储");
  }
}

/** 串行应用最后目标，防止事件乱序令早先的缩放覆盖后一次选择。 */
export function zoomTo(value: Zoom) {
  wanted = value;
  applying ??= Promise.resolve().then(async () => {
    while (wanted !== prefs.zoom) {
      const zoom = wanted;
      try {
        await setDesktopZoom(zoom);
      } catch {
        if (wanted === zoom) {
          wanted = prefs.zoom;
          toast.error("界面缩放失败，请重试");
        }
        continue;
      }
      publish({ ...prefs, zoom });
      try {
        localStorage.setItem(key, JSON.stringify(prefs));
      } catch {
        toast.error("缩放仅在本次使用中生效");
      }
    }
    applying = undefined;
  });
  return applying;
}
/** 已到上下限时忽略本次快捷键。 */
export function stepZoom(step: -1 | 0 | 1) {
  void zoomTo(
    step === 0 ? 100 : (levels[levels.indexOf(wanted) + step] ?? wanted),
  );
}

/** 只能回到有入口的业务页。在线来源是否有效由原配置读取完成后再次核对。 */
export function initialPage(zen: boolean) {
  let saved: string | null = null;
  try {
    if (prefs.resume) saved = localStorage.getItem(pageKey);
  } catch {
    /* 没有存储权限时仍可离线工作。 */
  }
  const page =
    saved === "提示词库" || saved === "在线提示词库"
      ? "提示词库"
      : saved === "复制历史" || (zen && saved === "我的禅道")
        ? saved
        : "快捷组合";
  return { page, online: saved === "在线提示词库" } as const;
}
/** 关闭页面记忆时删除记录，临时弹窗或设置目录不参与记忆。 */
export function rememberPage(page: string, online: boolean) {
  try {
    if (prefs.resume)
      localStorage.setItem(
        pageKey,
        page === "提示词库" && online ? "在线提示词库" : page,
      );
    else localStorage.removeItem(pageKey);
  } catch {
    if (prefs.resume) toast.error("无法保存启动页面", { id: "page-pref" });
  }
}

/** 数据恢复后同时回收待处理缩放、记忆页面和本设备的展示偏好。 */
export async function resetInterface() {
  publish({ ...defaults, zoom: prefs.zoom });
  await zoomTo(100);
  localStorage.removeItem(pageKey);
  localStorage.removeItem(key);
  if (prefs.zoom !== 100) throw Error("无法恢复缩放");
}
