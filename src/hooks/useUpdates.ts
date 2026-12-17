/**
 * 只在用户操作时读取 GitHub 正式发布信息。检查结果在窗口内保留，失败可以重试。
 * @author ahui
 */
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
  const check = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (!isTauri()) throw "请在桌面应用中检查更新";
      setRelease(await invoke<Release | null>("check_update"));
    } catch (err) {
      setError(typeof err === "string" ? err : "检查更新失败，请稍后重试");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return { release, busy, error, check };
}
