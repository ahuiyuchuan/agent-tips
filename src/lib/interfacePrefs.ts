/**
 * 本设备界面选项与个人备份分离。密度和缩放由同一个窗口级快照驱动，
 * 页面只保存枚举，不保存搜索、表单、来源地址或账号。
 * @author ahui
 */
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  isZoomFailure,
  setDesktopZoom,
  showDesktop,
} from "./windowPreferences";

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
// 偏好用于下次启动，应用结果只存在当前窗口。首显返回明确的倍率失败时才把实际状态标为未知。
let applied: Zoom | undefined = prefs.zoom;
let showing: Promise<void> | undefined;
let zoomNotice = "";
let storageFailed = false;
let applying: Promise<void> | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
/** 原位显示应用失败或本次临时生效，不将运行时反馈写入偏好。 */
export function useZoomNotice() {
  return useSyncExternalStore(subscribe, () => zoomNotice);
}
/** 界面按最近一次已接受的值选中，启动时可能只有读出的偏好，失败状态由 useZoomNotice 补充。 */
export function useInterfacePrefs() {
  return useSyncExternalStore(subscribe, () => prefs);
}
function publish(next: Prefs) {
  prefs = next;
  document.documentElement.dataset.density = prefs.density;
  listeners.forEach((fn) => fn());
}

/** 首次显示由本地数据及主题就绪驱动，不等待任何网络服务。 */
export function revealWindow() {
  if (showing) return showing;
  publish(prefs);
  const target = prefs.zoom;
  showing = showDesktop(target)
    .then(
      () => {
        applied = target;
        if (!storageFailed) zoomNotice = "";
      },
      (error: unknown) => {
        if (isZoomFailure(error)) {
          applied = undefined;
          zoomNotice = `${target}% 未应用，可重选该档重试`;
        }
        toast.error(
          typeof error === "string"
            ? error
            : "无法应用窗口偏好，请在通用设置中核对",
        );
      },
    )
    .finally(() => {
      showing = undefined;
      publish(prefs);
    });
  return showing;
}

/** 保存失败不虚报持久化，缩放若已在系统生效仍允许本次窗口继续恢复到 100%。 */
export function changeInterface(patch: Partial<Omit<Prefs, "zoom">>) {
  const next = { ...prefs, ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
    if (storageFailed) {
      storageFailed = false;
      if (applied === prefs.zoom) zoomNotice = "";
    }
    publish(next);
  } catch {
    toast.error("无法保存界面偏好，请检查本机存储");
  }
}

/**
 * 串行等待首显及实际设置完成，只追随最新目标。同档的重试不会再次显示主窗口。
 * @param value 当前支持的四档百分比，由快捷键与通用设置共同调用
 * @returns 本轮最后一个目标处理完毕后完成。拒绝时保留偏好并在设置行说明恢复方式。
 */
export function zoomTo(value: Zoom) {
  wanted = value;
  applying ??= Promise.resolve().then(async () => {
    if (showing) await showing;
    let failed: Zoom | undefined;
    while (wanted !== applied) {
      const target = wanted;
      try {
        await setDesktopZoom(target);
        applied = target;
      } catch {
        if (wanted !== target) continue;
        // 前一个倍率可能已经生效。以实际成功的最后一档为准，首显也失败时仍保留原偏好。
        failed = target;
        wanted = applied ?? prefs.zoom;
        break;
      }
    }
    // 只提交这一轮最终生效的倍率。储存失败后重选同档仅重试本地偏好，不重放系统命令。
    const actual = applied;
    const next =
      actual !== undefined && prefs.zoom !== actual
        ? { ...prefs, zoom: actual }
        : prefs;
    if (
      actual !== undefined &&
      (next !== prefs || (storageFailed && !failed))
    ) {
      try {
        localStorage.setItem(key, JSON.stringify(next));
        storageFailed = false;
      } catch {
        storageFailed = true;
        toast.error("缩放仅在本次使用中生效");
      }
    }
    const issue = failed ? `${failed}% 未应用，可重选该档重试` : "";
    const temporary =
      storageFailed && actual !== undefined
        ? `${actual}% 仅在本次使用中生效，请检查本机存储后重选该档`
        : "";
    zoomNotice = [issue, temporary].filter(Boolean).join("。");
    if (failed) toast.error("界面缩放失败，请重试");
    publish(next);
    applying = undefined;
  });
  return applying;
}
/** 已到上下限时忽略本次快捷键。 */
export function stepZoom(step: -1 | 0 | 1) {
  const target = step === 0 ? 100 : levels[levels.indexOf(wanted) + step];
  if (target !== undefined) void zoomTo(target);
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
  if (applied !== 100) throw Error("无法恢复缩放");
  storageFailed = false;
  zoomNotice = "";
  publish(prefs);
}
