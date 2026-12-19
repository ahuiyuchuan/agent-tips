/**
 * 只在用户操作时读取 GitHub 正式发布信息。检查结果在窗口内保留，失败可以重试。
 * @author ahui
 */
import { IconButton } from "../ui/HoverTip";
import { useState } from "react";
import {
  Download,
  RefreshCw,
  ExternalLink,
  Sparkles,
  Star,
  Github,
  X,
  MessageSquarePlus,
} from "lucide-react";
import { toast } from "sonner";
import { invoke, isTauri } from "@tauri-apps/api/core";
import logo from "../../../src-tauri/icons/icon.png";
import { version } from "../../../package.json";
import { Modal } from "../ui";
import type { useUpdates } from "../../hooks/useUpdates";

/** 折叠发布说明中的项目长链接和标题标记。保留校验值与段落，始终交由 React 作为文本转义。 */
function readableNotes(notes: string) {
  return notes
    .replace(/^#{1,3} +/gm, "")
    .replace(
      /\[([^\]\n]+)\]\(https:\/\/github\.com\/ahuiyuchuan\/agent-tips\/[^\s)]+\)/g,
      "$1",
    );
}
/** 仅传递固定目的地，发布正文始终以纯文本展示，不执行其中的链接或 HTML。 */
export function About({
  updates,
  showStar,
  dismiss,
}: {
  updates: ReturnType<typeof useUpdates>;
  showStar: boolean;
  dismiss: () => void;
}) {
  const { busy, check, release, error } = updates;
  const [notes, setNotes] = useState(false);
  const open = (target: "home" | "latest" | "releases" | "issues") => {
    if (!isTauri()) return toast.info("请在桌面应用中打开项目链接");
    void invoke("open_link", { target }).catch(() =>
      toast.error("无法打开浏览器，请检查默认浏览器设置"),
    );
  };
  const message = busy
    ? "正在检查更新…"
    : error ||
      (release === undefined
        ? "从 GitHub 检查最新稳定版本"
        : release === null
          ? "暂未发布正式版本"
          : release.newer
            ? "检测到新版本：" + release.version
            : "当前已是最新版本");
  return (
    <section className="settings-card">
      <div className="setting-row">
        <img src={logo} width={40} height={40} alt="" />
        <div className="grow">
          <strong className="text-[16px]">Agent Tips</strong>
          <div className="muted text-badge">版本 v{version}</div>
        </div>
        {release?.newer && !error ? (
          <button className="btn primary" onClick={() => open("latest")}>
            <Download />
            下载 v{release.version}
          </button>
        ) : (
          <button className="btn primary" onClick={check} disabled={busy}>
            <RefreshCw className={busy ? "animate-spin" : ""} />
            {busy ? "正在检查" : "检查更新"}
          </button>
        )}
      </div>
      <div className="setting-row" role="status">
        <span className={error ? "danger" : ""}>{message}</span>
        {release?.newer && !error && (
          <button className="mini ml-auto" disabled={busy} onClick={check}>
            重新检查
          </button>
        )}
      </div>
      <div className="setting-row links">
        {/* Star 条的按钮同时承担项目主页入口，关闭后再补回链接。 */}
        {!showStar && (
          <button className="btn" onClick={() => open("home")}>
            <Github />
            项目主页
          </button>
        )}
        <button className="btn" onClick={() => open("releases")}>
          <ExternalLink />
          更新日志
        </button>
        {release?.notes.trim() && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => setNotes(true)}
          >
            <Sparkles />
            近期更新
          </button>
        )}
        <button className="btn" onClick={() => open("issues")}>
          <MessageSquarePlus />
          问题反馈
        </button>
      </div>
      {showStar && (
        <div className="setting-row star-strip">
          <Star fill="currentColor" />
          <span className="grow">
            如果 Agent Tips 对你有帮助，欢迎在 GitHub 点个 Star。
          </span>
          <button className="btn" onClick={() => open("home")}>
            <Github />
            项目主页
          </button>
          <IconButton className="icon" title="关闭提示" onClick={dismiss}>
            <X />
          </IconButton>
        </div>
      )}
      {notes && release?.notes.trim() && (
        <Modal
          wide
          title={"近期更新 · v" + release.version}
          close={() => setNotes(false)}
        >
          <div className="muted">{release.published.slice(0, 10)}</div>
          <div className="scroll whitespace-pre-wrap my-4 [overflow-wrap:anywhere]">
            {readableNotes(release.notes)}
          </div>
          <button className="btn self-end" onClick={() => open("latest")}>
            查看完整发布
          </button>
        </Modal>
      )}
    </section>
  );
}
