/**
 * 渲染异常时保留独立的本机恢复入口。无需查询工作台状态，也不把原始异常交给反馈网站。
 * @author ahui
 */
import { Component, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  Copy,
} from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { version } from "../../package.json";
import { writeClipboardText } from "../lib/clipboard";
import { revealWindow } from "../lib/interfacePrefs";
import { WindowBar } from "./WindowBar";

type Kind = "library" | "render";
/** 只生成允许公开的固定字段，异常消息、堆栈和系统路径不会进入剪贴板。 */
export function diagnostic(kind: Kind) {
  return [
    "Agent Tips v" + version,
    "运行环境：" + (isTauri() ? "Windows 桌面端" : "浏览器预览"),
    "错误类别：" +
      (kind === "render" ? "界面显示异常" : "本地提示词库读取失败"),
  ].join("\n");
}

/** 只在用户主动操作时重试。读取失败时不挂载可写工作台，不用默认值覆盖原库。 */
export function RecoveryScreen({
  kind,
  error,
  retry,
}: {
  kind: Kind;
  error?: unknown;
  retry: () => void;
}) {
  const [message, setMessage] = useState("");
  const desktop = isTauri();
  const render = kind === "render";
  const action = async (fn: () => Promise<unknown>, success = "") => {
    try {
      await fn();
      setMessage(success);
    } catch {
      setMessage("操作失败，请检查目录权限或系统设置后重试。");
    }
  };
  const detail =
    error === "future"
      ? "本机数据格式较新，请下载兼容的版本。"
      : error === "invalid"
        ? "数据格式无法识别，请先保存原数据库，再核对备份。"
        : "请检查磁盘可用空间、数据库占用情况和本机目录的读写权限。";
  return (
    <main className="recovery-screen">
      <WindowBar title="Agent Tips" icon={AlertTriangle} />
      <div className="scroll grow">
        <section className="settings-card mx-auto" role="alert">
          <div className="setting-stack">
            <strong>
              {render ? "界面暂时无法显示" : "提示词库无法读取，原数据已保留。"}
            </strong>
            <p>
              {render
                ? "重新加载后可继续使用已保存的数据。尚未保存的输入可能丢失。"
                : detail}
            </p>
            {desktop && (
              <div className="flex flex-wrap gap-2">
                {(["data", "backups"] as const).map((target) => (
                  <button
                    key={target}
                    className="btn"
                    onClick={() =>
                      void action(() => invoke("backup_open", { target }))
                    }
                  >
                    <FolderOpen />
                    {target === "data" ? "打开数据目录" : "查看本机备份"}
                  </button>
                ))}
                <button
                  className="btn"
                  onClick={() =>
                    void action(() =>
                      invoke("open_link", {
                        target: render ? "issues" : "latest",
                      }),
                    )
                  }
                >
                  {render ? "问题反馈" : "下载兼容版本"}
                  <ExternalLink />
                </button>
              </div>
            )}
          </div>
          <div className="buttons flex-wrap">
            <button
              className="btn"
              onClick={() =>
                void action(
                  () => writeClipboardText(diagnostic(kind)),
                  "已复制版本、运行环境和错误类别",
                )
              }
            >
              <Copy />
              复制错误信息
            </button>
            <button className="btn primary" onClick={retry}>
              <RefreshCw />
              重新加载
            </button>
          </div>
          {message && <p role="status">{message}</p>}
        </section>
      </div>
    </main>
  );
}

/** 只拦截 React 子树异常。网络、表单和系统命令继续使用各自的局部失败处理。 */
export class FrontendErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    void revealWindow();
  }
  render() {
    return this.state.failed ? (
      <RecoveryScreen kind="render" retry={() => window.location.reload()} />
    ) : (
      this.props.children
    );
  }
}
