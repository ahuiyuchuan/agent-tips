/**
 * 只在用户操作时读取 GitHub 正式发布信息。检查结果在窗口内保留，失败可以重试。
 * @author ahui
 */
import { toast } from "sonner";
import { useState, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
interface Release {
  version: string;
  newer: boolean;
  notes: string;
  published: string;
}

/** undefined 表示尚未检查，null 表示仓库可访问且未发布稳定版。 */
export function useUpdates() {
  const [release, setRelease] = useState<Release | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const check = async (notify = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (!isTauri()) throw "请在桌面应用中检查更新";
      const current = await invoke<Release | null>("check_update");
      setRelease(current);
      if (notify)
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
      const reason = typeof err === "string" ? err : "检查更新失败，请稍后重试";
      setError(reason);
      if (notify) toast.error(reason);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return {
    release,
    busy,
    error,
    check: () => check(),
    checkWithFeedback: () => void check(true),
  };
}
