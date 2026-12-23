/**
 * 升级摘要离线可读，已读水位只在当前设备前进。与远端发布说明分开，
 * 避免把尚未下载的更新或预览能力误写到正式版历史中。
 * @author ahui
 */
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { ExternalLink, Sparkles } from "lucide-react";
import { version } from "../../package.json";
import { Modal } from "./ui";

const seenKey = "agent-tips.whats-new.seen";
const previewBuild =
  import.meta.env.DEV || import.meta.env.VITE_TEST_PACKAGE === "true";
// 仅收录可在正式发布页查看的版本。旧设备上的已读版本仍可用来判断是否升级。
const history = [
  {
    version: "1.0.0",
    items: [
      [
        "整理",
        "把文档和聊天里的提示词存入本地库，在应用内双击 Shift 快速查找。",
      ],
      [
        "复用",
        "把项目规范、开发要求和审查清单存为常用组合，每次只填变化的内容。",
      ],
      [
        "预览",
        "按任务组合提示词和上下文，可关联禅道工单。复制前核对完整内容。",
      ],
      ["协作", "通过分享文件或团队在线提示词库分发模板，更新前可查看差异。"],
      ["隐私", "自行决定是否保留草稿和复制历史。应用不会自动把内容发送给 AI。"],
      [
        "备份",
        "支持本机双库备份和恢复，恢复前保留安全副本。定期备份默认关闭。",
      ],
      ["桌面", "记住窗口布局，可选托盘和开机启动。点击带圆点的设置查看新版。"],
    ],
  },
  {
    version: "1.1.0",
    items: [
      ["管理", "支持自定义分类以及流程、阶段管理，可拖动排序并迁移已有内容。"],
      ["资料", "资料字段和正文共用本地资料选择入口，仍可手动填写路径或网址。"],
      [
        "禅道",
        "记住账号和密码后可在令牌失效时自动重新认证，工单仅点击标题打开详情。",
      ],
      ["桌面", "统一搜索使用应用内双击 Shift，关闭到系统托盘默认开启。"],
      ["更新", "关于页移除重复的近期更新入口，更新日志打开完整发布列表。"],
    ],
  },
];

/**
 * 按设备上次已读至当前版本的区间筛选摘要。预发行版和降级不改变已读位置。
 * @param seen 本机已读版本，缺失或无效时只建立起点，避免初次使用被误判为升级。
 * @param current 当前应用的三段数字版本，不带 v 前缀。
 * @param preview 预览或测试构建只列出早于当前版本的正式发布内容，不推进已读水位。
 * @returns mark 为需要记下的新版本或 null，entries 只包含区间内已发布的非空摘要。
 */
export function since(seen: string | null, current: string, preview = false) {
  const valid = (value: string) =>
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) &&
    value.split(".").every((v) => Number.isSafeInteger(Number(v)));
  const compare = (a: string, b: string) => {
    const right = b.split(".").map(Number);
    return (
      a
        .split(".")
        .map((part, i) => Number(part) - right[i])
        .find((delta) => delta !== 0) ?? 0
    );
  };
  if (!valid(current)) return { mark: null, entries: [] };
  if (!seen || !valid(seen))
    return { mark: preview ? null : current, entries: [] };
  if (compare(seen, current) >= 0) return { mark: null, entries: [] };
  return {
    mark: preview ? null : current,
    entries: history.filter(
      (entry) =>
        entry.items.length &&
        compare(seen, entry.version) < 0 &&
        (preview
          ? compare(entry.version, current) < 0
          : compare(entry.version, current) <= 0),
    ),
  };
}

/** 手动回看不修改已读位置。没有旧记录时无法认定发生升级，只建立起点。 */
export function WhatsNewDialog({ manualClose }: { manualClose?: () => void }) {
  const [state] = useState(() => {
    try {
      return since(localStorage.getItem(seenKey), version, previewBuild);
    } catch {
      return { entries: [], mark: null };
    }
  });
  const [open, setOpen] = useState(!!manualClose);
  useEffect(() => {
    if (manualClose || !state.mark || !isTauri()) return;
    const mark = () => {
      try {
        localStorage.setItem(seenKey, state.mark!);
        return true;
      } catch {
        // 无法可靠记住已读位置时，仅允许手动回看，防止每次启动都弹出。
        return false;
      }
    };
    if (!state.entries.length) {
      mark();
      return;
    }
    // 等恢复确认和已打开的编辑弹窗全部关闭后再展示，不靠延时猜测用户操作时长。
    const observer = new MutationObserver(show);
    function show() {
      if (
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]',
        )
      )
        return;
      observer.disconnect();
      if (mark()) setOpen(true);
    }
    observer.observe(document.body, { childList: true, subtree: true });
    show();
    return () => observer.disconnect();
  }, [state, manualClose]);
  if (!open) return null;
  const close = manualClose ?? (() => setOpen(false));
  const entries = manualClose
    ? since("0.0.0", version, previewBuild).entries
    : state.entries;
  return (
    <Modal
      title={manualClose ? "版本变化" : "已升级至 v" + version}
      close={close}
    >
      <div className="scroll whats-new-content">
        {entries.map((entry) => (
          <section className="whats-new-version" key={entry.version}>
            <strong className="whats-new-version-title">
              <Sparkles size={16} />v{entry.version}
            </strong>
            <ul className="whats-new-list">
              {entry.items.map(([label, summary]) => (
                <li key={summary}>
                  <span className="text-badge change-tag">{label}</span>
                  <span>{summary}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="buttons mt-4">
        <button
          className="btn"
          onClick={() =>
            void invoke("open_link", { target: "releases" }).catch(() =>
              toast.error("无法打开更新日志，请检查默认浏览器设置"),
            )
          }
        >
          完整更新日志
          <ExternalLink />
        </button>
        <button
          data-initial-focus
          className="btn primary ml-auto"
          onClick={close}
        >
          知道了
        </button>
      </div>
    </Modal>
  );
}
