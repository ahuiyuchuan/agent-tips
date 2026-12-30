/**
 * 渲染异常时保留独立的本机恢复入口。无需查询工作台状态，也不把原始异常交给反馈网站。
 * @author ahui
 */
import { openProjectLink } from "../lib/projectLinks";
import {
  Component,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
const failures = {
  data: "无法打开数据目录，请检查本机目录权限后重试。",
  backups: "无法打开备份目录，请检查备份位置和访问权限后重试。",
  link: "无法打开网页，请检查默认浏览器设置后重试。",
  copy: "复制失败，请检查剪贴板权限或占用情况后重试。",
  reload: "重新加载失败，请保留原数据，检查应用和目录权限后重试。",
};
type Action = keyof typeof failures;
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
  retry: () => void | Promise<unknown>;
}) {
  const [message, setMessage] = useState("");
  const desktop = isTauri();
  const render = kind === "render";
  // 目录、复制与外链可分别操作。同步占用防止连击，序号只决定谁能改写反馈，不假设原生派发可撤销。
  const running = useRef(new Set<Action>());
  const [busy, setBusy] = useState<ReadonlySet<Action>>(new Set());
  const sequence = useRef(0);
  useLayoutEffect(
    () => () => {
      sequence.current++;
      running.current.clear();
    },
    [],
  );
  const state = (key: Action) => ({
    "aria-busy": busy.has(key),
    disabled: busy.has(key),
  });
  const action = async (key: Action) => {
    if (running.current.has(key)) return;
    running.current.add(key);
    setBusy(new Set(running.current));
    const request = ++sequence.current;
    const current = () => request === sequence.current;
    try {
      if (key === "reload") await retry();
      else if (key === "copy")
        await writeClipboardText(diagnostic(kind), current);
      else if (key === "link") {
        if (
          !(await openProjectLink(
            { target: render ? "issues" : "latest" },
            "inline",
          ))
        ) {
          if (current()) setMessage(failures.link);
          return;
        }
      } else await invoke("backup_open", { target: key });
      if (current())
        setMessage(key === "copy" ? "已复制版本、运行环境和错误类别" : "");
    } catch {
      if (current()) setMessage(failures[key]);
    } finally {
      if (running.current.delete(key)) setBusy(new Set(running.current));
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
                    {...state(target)}
                    onClick={() => void action(target)}
                  >
                    <FolderOpen />
                    {target === "data" ? "打开数据目录" : "查看本机备份"}
                  </button>
                ))}
                <button
                  className="btn"
                  {...state("link")}
                  onClick={() => void action("link")}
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
              {...state("copy")}
              onClick={() => void action("copy")}
            >
              <Copy />
              复制错误信息
            </button>
            <button
              className="btn primary"
              {...state("reload")}
              onClick={() => void action("reload")}
            >
              <RefreshCw
                className={busy.has("reload") ? "animate-spin" : undefined}
              />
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
