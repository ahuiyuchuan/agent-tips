/**
 * 主窗口共享一次更新检查。只有本地数据可用且读取过当前设备偏好才安排启动检查，
 * 不因路由、焦点或来源改变而重新访问 GitHub。
 * @author ahui
 */
import { toast } from "sonner";
import { useState, useRef, useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

interface Release {
  version: string;
  tag: string;
  newer: boolean;
  notes: string;
  published: string;
}
const autoKey = "agent-tips.update.on-start";
const muteKey = "agent-tips.update.muted";
const warningId = "startup-update-failed";

/** 没有配置时采用产品默认值；无法读取或配置损坏时不擅自发出后台请求。 */
function flag(key: string, fallback: boolean) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "true";
  } catch {
    return false;
  }
}

/** @param ready 仅由主窗口在本机库初始化完成后置为真，单独打开设置不会触发检查。 */
export function useUpdates(ready = false) {
  const [release, setRelease] = useState<Release | null>();
  const [mode, setMode] = useState<"auto" | "manual">();
  const [error, setError] = useState("");
  const [auto, setAuto] = useState(() => flag(autoKey, true));
  const [muted, setMuted] = useState(() => flag(muteKey, false));
  const mounted = useRef(true);
  const attempted = useRef(false);
  const generation = useRef(0);
  const flight = useRef<{
    promise: Promise<void>;
    manual: boolean;
    notify: boolean;
    epoch: number;
  }>();
  const setPreference = (key: string, value: boolean) => {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      toast.error("无法保存更新偏好，请检查本机存储");
      return false;
    }
    if (key === autoKey) {
      setAuto(value);
      if (!value) {
        attempted.current = true;
        if (!flight.current?.manual) {
          generation.current++;
          setMode(undefined);
        }
      }
    } else setMuted(value);
    toast.dismiss(warningId);
    return true;
  };
  // 共享进行中的传输；手动操作可接管已启动的检查，关闭后台检查不会取消用户主动请求。
  const check = (manual = true, notify = false): Promise<void> => {
    attempted.current = true;
    if (flight.current) {
      if (manual) {
        // 关闭自动检查或重置前的请求已经失效。等占用的连接释放再开始新的主动检查，
        // 绝不能把旧响应重新标记为当前结果。多次点击仍复用同一笔新请求。
        setMode("manual");
        if (flight.current.epoch !== generation.current) {
          const epoch = generation.current;
          return flight.current.promise.then(() => {
            if (mounted.current && generation.current === epoch)
              return check(true, notify);
          });
        }
        flight.current.manual = true;
        flight.current.notify ||= notify;
      }
      return flight.current.promise;
    }
    setMode(manual ? "manual" : "auto");
    setError("");
    const task = {
      manual,
      notify,
      epoch: generation.current,
      promise: Promise.resolve(),
    };
    flight.current = task;
    const active = () => mounted.current && task.epoch === generation.current;
    task.promise = (async () => {
      try {
        if (!isTauri()) throw "请在桌面应用中检查更新";
        const current = await invoke<Release | null>("check_update");
        if (!active()) return;
        setRelease(current);
        toast.dismiss(warningId);
        if (task.notify)
          toast.info(
            current?.newer
              ? "检测到新版本 " +
                  current.version +
                  "，请前往设置中的关于页面下载。"
              : current
                ? "当前已是最新版本"
                : "暂未发布正式版本",
          );
      } catch (err) {
        if (!active()) return;
        // 原生命令仅返回分类文案。其余异常（含 WebView 内部地址和调用栈）不直接展示。
        const reason =
          typeof err === "string" && err.length < 100 && !/[:\\/@=]/.test(err)
            ? err
            : "检查更新失败，请稍后重试";
        setError(reason);
        if (task.notify) toast.error(reason);
        else if (!task.manual && !flag(muteKey, false))
          toast.warning("启动时未能从 GitHub 检查新版", {
            id: warningId,
            description: reason + "。可在设置的关于页重试。",
            duration: 20000,
            closeButton: true,
            action: {
              label: "关闭此类提醒",
              onClick: () => {
                if (active()) setPreference(muteKey, true);
              },
            },
          });
      } finally {
        if (flight.current === task) {
          flight.current = undefined;
          if (active()) setMode(undefined);
        }
      }
    })();
    return task.promise;
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      toast.dismiss(warningId);
    };
  }, []);
  useEffect(() => {
    if (!ready || !auto || attempted.current || !isTauri()) return;
    const timer = window.setTimeout(() => {
      if (!attempted.current && flag(autoKey, true)) void check(false);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [ready, auto]);

  return {
    release,
    busy: mode !== undefined,
    manual: mode === "manual",
    error,
    auto,
    muted,
    setAuto: (value: boolean) => setPreference(autoKey, value),
    setMuted: (value: boolean) => setPreference(muteKey, value),
    reset: () => {
      generation.current++;
      attempted.current = true;
      setMode(undefined);
      setError("");
      setRelease(undefined);
      const ok = setPreference(autoKey, true);
      return setPreference(muteKey, false) && ok;
    },
    check: () => check(),
    checkWithFeedback: () => void check(true, true),
  };
}
