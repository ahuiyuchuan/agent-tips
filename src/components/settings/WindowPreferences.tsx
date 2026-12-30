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
  windowPreferenceWrite,
} from "../../lib/windowPreferences";
import { useListFocus } from "../../hooks/useRowAnchor";
import { HelpTip } from "../ui/HelpTip";
import { Switch } from "../ui/switch";

function message(error: unknown, fallback = "请重试。") {
  return typeof error === "string" && error.trim() ? error : fallback;
}

/** 失焦后系统设置可能被用户修改。重新激活时核实一次，旧查询不能覆盖较新的保存结果。 */
export function WindowPreferences({ busy }: { busy: boolean }) {
  const desktop = isTauri();
  const [startup, setStartup] = useState<Registration>();
  const [tray, setTray] = useState<boolean>();
  const [errors, setErrors] = useState({ startup: "", tray: "", write: "" });
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState(false);
  const generation = useRef(0);
  const retry = useRef<HTMLButtonElement>(null);
  const restoreFocus = useListFocus();
  const writing = useRef(false);
  const currentRead = useRef<number>();
  // 只合并用户在同一轮核实时的重复点击。激活和保存后的读取需要看到更新的系统状态。
  const refresh = async (problem = "", manual = false) => {
    if (manual && (writing.current || currentRead.current !== undefined))
      return;
    const request = ++generation.current;
    currentRead.current = request;
    const fromRetry = manual && document.activeElement === retry.current;
    setReading(true);
    // 切到其他设置再回来时，先等已经提交给 Windows 的写入结束，不能用写入前的旧值解锁。
    const change = windowPreferenceWrite();
    if (change) {
      try {
        await change;
      } catch (e) {
        problem = message(e, "保存失败，请核对当前状态。");
      }
      if (generation.current !== request) return;
    }
    const [launchState, trayState] = await Promise.allSettled([
      autoLaunch(),
      trayPreference(),
    ]);
    if (generation.current !== request) return;
    currentRead.current = undefined;
    setReading(false);
    // 保留最后一次确认的读数，未知项停用并关联到自己这一条错误，不能把失败显示为已关闭。
    if (launchState.status === "fulfilled") setStartup(launchState.value);
    if (trayState.status === "fulfilled") setTray(trayState.value);
    if (
      fromRetry &&
      !problem &&
      launchState.status === "fulfilled" &&
      trayState.status === "fulfilled" &&
      (document.activeElement === retry.current ||
        document.activeElement === document.body)
    ) {
      // 成功后错误行撤下。回到发生问题的开关，系统禁用时优先回到同一行的帮助按钮。
      restoreFocus(() => {
        const target = document.getElementById(
          errors.tray && !errors.startup ? "pref-tray" : "pref-startup",
        );
        return target?.matches(":disabled")
          ? target
              .closest(".setting-row")
              ?.querySelector<HTMLElement>(".help-trigger")
          : target;
      });
    }
    setErrors({
      startup:
        launchState.status === "rejected"
          ? "开机自动启动未读取，" + message(launchState.reason)
          : "",
      tray:
        trayState.status === "rejected"
          ? "关闭到系统托盘未读取，" + message(trayState.reason)
          : "",
      write: problem,
    });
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
    if (!desktop || busy || writing.current || windowPreferenceWrite()) return;
    const request = ++generation.current;
    writing.current = true;
    setPending(true);
    setErrors((old) => ({ ...old, write: "" }));
    let problem = "";
    try {
      await windowPreferenceWrite(save);
    } catch (e) {
      problem = message(e, "保存失败，请核对当前状态。");
    }
    if (request !== generation.current) return;
    await refresh(problem);
    writing.current = false;
    if (request + 1 === generation.current) setPending(false);
  };
  const locked = busy || pending || !desktop;
  // 未读取时保留最后一次确认的开关位置，但不再用上次的状态提供改写或移除系统登记的动作。
  const registration = errors.startup ? undefined : startup;
  const blocked = registration === "disabled" || registration === "blocked";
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
          {registration === "moved" && (
            <p className="muted">
              启动项指向其他位置。可改用当前程序，或关闭开机启动。
            </p>
          )}
          {!desktop && (
            <p className="muted">请在 Windows 桌面端设置启动和托盘。</p>
          )}
        </div>
        {registration === "moved" && (
          <button
            type="button"
            className="btn"
            disabled={locked}
            onClick={() => void change(() => autoLaunch(true))}
          >
            改用当前程序
          </button>
        )}
        {registration === "disabled" && (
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
          describedBy={errors.startup ? "startup-unavailable" : undefined}
          disabled={locked || !!errors.startup || !startup || blocked}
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
          describedBy={errors.tray ? "tray-unavailable" : undefined}
          disabled={locked || !!errors.tray || typeof tray !== "boolean"}
          onChange={(value) => void change(() => trayPreference(value))}
        />
      </div>
      {(errors.write || errors.startup || errors.tray) && (
        <div className="setting-row">
          <div role="alert" className="danger grow">
            {errors.write && <p>{errors.write}</p>}
            {errors.startup && <p id="startup-unavailable">{errors.startup}</p>}
            {errors.tray && <p id="tray-unavailable">{errors.tray}</p>}
          </div>
          <button
            type="button"
            className="btn"
            ref={retry}
            disabled={locked || reading}
            aria-busy={reading}
            onClick={() => void refresh("", true)}
          >
            重新读取
          </button>
        </div>
      )}
    </>
  );
}
