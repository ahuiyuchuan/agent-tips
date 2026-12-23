/**
 * 共用一个窗口内的文件属性检查队列。编辑器、列表和预览常出现相同路径，只合并可见区域的检查，
 * 不持久化路径和文件状态。复制前的最终核实由复制操作独立等待。
 * @author ahui
 */
import { useEffect, useMemo, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { inspect, pathsIn, type FileState } from "../lib/references";

interface Subscriber {
  paths: string[];
  update: (states: Map<string, FileState>) => void;
}

const visible = new Set<Subscriber>();
let timer: number | undefined;
let generation = 0;

/** 失焦期间文件可能被改名或删除。重新聚焦或点击刷新时一并更新所有可见引用，不启动轮询。 */
function queue() {
  const request = ++generation;
  window.clearTimeout(timer);
  timer = window.setTimeout(async () => {
    const paths = [...new Set(Array.from(visible).flatMap((s) => s.paths))];
    if (!paths.length) return;
    let next = new Map<string, FileState>();
    try {
      next = await inspect(paths);
    } catch (e) {
      if (request !== generation) return;
      toast.error(typeof e === "string" ? e : "无法检查本地引用");
    }
    if (request === generation)
      for (const subscriber of visible) subscriber.update(next);
  }, 280);
}

/** 同一组路径上的普通输入不重启防抖。最后一个使用者离开时释放事件和计时器，忽略迟到的结果。 */
export function useReferences(text: string | string[]) {
  const key = useMemo(
    () =>
      JSON.stringify(
        typeof text === "string" ? pathsIn(text) : [...new Set(text)],
      ),
    [text],
  );
  const paths = useMemo<string[]>(() => JSON.parse(key), [key]);
  const [states, setStates] = useState<Map<string, FileState>>(new Map());
  useEffect(() => {
    if (!paths.length || !isTauri()) return;
    const entry = {
      paths,
      update: (next: Map<string, FileState>) =>
        setStates(
          new Map(paths.map((path) => [path, next.get(path) ?? "unknown"])),
        ),
    };
    visible.add(entry);
    if (visible.size === 1) window.addEventListener("focus", queue);
    queue();
    return () => {
      visible.delete(entry);
      if (!visible.size) {
        ++generation;
        window.clearTimeout(timer);
        window.removeEventListener("focus", queue);
      }
    };
  }, [paths]);
  return { paths, states, refresh: queue };
}
