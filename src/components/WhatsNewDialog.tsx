/**
 * 升级摘要离线可读，已读水位只在当前设备前进。与远端发布说明分开，
 * 避免把尚未下载的更新或预览能力误写到正式版历史中。
 * @author ahui
 */
import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ChevronRight, ExternalLink, Sparkles } from "lucide-react";
import { openProjectLink } from "../lib/projectLinks";
import { version } from "../../package.json";
import { Modal } from "./ui";
import { useListFocus } from "../hooks/useRowAnchor";

const expandedVersions = 3;

const seenKey = "agent-tips.whats-new.seen";
const previewBuild =
  import.meta.env.DEV || import.meta.env.VITE_TEST_PACKAGE === "true";
// 摘要随正式版本维护，开发和测试构建跳过当前版本。旧设备上的已读版本仍可用来判断是否升级。
const history = [
  {
    version: "1.0.0",
    items: [
      [
        "新增",
        "把文档和聊天里的提示词存入本地库，在应用内双击 Shift 快速查找。",
      ],
      [
        "新增",
        "把项目规范、开发要求和审查清单存为常用组合，每次只填变化的内容。",
      ],
      [
        "新增",
        "按任务组合提示词和上下文，可关联禅道工单。复制前核对完整内容。",
      ],
      ["新增", "通过分享文件或团队在线提示词库分发模板，更新前可查看差异。"],
      ["新增", "自行决定是否保留草稿和复制历史。应用不会自动把内容发送给 AI。"],
      [
        "新增",
        "支持本机双库备份和恢复，恢复前保留安全副本。定期备份默认关闭。",
      ],
      ["新增", "记住窗口布局，可选托盘和开机启动。点击带圆点的设置查看新版。"],
    ],
  },
  {
    version: "1.1.0",
    items: [
      ["新增", "支持自定义分类以及流程、阶段管理，可拖动排序并迁移已有内容。"],
      ["改进", "资料字段和正文共用本地资料选择入口，仍可手动填写路径或网址。"],
      [
        "修复",
        "修复禅道返回未登录时未能自动恢复的问题。工单仅点击标题打开详情。",
      ],
      ["改进", "统一搜索使用应用内双击 Shift，关闭到系统托盘默认开启。"],
      ["改进", "关于页移除重复的近期更新入口，更新日志打开完整发布列表。"],
    ],
  },
  {
    version: "1.2.0",
    items: [
      [
        "改进",
        "搜索、组合与长预览可接着上次的位置操作，在线试填只带入已选成员需要的填写。",
      ],
      [
        "改进",
        "切换常用组合保留工单，解除关联只取消对应勾选。单条和批量说明按实际范围引用。",
      ],
      ["修复", "保存、复制和撤销时保护后续输入，历史未保存时可单独补记。"],
      [
        "改进",
        "本地资料可在预览中定位修改。分享时保留有效的路径转换，恢复备份前可核对覆盖范围。",
      ],
      ["新增", "预览中可单独复制主提示词、附加片段、任务说明或关联工单组。"],
    ],
  },
  {
    version: "1.2.1",
    items: [
      [
        "修复",
        "操作通知恢复在窗口底部居中显示，切换页面、打开弹窗或滚动列表时不再随工具栏移动。",
      ],
      [
        "改进",
        "统一通知的状态图标、长文本换行和关闭按钮，撤销、查看与重试仍可从通知中操作。",
      ],
    ],
  },
  {
    version: "1.2.2",
    items: [
      [
        "修复",
        "已关联工单移出待办后，工作台保留原预览、单项说明和手改正文，可继续核对和复制。",
      ],
      [
        "改进",
        "展开关联工单可复制原链接。追问中已引用的链接也可继续使用，或移除后保留其他手填行。",
      ],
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
    entries: history
      .filter(
        (entry) =>
          entry.items.length &&
          compare(seen, entry.version) < 0 &&
          (preview
            ? compare(entry.version, current) < 0
            : compare(entry.version, current) <= 0),
      )
      .sort((a, b) => compare(b.version, a.version)),
  };
}

/** 手动回看不修改已读位置。没有旧记录时无法认定发生升级，只建立起点。 */
export function WhatsNewDialog({ manualClose }: { manualClose?: () => void }) {
  const [state] = useState(() => {
    try {
      const seen = localStorage.getItem(seenKey);
      return { ...since(seen, version, previewBuild), seen };
    } catch {
      return { entries: [], mark: null, seen: null };
    }
  });
  const [open, setOpen] = useState(!!manualClose);
  const [all, setAll] = useState(false);
  const focusAfterExpand = useListFocus();
  const firstEarlier = useRef<HTMLButtonElement>(null);
  // 等待系统派发时仍可关闭。旧窗口的成功回调不能关掉用户后来重新打开的摘要。
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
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
  const visible = all ? entries : entries.slice(0, expandedVersions);
  const hidden = entries.length - visible.length;
  const complete = async () => {
    const opened = await openProjectLink(
      entries.length === 1
        ? { target: "release", tag: "v" + entries[0].version }
        : { target: "releases" },
    );
    if (opened && active.current) {
      active.current = false;
      close();
    }
  };
  return (
    <Modal
      compact
      title={manualClose ? "近期更新" : "已更新到 v" + version}
      icon={Sparkles}
      description={
        !manualClose && state.seen ? `自 v${state.seen} 以来的更新` : undefined
      }
      showClose={false}
      close={close}
    >
      <div className="scroll whats-new-content">
        {visible.map((entry, index) => (
          <section className="whats-new-version" key={entry.version}>
            <div className="whats-new-release-heading">
              <h3>v{entry.version}</h3>
              <button
                type="button"
                ref={index === expandedVersions ? firstEarlier : undefined}
                data-initial-focus={index === 0 ? "" : undefined}
                aria-label={`v${entry.version} 详情`}
                className="text-caption"
                onClick={() =>
                  void openProjectLink({
                    target: "release",
                    tag: "v" + entry.version,
                  })
                }
              >
                详情 <ExternalLink size={12} />
              </button>
            </div>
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
        {hidden > 0 && (
          <button
            type="button"
            className="text-caption"
            onClick={() => {
              // 展开时按钮会卸载。让键盘从第一条新增摘要继续，不退到弹窗根节点后重走旧版。
              focusAfterExpand(() => firstEarlier.current);
              setAll(true);
            }}
          >
            <ChevronRight size={14} />
            还有 {hidden} 个更早的版本
          </button>
        )}
      </div>
      <div className="buttons">
        <button className="btn" onClick={() => void complete()}>
          查看完整更新内容
        </button>
        <button className="btn primary" onClick={close}>
          知道了
        </button>
      </div>
    </Modal>
  );
}
