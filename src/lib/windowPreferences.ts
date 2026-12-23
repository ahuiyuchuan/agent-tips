/**
 * 原生缩放和本机窗口偏好。只有桌面端可以操作注册表或托盘，浏览器保持预览能力。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** 部分浏览器预览仅提供 IPC 兼容层，缺少窗口元数据时不安装桌面监听。 */
export function currentDesktopWindow() {
  if (!isTauri()) return;
  try {
    return getCurrentWindow();
  } catch {
    return undefined;
  }
}

export type Registration = "off" | "enabled" | "moved" | "disabled" | "blocked";

/** 首次绘制前在原生窗口应用缩放并显示窗口，此后重复调用不重新聚焦。 */
export async function showDesktop(zoom: number) {
  if (isTauri()) await invoke<void>("desktop_zoom", { zoom, show: true });
  else document.documentElement.style.zoom = String(zoom / 100);
}

/** 运行时缩放不触发窗口显示。拒绝时保留原档位。 */
export async function setDesktopZoom(zoom: number) {
  if (isTauri()) await invoke<void>("desktop_zoom", { zoom, show: false });
  else document.documentElement.style.zoom = String(zoom / 100);
}

/** 无参数时只读。Windows 的禁用标记不能由程序擅自撤销。 */
export function autoLaunch(enabled?: boolean) {
  return invoke<Registration>("auto_launch", { enabled });
}

/** 返回本机实际选择。只有开启后才需要建立托盘图标。 */
export function trayPreference(enabled?: boolean, factory = false) {
  return invoke<boolean>("tray_preference", { enabled, factory });
}

/** 默认恢复和出厂恢复都关闭自启并开启托盘，只有出厂恢复清理窗口几何。各项独立尝试，部分失败必须报告。 */
export async function resetWindowPreferences(factory: boolean) {
  if (!isTauri()) return;
  const results = await Promise.allSettled([
    autoLaunch(false),
    trayPreference(true, factory),
  ]);
  const failures = results.filter((result) => result.status === "rejected");
  if (failures.length)
    throw new Error(
      failures
        .map(({ reason }) =>
          typeof reason === "string"
            ? reason
            : "Windows 设置恢复失败，请在通用设置中核对。",
        )
        .join(" "),
    );
}
