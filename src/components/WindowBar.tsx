/**
 * 统一桌面标题栏与窗口操作，浏览器预览不调用桌面权限。
 * @author ahui
 */
import { IconButton } from "./ui/HoverTip";
import { Maximize2, Minimize2, Minus, X, type LucideIcon } from "lucide-react";
import { currentDesktopWindow } from "../lib/windowPreferences";
import { toast } from "sonner";
import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

// 标题栏和模态遮罩操作的是同一个原生窗口，共享一次系统监听和写入锁。
// undefined 表示尚未取得真实状态（包括普通浏览器），此时不猜测下次操作结果。
const subscribers = new Set<() => void>();
let maximized: boolean | undefined;
let generation = 0;
let stop: (() => void) | undefined;
let controlling = false;
const snapshot = () => maximized;
async function readState() {
  const win = currentDesktopWindow();
  if (!subscribers.size || !win?.isMaximized) return;
  const request = ++generation;
  let next: boolean | undefined;
  try {
    next = await win.isMaximized();
  } catch {
    next = undefined;
  }
  if (request !== generation || next === maximized) return;
  maximized = next;
  for (const notify of subscribers) notify();
}

/** 订阅先于状态回读注册。系统贴靠的较新读数优先，异步注册晚于卸载时立即退订。 */
function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    const win = currentDesktopWindow();
    let active = true;
    let unlisten: (() => void) | undefined;
    const resize = () => {
      if (active) void readState();
    };
    const listen = async () => {
      try {
        const off = await win?.onResized?.(resize);
        if (active) unlisten = off;
        else off?.();
      } catch {
        // 部分预览环境只有浏览器 resize；保留系统按钮执行后的独立读回。
        if (active) window.addEventListener("resize", resize);
      }
    };
    void listen();
    void readState();
    stop = () => {
      active = false;
      window.removeEventListener("resize", resize);
      unlisten?.();
    };
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size) return;
    stop?.();
    stop = undefined;
    generation++;
    maximized = undefined;
  };
}

async function control(method: "minimize" | "toggleMaximize" | "close") {
  if (controlling) return;
  const win = currentDesktopWindow();
  if (!win) return toast.info("请在桌面端使用窗口控制");
  controlling = true;
  try {
    // 始终请求正常关闭，让原生托盘偏好和草稿保护决定是否退出。
    await win[method]();
    if (method === "toggleMaximize") await readState();
  } catch {
    toast.error("窗口操作失败，请重试");
  } finally {
    controlling = false;
  }
}

function WindowControls() {
  const full = useSyncExternalStore(subscribe, snapshot);
  const action =
    full === undefined ? "最大化 / 还原" : full ? "还原" : "最大化";
  return (
    <div className="window-buttons">
      {(
        [
          ["最小化", Minus, "minimize"],
          [action, full ? Minimize2 : Maximize2, "toggleMaximize"],
          ["关闭窗口", X, "close"],
        ] as const
      ).map(([name, Symbol, method]) => (
        <IconButton
          className="window-action"
          key={method}
          title={name}
          onKeyDown={(event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " "))
              event.preventDefault();
          }}
          onClick={() => void control(method)}
        >
          <Symbol />
        </IconButton>
      ))}
    </div>
  );
}

/**
 * 遮罩会屏蔽底页指针，须在本层提供真实窗口操作。按页头实测区域定位，标题换行也不盖住按钮。
 */
export function ModalDragStrip() {
  const [area, setArea] = useState<{
    height: number;
    top: number;
    right: number;
  }>();
  useLayoutEffect(() => {
    const controls = document.querySelector<HTMLElement>(
      "header .window-buttons",
    );
    const header = controls?.closest("header");
    if (!controls || !header) return;
    const measure = () => {
      const box = controls.getBoundingClientRect();
      const height = header.getBoundingClientRect().bottom;
      if (!height) return;
      setArea({ height, top: box.top, right: window.innerWidth - box.right });
    };
    measure();
    // 不支持元素尺寸观察时仍按首帧和窗口变化测量，不能让次级拖动区阻止确认或恢复。
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    observer?.observe(header);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);
  return area ? (
    <div
      className="modal-drag-strip"
      data-tauri-drag-region
      style={{ height: area.height }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div style={{ position: "absolute", top: area.top, right: area.right }}>
        <WindowControls />
      </div>
    </div>
  ) : null;
}

/** 窗口按钮与业务操作分开，避免将点击按钮识别为拖动窗口。 */
export function WindowBar({
  title,
  icon: Icon,
  children,
  extra,
}: {
  title: string;
  icon: LucideIcon;
  children?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <header data-tauri-drag-region>
      <div className="header-title" data-tauri-drag-region>
        <Icon />
        <h1 data-tauri-drag-region>{title}</h1>
      </div>
      {extra}
      <div className="flex-1 self-stretch min-w-4" data-tauri-drag-region />
      {children && <div className="header-actions">{children}</div>}
      <WindowControls />
    </header>
  );
}
