/**
 * 共用一个窗口内的文件属性检查队列。编辑器、列表和预览常出现相同路径，只合并可见区域的检查，
 * 不持久化路径和文件状态。复制前的最终核实由复制操作独立等待。
 * @author ahui
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  inspect,
  pathsIn,
  referenceLimitMessage,
  type FileState,
} from "../lib/references";

interface Inspection {
  states: ReadonlyMap<string, FileState>;
  pending: boolean;
  /** 真正派发后才记录对应路径的失败原因。合并范围超限没有请求，只显示统一的缩小范围提示。 */
  errors: ReadonlyMap<string, string>;
  limit: string;
}
interface Subscriber {
  paths: string[];
  update: (result: Inspection) => void;
}

const visible = new Set<Subscriber>();
const empty: Inspection = {
  states: new Map(),
  pending: false,
  errors: new Map(),
  limit: "",
};
let timer: number | undefined;
let generation = 0;
let current = empty;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
/** 字数区只旁听已显示字段的检查结果，绝不因为摘要预先访问文件或新增检查请求。 */
export function useReferenceSnapshot() {
  return useSyncExternalStore(subscribe, () => current);
}
let scope = new Set<string>();
// 复制核实和可见区的 280 ms 合并检查相互独立。这里只暂存早一轮合并检查尚未结束时
// 已经由复制核实的交集，不为未显示的路径建立缓存，换范围、重试、结束时释放。
const verified = new Set<string>();

/** 只分享本窗口仍在显示的检查结果。摘掉最后一处引用后同时释放所有路径，不跨页面缓存。 */
function publish(result: Inspection) {
  current = result;
  for (const entry of visible) entry.update(result);
  for (const notify of listeners) notify();
}

/**
 * 将一个检查批次的状态和失败原因同时合入当前显示范围。普通预检先发后到时，
 * 跳过已经单独检查过的路径。比如复制甲失败，乙还在等预检，不能把甲的错误也显示到乙上。
 * @param paths 已经过代次核验的本批路径，复制路径可能只与可见范围部分重合。
 * @param results 原生返回的属性。整批失败时为空，移除旧的成功标记，保留字段原值。
 * @param reason 本次检查失败的原因。用通用说明兜底不完整的返回项。
 * @param copy 是否由用户点击复制时的独立检查触发。
 */
function settleInspection(
  paths: Iterable<string>,
  results: ReadonlyMap<string, FileState>,
  reason = "",
  copy = false,
) {
  const states = new Map(current.states);
  const errors = new Map(current.errors);
  for (const path of paths) {
    if (!scope.has(path) || (!copy && verified.has(path))) continue;
    const state = results.get(path);
    if (state) states.set(path, state);
    else states.delete(path);
    if (!state || state === "unknown")
      errors.set(path, reason || "部分路径未能核实，请重新检查");
    else errors.delete(path);
    if (copy && current.pending) verified.add(path);
  }
  const pending = copy && current.pending && verified.size < scope.size;
  if (!pending) {
    verified.clear();
    if (copy && current.pending) {
      // 本次已覆盖全部可见路径。未派发的普通检查无需再发，已派发的迟到响应不再生效。
      window.clearTimeout(timer);
      generation++;
    }
  }
  publish({ ...empty, states, errors, pending });
}

/**
 * 复制始终独立核实实际写入范围。只有本次任务、来源权限和可见路径仍然有效时，
 * 才把核实结果同步到原字段；无权限、超限和离开页面不能刷新到其他会话。
 * @param paths 本次最终结果中允许检查的去重路径，不扩展到其它输入或在线原文。
 * @param valid 原操作的版本与权限校验。失效时仍向复制调用方交回结果，由其终止写入。
 * @returns 当次检查结果与发布后可见的状态快照。只读对比用于判断原字段是否已经能解释错误。
 * @throws 原生检查失败时保留重试原因，并向上传递异常以供确认。
 */
export async function inspectForCopy(paths: string[], valid: () => boolean) {
  const request = generation;
  const update = (results: Map<string, FileState>, reason = "") => {
    if (
      request !== generation ||
      current.limit ||
      !valid() ||
      !paths.some((p) => scope.has(p))
    )
      return;
    settleInspection(paths, results, reason, true);
  };
  let states: Map<string, FileState>;
  try {
    states = await inspect(paths);
  } catch (error) {
    // 超过单批上限时没有真正发出检查，不能把原有的小范围结果改成文件失效。
    if (!referenceLimitMessage(paths.length))
      update(
        new Map(),
        typeof error === "string" && error.trim()
          ? error
          : "无法检查本地引用，请稍后重试",
      );
    throw error;
  }
  if (states.size) update(states);
  return { states, visibleStates: current.states };
}

/** 相同路径出现在正文和字段时只订阅同一轮。可见范围缩小也要重新判断超限和迟到响应。 */
function schedule(force = false) {
  const paths = new Set(Array.from(visible).flatMap((s) => s.paths));
  if (
    !force &&
    paths.size === scope.size &&
    [...paths].every((p) => scope.has(p))
  )
    return;
  const request = ++generation;
  verified.clear();
  window.clearTimeout(timer);
  scope = paths;
  const error = referenceLimitMessage(paths.size);
  if (!paths.size || error) {
    publish(error ? { ...empty, limit: error } : empty);
    return;
  }
  // 重查期间保留上一次可用的展示，避免切换“等待”造成反复换行。失败后不沿用过期的绿色状态。
  const previous = new Map(
    [...current.states].filter(([path]) => paths.has(path)),
  );
  publish({
    ...empty,
    states: previous,
    pending: true,
    errors: new Map([...current.errors].filter(([path]) => paths.has(path))),
  });
  timer = window.setTimeout(async () => {
    try {
      const states = await inspect([...paths]);
      if (request !== generation) return;
      settleInspection(paths, states);
    } catch (e) {
      if (request !== generation) return;
      settleInspection(
        paths,
        new Map(),
        typeof e === "string" && e.trim() ? e : "无法检查本地引用，请稍后重试",
      );
    }
  }, 280);
}

/** 重新聚焦和主动重试共用去重入口，不为未变的超限集合或进行中的请求再次发起检查。 */
function refresh() {
  if (!current.pending && !current.limit) schedule(true);
}

/** 同一组路径上的普通输入不重启防抖，向消费方只返回自身的路径和本轮状态。 */
export function useReferences(text: string | string[]) {
  const key = useMemo(
    () =>
      JSON.stringify(
        typeof text === "string" ? pathsIn(text) : [...new Set(text)],
      ),
    [text],
  );
  const paths = useMemo<string[]>(() => JSON.parse(key), [key]);
  const [inspection, setInspection] = useState(empty);
  useEffect(() => {
    if (!paths.length || !isTauri()) {
      setInspection(empty);
      return;
    }
    const entry = { paths, update: setInspection };
    visible.add(entry);
    if (visible.size === 1) window.addEventListener("focus", refresh);
    schedule();
    // 其余区域已覆盖全部路径时，沿用在途或已完成结果，不增加一笔请求。
    setInspection(current);
    return () => {
      visible.delete(entry);
      if (!visible.size) window.removeEventListener("focus", refresh);
      schedule();
    };
  }, [paths]);
  return useMemo(() => {
    const states = new Map<string, FileState>();
    let error = inspection.limit;
    for (const path of paths) {
      const state = inspection.states.get(path);
      if (state) states.set(path, state);
      error ||= inspection.errors.get(path) ?? "";
    }
    return {
      pending: inspection.pending,
      limited: !!inspection.limit,
      error,
      paths,
      states,
      refresh,
    };
  }, [inspection, paths]);
}
