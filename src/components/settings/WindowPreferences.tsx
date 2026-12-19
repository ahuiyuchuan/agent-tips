/**
 * 系统托盘与启动项由本机管理，设置页以重新读取到的实际状态为准。
 * @author ahui
 */
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import {
  autoLaunch,
  trayPreference,
  type Registration,
} from "../../lib/windowPreferences";
import { HelpTip } from "../ui/HelpTip";
import { Switch } from "../ui/switch";

const readError = "无法读取当前状态，请重试。";
function message(error: unknown) {
  return typeof error === "string" ? error : readError;
}

/** 失焦后系统设置可能被用户修改。重新激活时核实一次，旧查询不能覆盖较新的保存结果。 */
export function WindowPreferences({ busy }: { busy: boolean }) {
  const desktop = isTauri();
  const [startup, setStartup] = useState<Registration>();
  const [tray, setTray] = useState<boolean>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const writing = useRef(false);
  const refresh = async (problem = "") => {
    const request = ++generation.current;
    const [launchState, trayState] = await Promise.allSettled([
      autoLaunch(),
      trayPreference(),
    ]);
    if (generation.current !== request) return;
    setStartup(
      launchState.status === "fulfilled" ? launchState.value : undefined,
    );
    setTray(trayState.status === "fulfilled" ? trayState.value : undefined);
    setError(
      problem ||
        (launchState.status === "rejected"
          ? message(launchState.reason)
          : trayState.status === "rejected"
            ? message(trayState.reason)
            : ""),
    );
  };
  useEffect(() => {
    if (!desktop) return;
    const check = () => {
      if (!writing.current) void refresh();
    };
    check();
    window.addEventListener("focus", check);
    return () => {
      generation.current++;
      window.removeEventListener("focus", check);
    };
  }, [desktop]);
  const change = async (save: () => Promise<unknown>) => {
    if (!desktop || busy || writing.current) return;
    const request = ++generation.current;
    writing.current = true;
    setPending(true);
    setError("");
    let problem = "";
    try {
      await save();
    } catch (e) {
      problem = message(e);
    }
    if (request !== generation.current) return;
    await refresh(problem);
    writing.current = false;
    if (request + 1 === generation.current) setPending(false);
  };
  const locked = busy || pending || !desktop;
  const blocked = startup === "disabled" || startup === "blocked";
  return (
    <>
      <div className="setting-row">
        <div className="grow min-w-0">
          <div className="flex gap-1 items-center">
            <label htmlFor="pref-startup">
              <strong>开机自动启动</strong>
            </label>
            <HelpTip title="开机自动启动">
              仅当前 Windows
              用户登录时启动并显示主窗口。移动程序后，请在这里更新启动位置。
            </HelpTip>
          </div>
          {blocked && (
            <p className="muted">
              Windows 已停用该启动项，请在任务管理器中核对。
            </p>
          )}
          {startup === "moved" && (
            <p className="muted">
              启动项指向其他位置。可改用当前程序，或关闭开机启动。
            </p>
          )}
          {!desktop && (
            <p className="muted">请在 Windows 桌面端设置启动和托盘。</p>
          )}
        </div>
        {startup === "moved" && (
          <button
            type="button"
            className="btn"
            disabled={locked}
            onClick={() => void change(() => autoLaunch(true))}
          >
            改用当前程序
          </button>
        )}
        {startup === "disabled" && (
          <button
            type="button"
            className="btn"
            disabled={locked}
            onClick={() => void change(() => autoLaunch(false))}
          >
            移除登记
          </button>
        )}
        <Switch
          id="pref-startup"
          label="开机自动启动"
          checked={startup === "enabled" || startup === "moved"}
          disabled={locked || !startup || blocked}
          onChange={(value) => void change(() => autoLaunch(value))}
        />
      </div>
      <div className="setting-row">
        <div className="grow flex gap-1 items-center">
          <label htmlFor="pref-tray">
            <strong>关闭到系统托盘</strong>
          </label>
          <HelpTip title="关闭到系统托盘">
            点击关闭或按 Alt + F4
            时保留当前页面。要完全退出，请右键单击托盘图标并选择「退出 Agent
            Tips」。
          </HelpTip>
        </div>
        <Switch
          id="pref-tray"
          label="关闭到系统托盘"
          checked={tray === true}
          disabled={locked || typeof tray !== "boolean"}
          onChange={(value) => void change(() => trayPreference(value))}
        />
      </div>
      {error && (
        <div className="setting-row">
          <p role="alert" className="danger grow">
            {error}
          </p>
          <button
            type="button"
            className="btn"
            disabled={locked}
            onClick={() => void refresh()}
          >
            重新读取
          </button>
        </div>
      )}
    </>
  );
}
