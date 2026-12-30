/**
 * 共用启动及手动检查的正式版本结果。检查结果在窗口内保留，失败可以重试。
 * @author ahui
 */
import { useState } from "react";
import {
  Download,
  RefreshCw,
  ExternalLink,
  Sparkles,
  Github,
  MessageSquarePlus,
} from "lucide-react";
import { openProjectLink } from "../../lib/projectLinks";
import logo from "../../../src-tauri/icons/icon.png";
import { version } from "../../../package.json";
import { WhatsNewDialog } from "../WhatsNewDialog";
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
  // 保留旧调用方参数，关于页不再渲染独立 Star 提示，避免偏离统一设置页结构。
  showStar: _showStar,
  dismiss: _dismiss,
}: {
  updates: ReturnType<typeof useUpdates>;
  showStar: boolean;
  dismiss: () => void;
}) {
  const { busy, checkWithFeedback, release, error } = updates;
  const testPackage = import.meta.env.VITE_TEST_PACKAGE === "true";
  const [history, setHistory] = useState(false);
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
  const summary = release?.notes
    ? readableNotes(release.notes)
        .split(/\r?\n/)
        .filter(
          (s) =>
            /^[-*]\s/.test(s) && !s.includes("https://") && s.length <= 140,
        )
        .slice(0, 3)
    : [];
  return (
    <section className="settings-card about-card">
      <div className="setting-row about-identity">
        <img src={logo} width={40} height={40} draggable={false} alt="" />
        <div className="grow">
          <div className="text-title font-semibold">Agent Tips</div>
          <div className="text-caption">
            版本 v{version}
            {testPackage ? "（测试包）" : ""}
          </div>
        </div>
        {release?.newer ? (
          <button
            className="btn primary"
            onClick={() =>
              void openProjectLink({
                target: "release",
                tag: release.tag ?? "v" + release.version,
              })
            }
          >
            <Download />
            下载 v{release.version}
          </button>
        ) : (
          <button
            className="btn"
            onClick={checkWithFeedback}
            disabled={updates.manual}
          >
            <RefreshCw className={busy ? "animate-spin" : ""} />
            {updates.manual ? "正在检查" : "检查更新"}
          </button>
        )}
      </div>
      <div className="setting-row" role="status">
        <span className={error ? "danger" : ""}>{message}</span>
        {release?.newer && (
          <button
            className="btn ml-auto"
            disabled={updates.manual}
            onClick={checkWithFeedback}
          >
            重新检查
          </button>
        )}
      </div>
      {release && (
        <div className="setting-stack">
          <strong>
            {error ? "上次成功检查" : "最新正式版"} · v{release.version}{" "}
            {release.published?.slice(0, 10)}
          </strong>
          {!!summary.length && (
            <ul className="space-y-1 muted">
              {summary.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="setting-row links">
        <button
          className="btn"
          onClick={() => void openProjectLink({ target: "home" })}
        >
          <Github />
          项目主页
        </button>
        <button
          className="btn"
          onClick={() => void openProjectLink({ target: "releases" })}
        >
          <ExternalLink />
          更新日志
        </button>
        <button
          className="btn"
          aria-haspopup="dialog"
          onClick={() => setHistory(true)}
        >
          <Sparkles />
          近期更新
        </button>
        {history && <WhatsNewDialog manualClose={() => setHistory(false)} />}
        <button
          className="btn"
          onClick={() => void openProjectLink({ target: "issues" })}
        >
          <MessageSquarePlus />
          问题反馈
        </button>
      </div>
    </section>
  );
}
