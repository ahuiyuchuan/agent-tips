/**
 * 提示词库入口。页签仅切换视图，不触碰工作台、草稿及本地提示词。
 * 来源管理在本地页同样可达，使内网用户能在首次请求前选定团队目录。
 * @author ahui
 */
import { useId, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Database, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import type { OnlineLibrary } from "../../hooks/useOnlinePrompts";
import type {
  OnlineItem,
  OnlinePrompt,
  OnlineStatus,
} from "../../lib/online/catalog";
import { Actions } from "../ui";
import { openHelp } from "./HelpLink";
import { onlineError } from "../../lib/online/errors";
import { IconButton } from "../ui/HoverTip";
import { HelpTip } from "../ui/HelpTip";
import { PageTabs } from "../ui/page-tabs";
import { Select } from "../ui/select";
import { OnlinePromptList } from "./OnlinePromptList";
import { SourceManagerPanel } from "./SourceManagerPanel";
import "../../styles/online.css";

/** 仅在本地写入成功后通知仍打开的详情，查看动作绑定实际提交的本地 ID。 */
export type DetailSaved = (message: string, view?: () => void) => void;

/** 列表和详情共用的操作，复制及持久化都交回工作台已有的确认、锁定与历史逻辑。 */
export interface OnlineActions {
  online: OnlineLibrary;
  onCheckUpdate?: () => void;
  viewLocal?: (item: OnlineItem) => void;
  status: (item: OnlineItem) => OnlineStatus;
  save: (item: OnlineItem, saved?: DetailSaved) => void;
  useItems: (
    items: OnlinePrompt[],
    append: boolean,
    values?: Record<string, string>,
    /** 只有真正使用成功时才关闭试填窗口，工作台校验失败和取消确认仍可返回修改。 */
    applied?: () => void,
  ) => void;
  copy: (name: string, text: string, done?: () => void) => void;
  busy: boolean;
}

interface Props extends OnlineActions {
  children: ReactNode;
  visible?: boolean;
  active: boolean;
  setActive: (on: boolean) => void;
}

const pages = [
  { value: "local", label: "本地提示词库" },
  { value: "online", label: "在线提示词库" },
] as const;

/**
 * 本地列表始终挂载，保留编辑前的关键词、拖拽顺序和浏览位置。
 * @param props 本地列表、当前页签、已加载的来源及工作台回调。
 * @returns 具备键盘导航和独立滚动区域的两个提示词库面板。
 */
export function PromptLibraryPage({
  children,
  visible = true,
  active,
  setActive,
  ...actions
}: Props) {
  const prefix = useId();
  const [manage, setManage] = useState<string>();
  const switching = useRef(false);
  const { online } = actions;
  const { settings, source, busy, refreshing } = online;

  // 菜单与来源共用生命周期，切换后卸载旧 Portal，不给未配置跳转的团队来源显示空菜单。
  const menu: React.ComponentProps<typeof Actions>["items"] = [];
  if (active && source && settings?.enabled) {
    if (source.id === "official")
      menu.push([
        "如何贡献提示词",
        ExternalLink,
        () => void openHelp("contribute"),
      ]);
    if (source.home)
      menu.push(["查看来源仓库", ExternalLink, () => void online.open("home")]);
    if (source.feedback)
      menu.push(["反馈问题", ExternalLink, () => void online.open("feedback")]);
  }
  // 保存成功后才切换选中项，失败时保留原来源及对应的检索状态。
  const switchSource = async (current: string) => {
    if (switching.current || busy || current === source?.id) return;
    switching.current = true;
    try {
      await online.configure({ current });
    } catch (error) {
      toast.error(onlineError(error).message);
    } finally {
      switching.current = false;
    }
  };

  return (
    <div className="library-page">
      <div className="library-tabs">
        <PageTabs
          tabPrefix={prefix}
          label="提示词库视图"
          items={pages}
          value={active ? "online" : "local"}
          onValueChange={(key) => setActive(key === "online")}
        />
        {active && settings?.enabled && (
          <HelpTip side="bottom" title="在线提示词和本地提示词有什么区别">
            在线提示词可以直接使用，也可以添加到本地独立编辑。在线内容更新后，本地副本不会自动改变，可以查看差异后再决定是否更新。
          </HelpTip>
        )}
        <div className="library-tools">
          {active && source && settings?.enabled && (
            <div className="source-choice">
              <Database aria-hidden />
              <Select
                label="当前来源"
                value={source.id}
                options={settings.sources.map((s) => [s.id, s.name])}
                onChange={(id) => void switchSource(id)}
                disabled={busy}
              />
            </div>
          )}
          <IconButton
            title="管理来源"
            onClick={() => setManage("")}
            aria-haspopup="dialog"
            aria-expanded={manage !== undefined}
          >
            <Settings2 />
          </IconButton>
          {active && settings?.enabled && (
            <IconButton
              title={refreshing ? "正在刷新" : "刷新当前来源"}
              onClick={online.refresh}
              disabled={busy || refreshing || !source}
              aria-busy={refreshing}
            >
              <RefreshCw className={refreshing ? "animate-spin" : ""} />
            </IconButton>
          )}
          {!!menu.length && (
            <Actions
              key={source?.id}
              name="当前来源"
              items={menu}
              disabled={busy}
            />
          )}
        </div>
      </div>
      <div
        className="library-pane"
        role="tabpanel"
        id={prefix + "-panel-local"}
        aria-labelledby={prefix + "-tab-local"}
        hidden={active}
      >
        {children}
      </div>
      <div
        className="library-pane"
        role="tabpanel"
        id={prefix + "-panel-online"}
        aria-labelledby={prefix + "-tab-online"}
        hidden={!active}
      >
        <OnlinePromptList
          {...actions}
          active={visible && active}
          manage={(id) => {
            if (!id || id === source?.id) setManage(id ?? "");
          }}
        />
      </div>
      {manage !== undefined && (
        <SourceManagerPanel
          online={online}
          editId={manage || undefined}
          onCheckUpdate={actions.onCheckUpdate}
          onView={
            active
              ? undefined
              : () => {
                  setManage(undefined);
                  setActive(true);
                }
          }
          close={() => setManage(undefined)}
        />
      )}
    </div>
  );
}
