/**
 * 侧栏切页保留当前组合；只将明确保存的模板、组合、偏好和成功复制的历史落盘。
 * 复制和保存共用互斥入口，避免连击时基于同一个旧版本重复提交。
 * @author ahui
 */
import { writeClipboardText } from "./lib/clipboard";
import {
  PromptLibraryPage,
  type DetailSaved,
} from "./components/prompts/PromptLibraryPage";
import { PromptDiffDialog } from "./components/prompts/PromptDiffDialog";
import { settingsKey, useOnlinePrompts } from "./hooks/useOnlinePrompts";
import { sidebarKey } from "./hooks/useSidebarCollapsed";
import { planReset, type ResetKind, type ResetSession } from "./lib/reset";
import {
  compareLibrary,
  requestFor,
  requestCurrent,
  planOnline,
  snapshot,
  matchSnapshots,
  reconcileSelection,
  type SaveRequest,
} from "./lib/online/import";
import type {
  OnlineItem,
  OnlinePrompt,
  OnlineStatus,
} from "./lib/online/catalog";
import { inspect, pathsIn, descriptions } from "./lib/references";
import { Sidebar, NavItem, RailMenu } from "./components/shell/Sidebar";
import { ShortcutDialog } from "./components/ShortcutDialog";
import { SortableList } from "./components/ui/sortable-list";
import { OrderedPromptEditor } from "./components/ComboEditor";
import { HelpTip } from "./components/ui/HelpTip";
import { SegmentedControl } from "./components/ui/segmented-control";
import { TextMenu } from "./components/ui/context-menu";
import { HoverTip, IconButton } from "./components/ui/HoverTip";
import { sameDraft, stagedDrafts, draftImpact } from "./lib/drafts";
import { FileText as HistoryText } from "lucide-react";
import { excerpt } from "./lib/fragmentSearch";
import { historyLimit } from "./lib/prompts";
import { Highlight, SearchInput } from "./components/ui/search-input";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { pendingEditors, useUnsaved } from "./hooks/useUnsaved";
import { useSearchShortcut } from "./hooks/useSearchShortcut";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Toaster, toast } from "sonner";
import {
  Bookmark,
  Star,
  BookmarkPlus,
  Copy,
  History,
  Layers3,
  LibraryBig,
  Moon,
  Pencil,
  Plus,
  Network,
  Settings2,
  Sun,
  Trash2,
  Clock3,
  ListRestart,
  ListOrdered,
  ListMinus,
  TextCursorInput,
  Eye,
  ListPlus,
  Search,
  Share2,
  Download,
  Layers,
} from "lucide-react";
import { loadLibrary, saveLibrary, resetLibrary } from "./lib/api";
import { recordCopy } from "./lib/fragmentSearch";
import { OrganizationDialog } from "./components/OrganizationDialog";
import {
  activeStage,
  available as enabledItem,
  stageTarget,
  type Stage,
} from "./lib/organization";
import { roleOf, switchStage } from "./lib/workflow";
import {
  compose,
  localCategories,
  notesKey,
  linkKey,
  issueKind,
  normalizeLinks,
  localReferencePaths,
  removePrompt,
  snapshotDraft,
  setShortcut,
  withCombos,
  starredFirst,
  reorderGroup,
  appendPromptIds,
  restoreRemovedPrompt,
  restoreRemovedCombo,
  type WorkspaceDraft,
  type Prompt,
  type Library,
  type Combo,
} from "./lib/prompts";
import { Select } from "./components/ui/select";
import { Composer, Preview, isPassivePreview } from "./components/Composer";
import { Editor, LibraryView } from "./components/Library";
import { Actions, FieldLabel, Modal } from "./components/ui";
import { WindowBar } from "./components/WindowBar";
import {
  Settings,
  type LeaveSettings,
  type Tab,
} from "./components/settings/Settings";
import { useDesktopClose } from "./hooks/useDesktopClose";
import { useDesktopKeys } from "./hooks/useDesktopKeys";
import { useBackupManager } from "./hooks/useBackupManager";
import {
  initialPage,
  rememberPage,
  resetInterface,
  revealWindow,
  useInterfacePrefs,
} from "./lib/interfacePrefs";
import { resetWindowPreferences } from "./lib/windowPreferences";
import { WhatsNewDialog } from "./components/WhatsNewDialog";
import { RecoveryScreen } from "./components/FrontendErrorBoundary";
import { useUpdates } from "./hooks/useUpdates";
import { QuickAccess } from "./components/zentao/QuickAccess";
import type { Apply, TicketCopy } from "./components/zentao/TicketPrompt";
import { promptsById, resolveScenario } from "./lib/scenarios";
import { Picker } from "./components/zentao/Picker";
import { useZentao, zenViewKey } from "./hooks/useZentao";
import { useImportExport } from "./hooks/useImportExport";
import { TransferDialog } from "./components/transfer/TransferDialog";
import { GlobalSearch } from "./components/GlobalSearch";
import type { TransferMode } from "./lib/packages";
import {
  renderBatch,
  appendTickets,
  appendTicketReferences,
  matchManual,
  recommend,
  type Ticket,
  reconcile,
  type Kind,
  type Batch,
  identity,
} from "./lib/zentao";

const nav = [
  ["快捷组合", Layers3],
  ["提示词库", LibraryBig],
  ["复制历史", History],
  ["我的禅道", Network],
] as const;
/** 逐项比较，避免自定义 ID 中的分隔符影响切换判断。 */
const sameOrder = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);
const queryKey = ["library"];
type Page = (typeof nav)[number][0];
type Confirm = {
  restricted?: () => boolean;
  stash?: boolean;
  remote?: boolean;
  title: string;
  detail: string;
  action: string;
  run: () => void;
};

/** 加载失败时阻止进入可写界面，避免把默认值误存为用户现有数据。 */
export function App() {
  const query = useQuery({
    queryKey,
    queryFn: loadLibrary,
    networkMode: "always",
  });
  const [epoch, setEpoch] = useState(0);
  const [notice, setNotice] = useState<{ path: string; warning?: string }>();
  const ready = !!query.data && !query.isError;
  const updates = useUpdates(ready);
  // 子节点先在布局阶段应用数据库中的主题，再交给原生窗口完成缩放和显示。
  const revealed = useRef(false);
  useLayoutEffect(() => {
    if (!revealed.current && (ready || query.isError)) {
      revealed.current = true;
      void revealWindow();
    }
  }, [ready, query.isError]);
  if (query.isError)
    return (
      <RecoveryScreen
        kind="library"
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  if (!query.data) return <div className="empty">正在打开提示词库…</div>;
  return (
    <TextMenu
      saveSelection={(text, shortcut) =>
        window.dispatchEvent(
          new CustomEvent("agent-tips:save-selection", {
            detail: { text, shortcut },
          }),
        )
      }
    >
      <Workspace
        key={epoch}
        updates={updates}
        {...query.data}
        restored={(kind, path, warning) => {
          if (kind === "factory") setEpoch((old) => old + 1);
          setNotice({ path, warning });
        }}
      />
      {!notice && <WhatsNewDialog />}
      {notice && (
        <Modal title="恢复完成" close={() => setNotice(undefined)}>
          <div className="scroll">
            <p>
              {isTauri()
                ? "恢复前的数据已自动备份到以下目录。"
                : "恢复前的数据已备份至当前浏览器的本地存储。"}
            </p>
            <p className="my-3 select-text break-all muted">{notice.path}</p>
            {notice.warning && (
              <p className="danger" role="alert">
                {notice.warning}
              </p>
            )}
            {isTauri() && (
              <p className="muted text-caption">
                如需还原，请在设置 →
                数据的历史备份中选择对应的重置前副本。会话文件中的额外内容需手动核对。
              </p>
            )}
          </div>
          <div className="buttons mt-4">
            <button
              key={notice.path}
              className="btn"
              onClick={async ({ currentTarget }) => {
                // 关闭弹窗或更换备份后，旧按钮已卸载，不再降级写入或显示过期结果。
                const valid = () => currentTarget.isConnected;
                try {
                  await writeClipboardText(notice.path, valid);
                  if (valid()) toast.success("已复制备份位置");
                } catch {
                  if (valid()) toast.error("无法复制，请手动选择备份位置");
                }
              }}
            >
              复制备份位置
            </button>
            <button
              className="btn primary"
              data-initial-focus
              onClick={() => setNotice(undefined)}
            >
              完成
            </button>
          </div>
        </Modal>
      )}
    </TextMenu>
  );
}

/** 通过版本校验的快照驱动全局界面。未保存的输入仅在当前窗口有效。 */
function Workspace({
  data: raw,
  revision,
  updates,
  restored,
}: {
  updates: ReturnType<typeof useUpdates>;
  restored: (kind: ResetKind, path: string, warning?: string) => void;
  data: Library;
  revision: number;
}) {
  const prompts = useMemo(() => starredFirst(raw.prompts), [raw.prompts]);
  const combos = useMemo(() => starredFirst(raw.combos), [raw.combos]);
  const data = useMemo(
    () => ({ ...raw, prompts, combos }),
    [raw, prompts, combos],
  );
  const [manageCombos, setManageCombos] = useState(false);
  const client = useQueryClient();
  const [start] = useState(() => initialPage(raw.integration.enabled));
  const [page, setPage] = useState<Page>(start.page);
  const [onlineActive, setOnlineActive] = useState(start.online);
  const { resume: resumePage } = useInterfacePrefs();
  const restoringOnline = useRef(start.online);
  const online = useOnlinePrompts(
    page === "提示词库" && onlineActive,
    start.online,
  );
  useEffect(() => {
    if (restoringOnline.current) {
      if (page !== "提示词库" || !onlineActive) restoringOnline.current = false;
      else if (!online.settings && online.loading) return;
      else {
        restoringOnline.current = false;
        if (!online.settings?.enabled || !online.source) {
          setPage("快捷组合");
          setOnlineActive(false);
          return;
        }
      }
    }
    rememberPage(page, onlineActive);
  }, [
    resumePage,
    page,
    onlineActive,
    online.settings,
    online.loading,
    online.source,
  ]);
  const directory = useMemo(
    () => compareLibrary(data, online.source?.id ?? "", online.catalog),
    [data, online.source?.id, online.catalog],
  );
  const [saveRequest, setSaveRequest] = useState<
    SaveRequest & { afterSave?: DetailSaved }
  >();
  // 目录撤权、切换来源或重新发布后不能继续确认旧差异。用户已放入草稿的快照不依赖远端。
  const currentSource = useRef(online);
  currentSource.current = online;
  useEffect(() => {
    if (
      saveRequest &&
      !requestCurrent(saveRequest, online.source?.id, online.catalog)
    ) {
      setSaveRequest(undefined);
      toast.info("来源已变化，请重新选择");
    }
  }, [saveRequest, online.source?.id, online.catalog]);
  const [libraryFilter, setLibraryFilter] = useState("全部");
  const [invalidField, setInvalidField] = useState<{
    ids: string[];
    name: string;
  }>();
  const [mainIds, setIds] = useState<string[]>(
    data.prompts.some((p) => p.id === "general") ? ["general"] : [],
  );
  // 组合切换只比较最近加载或成功保存的有序引用。草稿和关闭保护仍需要完整状态。
  const baseline = useRef(mainIds);
  const [batch, setBatch] = useState<Batch>();
  const activeSelection = useRef<{ ids: string[]; batch?: Batch }>({
    ids: mainIds,
  });
  activeSelection.current = { ids: mainIds, batch };
  const [mode, setMode] = useState<Kind | "all">("all");
  const [include, setInclude] = useState(false);
  const [notesOn, setNotesOn] = useState(true);
  // 类型来自实际工单。删除最后一个 Bug 模板后保留分组，等待显式补选。
  const mixed = !!batch && new Set(batch.items.map((t) => t.kind)).size === 2;
  const ids = mixed && mode === "bug" ? batch!.secondary : mainIds;
  const [lastFlow, setLastFlow] = useState("通用");
  const [stageId, setStageId] = useState<string>();
  const [manager, setManager] = useState<"categories" | "flows">();
  const [searchFocus, setSearchFocus] = useState<number>();
  const [fillFocus, setFillFocus] = useState<number>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [savedDrafts, setSavedDrafts] = useState<WorkspaceDraft[]>(() =>
    data.persistDrafts ? data.workspaceDrafts : [],
  );
  const [checkpoint, setCheckpoint] = useState(
    data.persistDrafts ? data.savedWorkspace : undefined,
  );
  const [recovered, setRecovered] = useState(false);
  const [activeDraftId, setActiveDraftId] = useState<string>();
  const [activeDraftName, setActiveDraftName] = useState("当前草稿");
  const [draftDialog, setDraftDialog] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [discardName, setDiscardName] = useState(false);
  const [draftToRestore, setDraftToRestore] = useState<WorkspaceDraft>();
  const [draftToDelete, setDraftToDelete] = useState<WorkspaceDraft>();
  const [duplicateSelection, setDuplicateSelection] = useState<{
    prompt: Prompt;
    text: string;
    shortcut: boolean;
  }>();
  const [appendConflict, setAppendConflict] = useState<string[]>();
  const [pendingClose, setPendingClose] = useState<string[]>([]);
  useUnsaved(draftDialog && draftName !== activeDraftName, "草稿名称");
  const [closePrompt, setClosePrompt] = useState(false);
  const allowClose = useRef(false);
  // 临时版本只参与当前工作台的渲染。库列表、全局搜索、收藏、备份和默认阶段只读取持久化内容。
  const [temporary, setTemporary] = useState<Prompt[]>([]);
  const workspace = useMemo(() => {
    const inUse = new Set([...mainIds, ...(batch?.secondary ?? [])]);
    const selected = temporary.filter(
      (p) => inUse.has(p.id) && !directory.localById.has(p.id),
    );
    return selected.length
      ? { ...data, prompts: [...data.prompts, ...selected] }
      : data;
  }, [data, directory, mainIds, batch?.secondary, temporary]);
  const captureTemplates = (keys: string[]) => {
    const selected = new Set(keys);
    const snapshots = temporary.filter((p) => selected.has(p.id));
    return snapshots.length ? { snapshots } : {};
  };
  const restorable = (draft: { snapshots?: Prompt[] }, id: string) =>
    directory.localById.has(id) || !!draft.snapshots?.some((p) => p.id === id);
  const role = (id: string) =>
    roleOf(workspace.prompts.find((p) => p.id === id));
  const available = (id: string) => workspace.prompts.some((p) => p.id === id);
  const config = data.organization;
  const primaryPrompt = workspace.prompts.find((p) => p.id === ids[0]);
  const choices = (key: string) =>
    config.stages.filter(
      (s) =>
        s.flowId === key &&
        enabledItem(s) &&
        s.promptId &&
        directory.localById.has(s.promptId),
    );
  // 流程管理中的所有启用流程都应能在工作台选择。没有阶段的流程仍可作为
  // 当前配置入口，用户可以随后进入管理流程补充阶段，不因空关联被静默隐藏。
  const availableFlows = config.flows.filter(enabledItem);
  // 空流程沿用工作台原文，草稿仅记录流程 ID。恢复时也不能按旧主提示词跳回其他流程。
  const emptyFlow =
    !stageId &&
    availableFlows.some((f) => f.id === lastFlow) &&
    !choices(lastFlow).length;
  const current = emptyFlow
    ? undefined
    : activeStage(config, primaryPrompt, lastFlow, stageId);
  const currentFlow = config.flows.find((f) => f.id === current?.flowId);
  const flow =
    currentFlow && enabledItem(currentFlow)
      ? currentFlow.id
      : // 删除或迁移后的临时快照没有阶段关联，但仍应保留流程入口，
        // 让用户可以直接选择现有阶段完成迁移，不必先清空工作台。
        availableFlows.some((f) => f.id === lastFlow)
        ? lastFlow
        : "";
  const flowStatus = currentFlow?.deleted
    ? "当前流程已删除"
    : current?.deleted
      ? "当前阶段已删除"
      : currentFlow && !currentFlow.enabled
        ? "当前流程已停用"
        : current && !current.enabled
          ? "当前阶段已停用"
          : primaryPrompt && !current && !emptyFlow
            ? stageId
              ? "未关联阶段"
              : "自定义提示词"
            : "";
  // 显式选择在确认换版后才提交。普通模板只有确切匹配才显示阶段，共用提示词可延续上次选择。
  const rememberStage = (id: string, selected?: Stage) => {
    const next =
      selected ??
      activeStage(
        config,
        workspace.prompts.find((p) => p.id === id),
        lastFlow,
      );
    setStageId(next?.id);
    setLastFlow(next?.flowId ?? "通用");
  };
  const initialCategory = (name: string) =>
    config.categories.find((c) => c.id === "category:" + name && enabledItem(c))
      ?.name ?? config.categories.find((c) => c.id === config.fallbackId)!.name;
  // 只在提示词库发生变化时解析快捷条目，避免每次输入都重复解析整组长模板。
  const shortcuts = useMemo(() => {
    const lookup = new Map(data.prompts.map((p) => [p.id, p]));
    return data.shortcutIds.map((id) => {
      const p = lookup.get(id)!;
      const result = compose([p], {});
      return {
        p,
        fill: result.usesNotes || result.fields.length > 0,
        text: result.text,
      };
    });
  }, [data.prompts, data.shortcutIds]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<Prompt>();
  const [creatingShortcut, setCreatingShortcut] = useState(false);
  const shortcutList = useRef<HTMLDivElement>(null);
  const previousShortcuts = useRef(data.shortcutIds);
  useLayoutEffect(() => {
    // 新加入的条目可能在滚动区域外，首次保存后定位到最后加入的那一项。
    const previous = new Set(previousShortcuts.current);
    const added = data.shortcutIds.reduce(
      (index, id, i) => (previous.has(id) ? index : i),
      -1,
    );
    previousShortcuts.current = data.shortcutIds;
    if (added >= 0)
      shortcutList.current?.children[added]?.scrollIntoView?.({
        block: "nearest",
      });
  }, [data.shortcutIds]);
  const [managing, setManaging] = useState(false);
  const [asking, setAsking] = useState<Prompt>();
  const [combo, setCombo] = useState<Combo>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [settings, setSettings] = useState<Tab>();
  const leaveSettings = useRef<LeaveSettings>(null);
  const [comboSearch, setComboSearch] = useState("");
  const shownCombos =
    manageCombos && comboSearch.trim()
      ? data.combos.filter((c) =>
          c.name.toLowerCase().includes(comboSearch.trim().toLowerCase()),
        )
      : data.combos;
  const closeComboManager = () => {
    setManageCombos(false);
    setComboSearch("");
  };
  const libraryView = useRef({ query: "", filter: "全部", top: 0 });
  const historyTop = useRef(0);
  const [picking, setPicking] = useState(false);
  const [override, setOverride] = useState<{
    base: string;
    text: string;
    fromBatch: boolean;
    passive?: boolean;
  }>();
  // 保留导入前的本地输入。若用户在工作台重新编辑字段则以手改内容为准。
  const imported = useRef(new Map<string, string>());
  const detach = () => {
    setBatch(undefined);
    setInclude(false);
    setMode("all");
  };
  const zen = useZentao(data.integration, () => {
    detach();
    if (imported.current.size) {
      const backup = Object.fromEntries(imported.current);
      setValues((old) => ({ ...old, ...backup }));
      imported.current.clear();
    }
    if (override?.fromBatch) setOverride(undefined);
    if (batch && asking && compose([asking], {}).fields.includes(linkKey)) {
      setAsking(undefined);
      setFillFocus(undefined);
    }
    setPicking(false);
    setConfirm((old) => (old?.remote ? undefined : old));
    setDetail((old) => (old?.remote ? undefined : old));
  });
  useEffect(() => {
    if (data.persistDrafts) {
      setSavedDrafts(data.workspaceDrafts);
      setCheckpoint(data.savedWorkspace);
    }
  }, [data.persistDrafts, data.workspaceDrafts, data.savedWorkspace]);

  useEffect(() => {
    const saveSelection = (event: Event) => {
      const detail = (event as CustomEvent<{ text: string; shortcut: boolean }>)
        .detail;
      if (!detail?.text?.trim()) return;
      // 选区菜单也会收到编辑弹窗内的事件。已有编辑器保有独立草稿，不能替换其初始
      // 提示词，否则新标题与原草稿的 ID 不一致，保存时还可能跳过原有引用确认。
      if (editor) {
        toast.info("请先完成当前提示词的编辑");
        return;
      }
      const duplicate = data.prompts.find(
        (prompt) => prompt.body === detail.text,
      );
      if (duplicate) {
        setDuplicateSelection({ prompt: duplicate, ...detail });
      } else {
        setCreatingShortcut(detail.shortcut);
        setEditor({
          id: "",
          name: "",
          category: initialCategory(detail.shortcut ? "复核" : "规范"),
          body: detail.text,
          star: false,
        });
        if (/https?:\/\/|[A-Za-z]:\\|\\\\[^\\]+\\/.test(detail.text))
          toast.info("正文可能包含工单链接或本机路径，请保存前检查敏感内容");
      }
    };
    window.addEventListener("agent-tips:save-selection", saveSelection);
    return () => {
      window.removeEventListener("agent-tips:save-selection", saveSelection);
    };
  }, [data.prompts, editor, config]);

  const hasCurrentDraft = () =>
    !!batch ||
    !!override ||
    Object.values(values).some((value) => value.trim()) ||
    (mainIds.length > 0 && !(mainIds.length === 1 && mainIds[0] === "general"));
  const captureDraft = (name = activeDraftName): WorkspaceDraft => ({
    id: activeDraftId ?? crypto.randomUUID(),
    name: name.trim() || "未命名草稿",
    updatedAt: Date.now(),
    ids: mainIds,
    ...captureTemplates([...mainIds, ...(batch?.secondary ?? [])]),
    batch: batch ? { ...batch, linksOnly: false } : undefined,
    mode,
    include,
    notesOn,
    lastFlow: current?.flowId ?? lastFlow,
    stageId: current?.id ?? stageId,
    values,
    override,
    imported: Object.fromEntries(imported.current),
    zenServer: batch ? zen.session?.server : undefined,
    zenAccount: batch ? zen.session?.account : undefined,
  });
  /**
   * 启用持久化时先提交本机数据库，再更新界面状态。提交失败时调用方保留当前工作台，
   * 因为草稿可能含有用户输入、工单关联和临时预览，不能当作可丢弃缓存。
   */
  const saveDraftList = async (
    drafts: WorkspaceDraft[],
    savedWorkspace?: WorkspaceDraft,
  ) => {
    if (lock.current) return false;
    if (drafts.length > 8) {
      toast.error(
        "暂存区已满，请先切换或删除一份暂存草稿。最近保存的版本仍在。",
      );
      return false;
    }
    if (!data.persistDrafts) {
      setCheckpoint(savedWorkspace);
      setSavedDrafts(drafts);
      return true;
    }
    return commit({ ...data, workspaceDrafts: drafts, savedWorkspace }, () => {
      setCheckpoint(savedWorkspace);
      setSavedDrafts(drafts);
    });
  };
  const restoreDraft = (draft: WorkspaceDraft) => {
    const impact = draftImpact(draft, directory.localById);
    // 保存点保持原样，工作台仅使用仍有效的引用。跨站点过滤在呈现手填内容之前完成。
    draft = {
      ...draft,
      ids: impact.ids,
      batch: draft.batch && { ...draft.batch, secondary: impact.secondary },
    };
    setRecovered(impact.missing.size > 0);
    setInvalidField(undefined);
    zen.clearSelection();
    const sameAccount =
      !!draft.batch &&
      !!zen.session &&
      draft.zenServer === zen.session.server &&
      draft.zenAccount === zen.session.account;
    let restoredValues = { ...draft.values };
    let restoredBatch = draft.batch;
    let restoredOverride = draft.override;
    if (!sameAccount) {
      // 当前账号不匹配时，回退由旧工单填入的字段；原始手动输入保存在 imported 中。
      for (const [key, value] of Object.entries(draft.imported))
        restoredValues[key] = value;
    }
    if (restoredBatch && !sameAccount) {
      const ticketLinks = new Set(
        [...restoredBatch.items, ...(restoredBatch.references ?? [])].map(
          (ticket) => identity(ticket.link),
        ),
      );
      // 若有导入前的链接快照，保留它以免删掉用户手动输入的相同地址。
      if (!Object.hasOwn(draft.imported, linkKey))
        restoredValues[linkKey] = normalizeLinks(restoredValues[linkKey] ?? "")
          .split("\n")
          .filter((link) => !ticketLinks.has(identity(link)))
          .join("\n");
      restoredBatch = undefined;
      toast.info(
        "草稿中的禅道记录与当前登录账号不匹配，已解除工单关联；手动输入保留",
      );
    } else if (restoredBatch) {
      restoredBatch = {
        ...restoredBatch,
        items: zen.data
          ? reconcile(restoredBatch.items, zen.data)
          : restoredBatch.items.map((ticket) => ({
              ...ticket,
              warning: "尚未核实，请重新加载禅道待办",
            })),
        references: restoredBatch.references
          ? zen.data
            ? reconcile(restoredBatch.references, zen.data)
            : restoredBatch.references.map((ticket) => ({
                ...ticket,
                warning: "尚未核实，请重新加载禅道待办",
              }))
          : undefined,
      };
    }
    if (draft.override?.fromBatch && !sameAccount) {
      restoredOverride = undefined;
      toast.info("临时预览包含未核实的工单内容，已清除，请按当前内容重新生成");
    }
    // 空引用是合法的自由输入草稿。以空列表作为加载基准，之后不误报提示词修改。
    baseline.current =
      !draft.ids.length || data.combos.some((c) => sameOrder(c.ids, draft.ids))
        ? draft.ids
        : ["general"];
    setTemporary(draft.snapshots ?? []);
    setIds(draft.ids);
    setBatch(restoredBatch);
    setMode(restoredBatch && impact.secondary.length ? draft.mode : "all");
    setInclude(!!restoredBatch && draft.include && !impact.missing.size);
    setNotesOn(draft.notesOn);
    setLastFlow(draft.lastFlow);
    setStageId(draft.stageId);
    setValues(restoredValues);
    setOverride(restoredOverride);
    imported.current = sameAccount
      ? new Map(Object.entries(draft.imported))
      : new Map();
    const selectedSnapshots = draft.snapshots?.filter(
      (p) =>
        draft.ids.includes(p.id) || restoredBatch?.secondary.includes(p.id),
    );
    loadedDraft.current = {
      ...draft,
      snapshots: selectedSnapshots?.length ? selectedSnapshots : undefined,
      values: restoredValues,
      batch: restoredBatch,
      override: restoredOverride,
      mode: restoredBatch && impact.secondary.length ? draft.mode : "all",
      include: !!restoredBatch && draft.include && !impact.missing.size,
      imported: sameAccount ? draft.imported : {},
      zenServer: restoredBatch ? zen.session?.server : undefined,
      zenAccount: restoredBatch ? zen.session?.account : undefined,
    };
    setActiveDraftId(draft.id);
    setActiveDraftName(draft.name);
    setDraftDialog(false);
    setDraftToRestore(undefined);
    setPage("快捷组合");
  };
  // 重启后将上一次活动版本作为可选项展示，不自动恢复含工单或路径的私密内容。
  const storedDrafts = stagedDrafts(savedDrafts, checkpoint);
  const inactiveDrafts = storedDrafts.filter((d) => d.id !== activeDraftId);
  // 只在切换或关闭等需要保护的时刻比较，避免输入时反复校验大草稿。
  // 取回时可能过滤缺失模板或旧账号工单。以过滤后的版本判断修改，不回写原保存点。
  const loadedDraft = useRef<WorkspaceDraft | undefined>(undefined);
  const dirtyDraft = () =>
    activeDraftId
      ? !sameDraft(loadedDraft.current ?? checkpoint, captureDraft())
      : hasCurrentDraft();
  const startBlank = () => {
    baseline.current = [];
    setTemporary([]);
    setIds([]);
    detach();
    setNotesOn(true);
    setValues({});
    imported.current.clear();
    setOverride(undefined);
    setLastFlow("通用");
    setStageId(undefined);
    loadedDraft.current = undefined;
    setActiveDraftId(undefined);
    setActiveDraftName("新任务");
    setDraftDialog(false);
    setDraftName("");
    setInvalidField(undefined);
    setRecovered(false);
    setConfirm(undefined);
    zen.clearSelection();
  };
  const saveCurrent = async (start: boolean, name = draftName.trim()) => {
    if (!name) {
      document.getElementById("draft-name")?.focus();
      return toast.error("请为暂存草稿填写名称");
    }
    if (!hasCurrentDraft() && !activeDraftId) return;
    const current = captureDraft(name);
    const list = stagedDrafts(
      savedDrafts,
      checkpoint,
      start ? current : undefined,
      start ? undefined : current,
    );
    if (!(await saveDraftList(list, start ? undefined : current))) return;
    if (start) startBlank();
    else {
      loadedDraft.current = undefined;
      setActiveDraftId(current.id);
      setActiveDraftName(current.name);
      setDraftDialog(false);
    }
    toast.success(
      (start ? "已暂存并开始空白草稿" : "已保存当前草稿") +
        (data.persistDrafts ? "" : " · 仅限本次会话"),
    );
  };
  const switchDraft = async (
    draft: WorkspaceDraft,
    outgoingName = activeDraftName,
  ) => {
    if (!inactiveDrafts.some((d) => d.id === draft.id)) return;
    const outgoing =
      dirtyDraft() || (!!activeDraftId && outgoingName !== activeDraftName)
        ? captureDraft(outgoingName)
        : undefined;
    const list = stagedDrafts(savedDrafts, checkpoint, outgoing, draft);
    if (!(await saveDraftList(list, draft))) return;
    restoreDraft(draft);
    toast.success("已切换到「" + draft.name + "」草稿");
  };
  // 保存成功或明确放弃后只放行下一次关闭。IPC 失败时恢复保护，避免误伤后续输入。
  const closeAfterDecision = () => {
    allowClose.current = true;
    setClosePrompt(false);
    void getCurrentWindow()
      .close()
      .catch(() => {
        allowClose.current = false;
        toast.error("窗口关闭失败，请重试");
      });
  };
  const impact =
    draftToRestore && draftImpact(draftToRestore, directory.localById);
  const partialDraft = impact?.missing.size ? impact : undefined;
  const recovery =
    recovered && checkpoint && draftImpact(checkpoint, directory.localById);
  const persistDraftsOnClose = () => {
    const current = dirtyDraft() ? captureDraft() : checkpoint;
    const list = stagedDrafts(savedDrafts, checkpoint, undefined, current);
    if (list.length > 8)
      return toast.error("暂存区已满，请先整理草稿。已保存的版本不会被覆盖。");
    void commit(
      {
        ...data,
        persistDrafts: true,
        workspaceDrafts: list,
        savedWorkspace: current,
      },
      () => {
        closeAfterDecision();
      },
    );
  };
  // 监听器只注册一次。每次按键重新订阅会在旧订阅释放、新订阅生效之间漏掉关闭请求。
  // Tauri 在请求未被阻止时调用 destroy，主窗口需同时具备 close 和 destroy 权限。
  const protectClose = useRef<() => boolean>(() => false);
  const closing = useRef(false);
  const savingSettings = useRef(false);
  useLayoutEffect(() => {
    closing.current = closePrompt || pendingClose.length > 0;
    savingSettings.current = online.busy || zen.connecting;
    protectClose.current = () =>
      dirtyDraft() || (!data.persistDrafts && storedDrafts.length > 0);
  });
  useDesktopClose(allowClose, () => {
    if (closing.current) return true;
    if (lock.current || transferLock.current || savingSettings.current) {
      toast.info("正在处理，请稍后关闭窗口");
      return true;
    }
    const editors = pendingEditors();
    if (editors.length) {
      closing.current = true;
      setPendingClose(editors);
      return true;
    }
    if (protectClose.current()) {
      closing.current = true;
      setClosePrompt(true);
      return true;
    }
    return false;
  });
  // 认证后异步读首屏，未授权或未启用时不发请求；启用记忆时由连接钩子自动恢复。
  useEffect(() => {
    if (zen.session) void zen.load("enter");
  }, [zen.session?.generation]);
  useEffect(() => {
    const fresh = zen.data;
    if (fresh)
      setBatch(
        (old) =>
          old && {
            ...old,
            items: reconcile(old.items, fresh),
            references: old.references
              ? reconcile(old.references, fresh)
              : undefined,
          },
      );
  }, [zen.data]);
  const openZen = (panel = false) => {
    setSettings(undefined);
    setPicking(panel);
    if (!panel) setPage("我的禅道");
    if (!picking) void zen.load("enter");
  };
  const pageIcon = nav.find(([name]) => name === page)![1];
  const [detail, setDetail] = useState<
    Library["history"][number] & {
      onCopied?: () => void;
      localPaths?: string[];
      catalog?: typeof online.catalog;
      origin?: string;
      remote?: boolean;
      source?: typeof zen.data;
    }
  >();
  // 地址或凭据变更会产生新来源 ID，撤权移除目录。未变化的目录重读可继续重试原文。
  const sourceValid = (origin = online.source?.id, catalog = online.catalog) =>
    !!catalog &&
    currentSource.current.source?.id === origin &&
    currentSource.current.catalog?.revision === catalog.revision;
  const invalidDetail =
    !!detail?.catalog && !sourceValid(detail.origin, detail.catalog);
  const invalidConfirm = !!confirm?.restricted && !confirm.restricted();
  useLayoutEffect(() => {
    if (invalidConfirm) setConfirm(undefined);
  }, [invalidConfirm]);
  useLayoutEffect(() => {
    if (invalidDetail) setDetail(undefined);
  }, [invalidDetail]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const draftBlock = busy
    ? "正在保存，请稍候"
    : !hasCurrentDraft() && !activeDraftId
      ? "请先选择提示词或填写内容"
      : "";
  const [transferBusy, setTransferBusy] = useState(false);
  const transferLock = useRef(false);
  const transferTools = useImportExport(
    workspace,
    busy || transferBusy,
    settings ?? (page === "提示词库" && onlineActive ? "在线提示词库" : page),
  );
  const runTransfer = (action: () => Promise<void>) => {
    if (transferLock.current || lock.current || busy) return;
    transferLock.current = true;
    setTransferBusy(true);
    void action()
      .catch((error) =>
        toast.error(typeof error === "string" ? error : "操作失败，请重试"),
      )
      .finally(() => {
        transferLock.current = false;
        setTransferBusy(false);
      });
  };
  const lock = useRef(false);
  // 仅在确认双库恢复或重置后收集会话。草稿保存关闭时，最近保存点仍可能独立于八个暂存位留在内存。
  const safetySession = (): ResetSession => ({
    currentDraft:
      hasCurrentDraft() || !mainIds.length ? captureDraft() : undefined,
    savedWorkspace: data.persistDrafts ? undefined : checkpoint,
    drafts: savedDrafts,
    zenView: { kind: zen.kind, sort: zen.sort },
  });
  const backups = useBackupManager({
    data: raw,
    revision,
    lock,
    transferLock,
    setBusy,
    blocked:
      online.busy || zen.connecting || closePrompt || pendingClose.length > 0,
    signedIn: !!zen.session,
    online: online.settings,
    previewPersonal: transferTools.previewPersonal,
    session: safetySession,
  });
  useDesktopKeys(
    () => {
      if (!settings && !busy && !transferBusy) setSettings("通用");
    },
    undefined,
    !settings,
  );
  const shortcutStatus = useSearchShortcut(
    true,
    () => !lock.current && !transferLock.current && !transferTools.drag,
    (focus) => {
      setSearchFocus(focus);
      setSearchOpen(true);
    },
  );
  const [systemDark, setSystemDark] = useState(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const dark = data.theme === "dark" || (data.theme === "system" && systemDark);
  const zenStale = !!zen.error || zen.expired || zen.busy || !zen.data;
  // 确认弹窗、文件检查和剪贴板写入之间，刷新或账号切换都可能使旧操作失效。
  const liveZen = useRef(zen);
  liveZen.current = zen;
  const stillCurrent = () =>
    !!zen.session &&
    !!zen.data &&
    liveZen.current.session === zen.session &&
    liveZen.current.data === zen.data &&
    !liveZen.current.busy &&
    !liveZen.current.error &&
    !liveZen.current.expired;
  const chosen = promptsById(workspace.prompts, ids);
  const actualValues = notesOn ? values : { ...values, [notesKey]: "" };
  // 分组仅约束模板生成的部分。追加引用沿用用户当前的工作台，不触发项目推荐或替换模板。
  const allTickets = [...(batch?.items ?? []), ...(batch?.references ?? [])];
  // 单独关联沿用“本次引用”开关；已有模板工单时不能为了追加而重新打开被关闭的模板。
  const showReferences = batch?.items.length
    ? !batch.referencesPaused
    : include;
  const references = (showReferences ? (batch?.references ?? []) : []).filter(
    (t) => mode === "all" || mode === t.kind,
  );
  const linkedAtEnd = references.some((t) =>
    chosen.every((p) => !issueKind(p) || issueKind(p) === t.kind),
  );
  const referenceKeys = new Set(references.map((t) => identity(t.link)));
  // 只在本次生成中过滤同一张工单的手填地址。移除引用后，原始输入仍能恢复。
  const manualLinks = actualValues[linkKey];
  const input =
    references.length && manualLinks
      ? {
          ...actualValues,
          [linkKey]: normalizeLinks(manualLinks)
            .split("\n")
            .filter((url) => !referenceKeys.has(identity(url)))
            .join("\n"),
        }
      : actualValues;
  const local = compose(chosen, input, undefined, undefined, linkedAtEnd);
  const requiresLinks = local.fields.includes(linkKey);
  const usingBatch = !!batch?.items.length && (include || requiresLinks);
  const usedTickets = [
    ...(usingBatch
      ? batch!.items.filter((t) => mode === "all" || mode === t.kind)
      : []),
    ...references,
  ];
  const remotePreview = !!usedTickets.length || !!override?.fromBatch;
  const result = usingBatch
    ? renderBatch(
        promptsById(workspace.prompts, mainIds),
        input,
        batch!,
        workspace.prompts,
        mode,
      )
    : local;
  // 手改后 segments 不再包含模板 ID，沿用开始编辑时的来源标记，避免再次检测目录正文中的文件路径。
  const passivePreview =
    !!override?.passive || isPassivePreview(result.segments, workspace.prompts);
  const baseVisible = override?.text ?? result.text;
  const referencePreview = appendTicketReferences(
    baseVisible,
    override ? [] : result.segments,
    references,
  );
  const visible = referencePreview.text;
  const stale = override && override.base !== result.text;
  const active = data.combos.find(
    (c) => c.ids.length === ids.length && c.ids.every((id, i) => id === ids[i]),
  );
  // 混合预览左栏默认编辑任务组，切到“仅 Bug”后仅分享该组，不合并两套约束。
  const shareScope =
    batch && mixed ? (mode === "bug" ? "禅道 Bug 组" : "禅道任务组") : "工作台";
  const shareCurrent = (file: boolean) => {
    if (!chosen.length || chosen.length !== ids.length)
      return toast.info("请先选择有效的提示词");
    if (busy || transferBusy || lock.current) return;
    if (chosen.length === 1) {
      void transferTools.share(
        { prompts: [chosen[0].id], combos: [], shortcuts: [] },
        file,
      );
      return;
    }
    transferTools.shareWorkspace(ids, active?.name ?? "工作台组合", file);
  };
  const history = useMemo(() => {
    const words = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return words.length
      ? data.history.filter((h) => {
          const text = (h.name + " " + h.text).toLowerCase();
          return words.every((w) => text.includes(w));
        })
      : data.history;
  }, [data.history, search]);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    window.addEventListener("focus", update);
    return () => {
      media.removeEventListener("change", update);
      window.removeEventListener("focus", update);
    };
  }, []);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add("app-theme-changing");
    root.classList.toggle("dark", dark);
    const frame = requestAnimationFrame(() =>
      root.classList.remove("app-theme-changing"),
    );
    return () => {
      cancelAnimationFrame(frame);
      root.classList.remove("app-theme-changing");
    };
  }, [dark]);

  // 导航可以发生在文件核对或剪贴板等待期间。回到同一页也不能重放上一轮的确认和焦点恢复。
  const copyEpoch = useRef(0);
  useLayoutEffect(
    () => () => {
      copyEpoch.current++;
    },
    [page, settings, onlineActive],
  );

  // 先确认系统剪贴板写入成功，再记录历史。二者不能原子提交，存储失败要区分提示。
  const commit = async (
    next: Library,
    done?: () => void,
    entry?: Library["history"][number],
    acceptedReferences = false,
    remote = false,
    localPaths?: string[],
    restricted = false,
  ): Promise<boolean> => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    let copied = false;
    let callbackStarted = false;
    const epoch = viewEpoch.current;
    const origin = copyEpoch.current;
    const present = () =>
      epoch === viewEpoch.current && origin === copyEpoch.current;
    const valid = () =>
      present() &&
      (!remote || stillCurrent()) &&
      (!restricted || sourceValid());
    try {
      if (entry) {
        // 在真正复制时重新核实引用，覆盖编辑期间文件删除或移动的情况。
        if (!acceptedReferences) {
          // 纯文本副本、历史与手改正文不能重新解析路径。生成中的本地输入另行传入，不写入历史。
          const paths =
            localPaths ?? (entry.passive ? [] : pathsIn(entry.text));
          if (paths.length) {
            let reason = "";
            try {
              const states = await inspect(paths);
              const failed = [...states].filter(([, v]) =>
                ["missing", "denied", "unsupported", "unknown"].includes(v),
              );
              if (failed.length)
                reason =
                  failed
                    .slice(0, 3)
                    .map(([p, state]) => descriptions[state] + " · " + p)
                    .join("\n") +
                  (failed.length > 3
                    ? "\n另有 " + (failed.length - 3) + " 项"
                    : "");
            } catch (err) {
              reason = typeof err === "string" ? err : "无法检查本地引用";
            }
            if (!present()) return false;
            if (reason) {
              if (remote && !stillCurrent()) {
                toast.error("工单状态已更新，请重新核实后复制");
                return false;
              }
              setConfirm({
                remote,
                restricted: restricted ? () => sourceValid() : undefined,
                title: "部分文件引用需要检查",
                detail: reason + "\n可取消并重新关联，或按当前路径原样复制。",
                action: "仍然复制",
                run: () => {
                  setConfirm(undefined);
                  void commit(
                    next,
                    done,
                    entry,
                    true,
                    remote,
                    localPaths,
                    restricted,
                  );
                },
              });
              return false;
            }
          }
        }
        if (remote && !stillCurrent()) {
          toast.error("工单状态已更新，请重新核实后复制");
          return false;
        }
        if (restricted && !sourceValid()) {
          toast.info("来源已变化，请重新选择");
          return false;
        }
        await writeClipboardText(entry.text, valid);
        copied = true;
        if (!valid()) {
          if (present()) toast.info("已复制，来源或工单状态已变化，未记录历史");
          return false;
        }
        // 重试成功就关闭手动复制窗口，原历史详情仍可继续查看。
        setDetail((old) => (old?.id === "" ? undefined : old));
      }
      if (next !== data) {
        const saved = await saveLibrary(revision, next);
        client.setQueryData(queryKey, saved);
      }
      if (entry && !valid()) return false;
      callbackStarted = true;
      done?.();
      if (copied) toast.success("已复制「" + entry!.name + "」到剪贴板");
      return true;
    } catch (err) {
      if (entry && !present()) return false;
      if (entry && !copied) {
        toast.error("复制失败，请检查剪贴板权限或手动选择预览文字");
        // 保存原快照供重试，防止因重建正文丢失可继续编辑的字段或写入不同的内容。
        if ((!remote || stillCurrent()) && (!restricted || sourceValid()))
          setDetail({
            ...entry,
            id: "",
            localPaths,
            catalog: restricted ? online.catalog : undefined,
            origin: restricted ? online.source?.id : undefined,
            onCopied: done,
            remote,
            source: remote ? zen.data : undefined,
          });
      } else {
        if (copied && !callbackStarted && valid()) done?.();
        toast.error(
          (copied
            ? callbackStarted
              ? "已复制，后续操作未完成。"
              : "已复制，历史保存失败。"
            : "保存失败。") +
            (typeof err === "string" ? err : "请检查存储空间或重新加载。"),
        );
      }
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const copy = (
    name: string,
    text: string,
    draft?: Library["history"][number]["draft"],
    done?: () => void,
    remote = false,
    sourceId?: string,
    promptIds?: string[],
    passive = false,
    localPaths?: string[],
    restricted = false,
  ) => {
    if (!text.trim()) {
      toast.info("请输入内容或选择提示词");
      return;
    }
    const entry = {
      id: crypto.randomUUID(),
      name,
      text,
      time: Date.now(),
      draft,
      ...(sourceId ? { sourceId } : {}),
      ...(promptIds ? { promptIds } : {}),
      ...(passive ||
      (sourceId &&
        (directory.localById.get(sourceId)?.passive ||
          directory.localById.get(sourceId)?.online)) ||
      promptIds?.some((id) =>
        workspace.prompts.some((p) => p.id === id && (p.online || p.passive)),
      )
        ? { passive: true as const }
        : {}),
    };
    const next = data.remember
      ? {
          ...data,
          history: recordCopy(data.history, entry),
        }
      : data;
    void commit(next, done, entry, false, remote, localPaths, restricted);
  };
  // 仅系统快捷唤起的直接复制或独立填写成功后归还焦点。取消、改用组合和本地搜索不跳窗。
  const returnFocus = (generation?: number) => {
    if (generation === undefined) return;
    void invoke<boolean>("restore_search_focus", { generation })
      .catch(() => false)
      .then((restored) => {
        if (!restored) toast.info("已复制，未切回原窗口");
      });
  };
  // 最终文本只从预览取值，编辑之后的原始草稿仍可恢复。
  const copyResult = () => {
    if (
      remotePreview &&
      (zenStale ||
        (override?.fromBatch ? allTickets : usedTickets).some((t) => t.warning))
    ) {
      toast.info(
        zen.busy || (zen.expired && !zen.error)
          ? "正在自动核实工单，请稍候"
          : zen.error || "关联工单有变化，请先核实",
      );
      return;
    }
    if (usingBatch && batch && batch.secondary.some((id) => !available(id))) {
      toast.error("Bug 组合有片段已删除，请重新选择");
      return;
    }
    if (result.errors.length || result.missing.length) {
      toast.error(
        result.errors[0] ??
          "请填写" +
            result.missing
              .map((k) => (k === linkKey ? "任务链接" : k))
              .join("、"),
      );
      const name = result.errors.length ? linkKey : result.missing[0];
      setInvalidField({ ids, name });
      document.getElementById("v-" + name)?.focus();
      return;
    }
    const used = new Set([...result.fields, ...(notesOn ? [notesKey] : [])]);
    const perform = () => {
      setConfirm(undefined);
      copy(
        active?.name ?? (chosen.map((p) => p.name).join(" + ") || "自由输入"),
        visible,
        override || remotePreview
          ? undefined
          : {
              ids,
              ...captureTemplates(ids),
              values: Object.fromEntries(
                Object.entries(values).filter(([k]) => used.has(k)),
              ),
            },
        undefined,
        remotePreview,
        undefined,
        // 临时手改没有可靠来源。普通和批量预览按实际输出统计，空片段、隐藏分组不计入。
        override
          ? undefined
          : [
              ...new Set(
                referencePreview.segments.flatMap((s) =>
                  s.promptId ? [s.promptId] : [],
                ),
              ),
            ],
        !!override || passivePreview,
        !override && result.segments.length
          ? localReferencePaths(result, directory.localById)
          : undefined,
      );
    };
    const risks = [
      stale && "输入已变化，临时编辑的预览未同步。可取消后重新生成。",
      !override && result.conflict && "组合同时包含仅分析和修改要求，请核实。",
      !override &&
        usingBatch &&
        mixed &&
        mode === "all" &&
        "将同时复制任务和 Bug 两组内容，可切换分组单独复制。",
    ].filter(Boolean);
    if (risks.length)
      setConfirm({
        remote: remotePreview,
        title: "确认复制当前预览？",
        detail: risks.join("\n"),
        action: "复制预览",
        run: perform,
      });
    else perform();
  };
  // 单条、批量与工作台共用生成器和成功回调。直接复制只用面板本次明确填写的内容。
  const copyTickets: TicketCopy = (name, text, _items, done, passive) =>
    copy(
      name,
      text,
      undefined,
      () => {
        done?.();
      },
      true,
      undefined,
      undefined,
      passive,
    );
  /** 追加操作没有模板参数，不能通过默认场景改变已选组合、说明开关或手动预览。 */
  const associate = (incoming: Ticket[], done?: () => void) => {
    if (
      !incoming.length ||
      lock.current ||
      !stillCurrent() ||
      incoming.some((t) => t.warning)
    )
      return;
    const templateKeys = new Set(batch?.items.map((t) => identity(t.link)));
    const additions = incoming.filter(
      (t) => !templateKeys.has(identity(t.link)),
    );
    const previous = batch?.references ?? [];
    const { items: next, conflicts } = appendTickets(previous, additions, true);
    const count = next.length - previous.length;
    const changed = next.some(
      (t, i) =>
        t.note !== previous[i]?.note || t.warning !== previous[i]?.warning,
    );
    if (!additions.length || (!count && !changed && showReferences)) {
      toast.info("所选工单已关联，无需重复添加");
      return;
    }
    const attach = () => {
      setConfirm(undefined);
      if (!stillCurrent() || activeSelection.current.batch !== batch) {
        toast.info("工单已更新，请重新核实");
        return;
      }
      if (!batch?.items.length) setInclude(true);
      setBatch({
        items: batch?.items ?? [],
        secondary: batch?.secondary ?? [],
        references: next,
      });
      // 仅在分组视图明确提示另一个类型的引用所在位置，不切走用户正在阅读的正文。
      const hidden = mode !== "all" && additions.some((t) => t.kind !== mode);
      setPicking(false);
      done?.();
      setPage("快捷组合");
      toast.success(
        hidden
          ? "已关联，切换至合并预览可查看全部工单"
          : count
            ? "已追加 " + count + " 条工单"
            : "已更新关联工单",
      );
    };
    const cross =
      count &&
      allTickets.some((t) => !incoming.some((i) => i.link === t.link)) &&
      recommend([...allTickets, ...additions], data.integration.rules).cross;
    if (conflicts.length || cross)
      setConfirm({
        remote: true,
        title: cross ? "关联不同项目的工单？" : "更新关联工单说明？",
        detail: [
          cross ? "将追加不同项目的工单，请核实处理范围。" : "",
          conflicts.length ? "将替换单项说明 · " + conflicts.join("、") : "",
          "工作台提示词、输入和临时编辑内容保持不变。",
        ]
          .filter(Boolean)
          .join("\n"),
        action: "确认关联",
        run: attach,
      });
    else attach();
  };
  const apply: Apply = (
    incoming,
    requested,
    quick,
    supplement = "",
    inputs = {},
    onApplied,
  ) => {
    if (!incoming.items.length || lock.current || !zen.session || zenStale)
      return;
    const target = promptsById(workspace.prompts, requested);
    const immediate = renderBatch(
      target,
      { [notesKey]: supplement },
      incoming,
      workspace.prompts,
      "all",
    );
    if (
      quick &&
      !incoming.secondary.length &&
      !immediate.errors.length &&
      !immediate.missing.length &&
      !immediate.conflict
    ) {
      copyTickets(
        target.map((p) => p.name).join(" + "),
        immediate.text,
        incoming.items,
        undefined,
        isPassivePreview(immediate.segments, target),
      );
      return;
    }
    // 同一工单从尾部引用升级为模板工单时保留原备注，不重复输出。
    const requestedKeys = new Set(incoming.items.map((t) => identity(t.link)));
    const { items, conflicts } = appendTickets(
      [
        ...(batch?.items ?? []),
        ...(batch?.references ?? []).filter((t) =>
          requestedKeys.has(identity(t.link)),
        ),
      ],
      incoming.items,
    );
    const before = batch?.items[0]?.kind;
    const added = incoming.items[0].kind;
    const hasBoth = new Set(items.map((t) => t.kind)).size === 2;
    // 单独追加另一种类型时保留原组的模板，即使两条记录编号相同也必须分别生成。
    const primary =
      hasBoth && !incoming.secondary.length && added === "bug"
        ? mainIds
        : requested;
    const secondary = !hasBoth
      ? []
      : incoming.secondary.length
        ? incoming.secondary
        : added === "bug"
          ? requested
          : batch?.secondary.length
            ? batch.secondary
            : mainIds;
    const attached = new Set(items.map((ticket) => identity(ticket.link)));
    const next = {
      items,
      secondary,
      references: batch?.references?.filter(
        (ticket) => !attached.has(identity(ticket.link)),
      ),
    };
    const nextValues = { ...values };
    const overwrites: string[] = [];
    for (const [key, value] of Object.entries(inputs)) {
      if (!value.trim()) continue;
      if (nextValues[key] && nextValues[key] !== value) overwrites.push(key);
      nextValues[key] = value;
    }
    if (
      supplement.trim() &&
      values[notesKey] !== supplement &&
      !values[notesKey]?.endsWith("\n\n" + supplement)
    )
      nextValues[notesKey] = [values[notesKey], supplement]
        .filter(Boolean)
        .join("\n\n");
    const rendered = renderBatch(
      promptsById(workspace.prompts, primary),
      nextValues,
      next,
      workspace.prompts,
      "all",
    );
    const changed =
      (mainIds.length &&
        mainIds.join() !== primary.join() &&
        !(mainIds.length === 1 && mainIds[0] === "general") &&
        !(before === "bug" && mainIds.join() === secondary.join())) ||
      (batch?.secondary.length && batch.secondary.join() !== secondary.join());
    const mapping = recommend(items, data.integration.rules);
    const cross =
      !!batch &&
      items.some((t) => !incoming.items.some((n) => t.link === n.link)) &&
      (mapping.cross || mapping.choices.length > 1);
    const show = () => {
      setConfirm(undefined);
      if (!stillCurrent()) {
        toast.error("列表已更新，请重新选择");
        return;
      }
      onApplied?.();
      for (const [key, value] of Object.entries(nextValues)) {
        if (value !== values[key] && !imported.current.has(key))
          imported.current.set(key, values[key] ?? "");
      }
      setPicking(false);
      setBatch(next);
      setMode("all");
      setInclude(true);
      setNotesOn(true);
      setValues(nextValues);
      setIds(primary);
      rememberStage(primary[0]);
      setPage("快捷组合");
      if (rendered.errors.length || rendered.missing.length) {
        toast.info(
          rendered.errors[0] ?? "请填写" + rendered.missing.join("、"),
        );
        requestAnimationFrame(() =>
          document
            .getElementById("v-" + (rendered.missing[0] ?? linkKey))
            ?.focus(),
        );
      } else toast.success("工作台已关联 " + items.length + " 条工单");
    };
    const remarks = [
      changed ? "将改用所选提示词组合。" : "",
      cross ? "与原关联工单存在跨项目或多项匹配，请核实合并范围。" : "",
      conflicts.length ? "将替换单项说明 · " + conflicts.join("、") : "",
      overwrites.length ? "将替换已填写的变量 · " + overwrites.join("、") : "",
    ].filter(Boolean);
    if (remarks.length)
      setConfirm({
        remote: true,
        title: "更新工作台关联？",
        detail: [...remarks, "保留其他工单、手动链接、原说明和临时预览。"].join(
          "\n",
        ),
        action: "确认加入",
        run: show,
      });
    else show();
  };
  const changeBatch = (items: Ticket[], confirmed = false) => {
    if (
      batch &&
      !confirmed &&
      (!items.length ||
        allTickets.some(
          (t) => t.note?.trim() && !items.some((n) => t.link === n.link),
        ))
    ) {
      const keep = new Set(items.map((t) => t.link));
      setConfirm({
        remote: true,
        title: "移除工作台关联？",
        detail:
          "被移除工单的单项说明也将清除。手动链接、其他输入和面板勾选保持不变。",
        action: "确认移除",
        run: () => {
          setConfirm(undefined);
          if (!items.length || stillCurrent())
            changeBatch(
              allTickets.filter((t) => keep.has(t.link)),
              true,
            );
          else toast.info("列表已变化，请重新移除");
        },
      });
      return;
    }
    if (!items.length) {
      detach();
      return;
    }
    const templateKeys = new Set(
      batch?.items.map((ticket) => identity(ticket.link)),
    );
    const referenceKeys = new Set(
      batch?.references?.map((ticket) => identity(ticket.link)) ?? [],
    );
    const nextItems = items.filter((ticket) =>
      templateKeys.has(identity(ticket.link)),
    );
    const nextReferences = items.filter(
      (ticket) =>
        referenceKeys.has(identity(ticket.link)) &&
        !templateKeys.has(identity(ticket.link)),
    );
    const both = new Set(nextItems.map((t) => t.kind)).size === 2;
    if (!both && mixed) {
      if (nextItems[0]?.kind === "bug") setIds(batch!.secondary);
      setMode("all");
    }
    if (!nextItems.length && nextReferences.length)
      setInclude(!!showReferences);
    if (!nextItems.length && !nextReferences.length) detach();
    else
      setBatch((old) =>
        old
          ? {
              ...old,
              items: nextItems,
              references: nextReferences,
              secondary: both ? old.secondary : [],
            }
          : old,
      );
  };
  const manualMatches = matchManual(
    local.fields.includes(linkKey) || usingBatch ? (values[linkKey] ?? "") : "",
    zen.data,
    allTickets,
  );
  const materialCandidates = batch?.items.length ? batch.items : manualMatches;
  const projectRule = materialCandidates.length
    ? recommend(materialCandidates, data.integration.rules).rule
    : undefined;
  const sourceEntries = (projectRule?.materials ?? []).filter(
    (material) =>
      material.name.trim() &&
      material.variable.trim() &&
      material.value.trim() &&
      result.fields.includes(material.variable) &&
      !values[material.variable]?.trim(),
  );
  const sources = Object.fromEntries(
    sourceEntries.map((material) => [material.variable, material.value]),
  );
  const sourceNames = Object.fromEntries(
    sourceEntries.map((material) => [material.variable, material.name]),
  );
  const attachManual = () => {
    if (!manualMatches.length || zenStale) return;
    const first = manualMatches[0].kind;
    const both = new Set(manualMatches.map((t) => t.kind)).size === 2;
    const group = (kind: Kind) =>
      resolveScenario(data, kind, manualMatches, "", chosen).option?.ids ?? [];
    const primary = group(both ? "task" : first);
    const secondary = both ? group("bug") : [];
    if (!primary.length || (both && !secondary.length)) {
      openZen(true);
      return;
    }
    apply({ items: manualMatches, secondary }, primary, false);
  };
  const connect = () => {
    setPicking(false);
    setSettings("任务来源");
  };
  const picker = (
    <Picker
      zen={zen}
      data={workspace}
      chosen={chosen}
      reviewFirst={!!override || Object.values(values).some((v) => v.trim())}
      busy={busy}
      settings={connect}
      quick={picking}
      expand={() => openZen(false)}
      copy={copyTickets}
      apply={apply}
      associate={associate}
    />
  );
  const openSaveCombo = () => {
    if (!ids.length) {
      toast.info("先选择提示词，再保存组合");
      return;
    }
    if (busy || lock.current || combo || transferBusy) return;
    setCombo({ id: "", name: "", ids: [...ids] });
  };
  // 保存属于工作台上下文。对话框、编辑预览和输入法拥有独立键盘上下文，长按也不触发网页保存。
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey)
      )
        return;
      const target = e.target;
      const overlay = document.querySelector(
        '[role="dialog"],[role="menu"],[role="listbox"],[data-dragging=true]',
      );
      if (e.key.toLowerCase() === "s" && !settings && page === "快捷组合") {
        e.preventDefault();
        if (
          overlay ||
          picking ||
          e.repeat ||
          e.isComposing ||
          e.keyCode === 229 ||
          (target instanceof Element &&
            target.closest("textarea.preview-text,[contenteditable=true]"))
        )
          return;
        openSaveCombo();
        return;
      }
      if (settings || overlay || e.repeat || e.isComposing || e.keyCode === 229)
        return;
      if (
        target instanceof Element &&
        target.closest("input,textarea,[contenteditable=true]") &&
        !(target.closest(".workspace") && e.key === "Enter")
      )
        return;
      if (e.key === "Enter" && page === "快捷组合") {
        e.preventDefault();
        copyResult();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const selectIds = (next: string[], selected?: Stage) => {
    if (selected || next[0] !== ids[0]) rememberStage(next[0], selected);
    if (next[0] !== ids[0]) {
      const commitStage = role(next[0]) === "commit";
      setInclude(
        !!batch?.references?.length && !batch.items.length && !commitStage,
      );
      if (batch?.items.length && batch.references?.length)
        setBatch((old) => old && { ...old, referencesPaused: commitStage });
      setNotesOn(role(next[0]) !== "commit");
    }
    const unique = [...new Set(next)];
    if (mode === "bug" && mixed) {
      if (!unique.length) {
        toast.info("请先为 Bug 选择其他主提示词");
        return;
      }
      setBatch((old) => old && { ...old, secondary: unique });
    } else setIds(unique);
    setPage("快捷组合");
  };
  /** 侧栏、统一搜索和工作台使用同一套临时模板去重规则，确认换版前不改变当前选择。 */
  const useIds = (next: string[], success?: string, selected?: Stage) => {
    const unique = [...new Set(next)];
    const ordered = promptsById(workspace.prompts, unique);
    if (ordered.length !== unique.length)
      return toast.error("部分提示词已失效，请重新选择");
    const selection = reconcileSelection(ordered, ids, directory.localById);
    const apply = () => {
      setConfirm(undefined);
      selectIds(selection.ids, selected);
      if (selection.versions) toast.success("已在原位置切换到本地版本");
      else if (selection.skipped) toast.info("已跳过重复的在线片段");
      else if (success) toast.success(success);
    };
    if (!selection.versions) return apply();
    setConfirm({
      title: "改用本地版本？",
      detail:
        "已选在线模板与本地版本存在差异。确认后使用本地版，保留工作台填写和临时编辑，取消可继续使用原有快照。",
      action: "使用本地版本",
      run: apply,
    });
  };
  const appendPromptGroup = (incoming: string[], constraintsOnly = false) => {
    const current = ids;
    if (!incoming.length) return toast.info("组合没有可追加的片段");
    const currentPrimary = workspace.prompts.find(
      (prompt) => prompt.id === current[0],
    );
    const incomingPrimary = data.prompts.find(
      (prompt) => prompt.id === incoming[0],
    );
    const differentPrimary =
      !!currentPrimary &&
      !!incomingPrimary &&
      !!roleOf(incomingPrimary) &&
      currentPrimary.id !== incomingPrimary.id;
    const currentKind = currentPrimary && issueKind(currentPrimary);
    const incompatible = incoming.filter((id, index) => {
      if (differentPrimary && index === 0) return true;
      const candidate = data.prompts.find((prompt) => prompt.id === id);
      const kind = candidate && issueKind(candidate);
      return !!kind && !!currentKind && kind !== currentKind;
    });
    if (!constraintsOnly && (differentPrimary || incompatible.length)) {
      setAppendConflict(incoming);
      return;
    }
    const add = () => {
      const candidates =
        constraintsOnly && differentPrimary ? incoming.slice(1) : incoming;
      const allowed = candidates.filter((id) => !incompatible.includes(id));
      const next = appendPromptIds(current, allowed);
      if (next.length === current.length)
        return toast.info("没有新增片段，当前工作台保持不变");
      useIds(
        next,
        "已追加 " +
          (next.length - current.length) +
          " 个片段，原有内容和顺序已保留",
      );
    };
    if (override)
      setConfirm({
        title: "保留临时预览并追加？",
        detail:
          "工作台预览已经手动编辑。追加后预览会标记为未同步，手改文本仍保留；需要时可主动重新生成。",
        action: "保留并追加",
        run: () => {
          setConfirm(undefined);
          add();
        },
      });
    else add();
  };
  /** 清除当前主提示词以外的选择，保留工作台输入、关联工单与用户手改预览。 */
  const clearExtras = () => {
    if (ids.length <= 1) return;
    const apply = () => {
      useIds([ids[0]]);
      toast.success("已清空附加片段，工作台输入和工单关联保持不变");
    };
    if (override)
      setConfirm({
        title: "清空附加片段？",
        detail: "临时编辑预览会保留并标记为未同步，可之后主动重新生成。",
        action: "清空片段",
        run: () => {
          setConfirm(undefined);
          apply();
        },
      });
    else apply();
  };
  /** 所有整组替换共用同一决策。只有确认后才清理不适用的链接、隐藏变量和旧项目资料。 */
  const useComboFromSearch = (incoming: string[]) => {
    const next = [...new Set(incoming)];
    if (!next.length || !next.every(available))
      return toast.error("组合中的提示词已失效，请重新选择");
    if (sameOrder(ids, next)) {
      setPage("快捷组合");
      return;
    }
    const templates = promptsById(workspace.prompts, next);
    const target = compose(templates, {});
    const visibleFields = new Set([...target.fields, notesKey]);
    const usable = Object.entries(values).filter(
      ([key, value]) =>
        visibleFields.has(key) &&
        (key !== linkKey ||
          (!batch && !compose(templates, { [linkKey]: value }).errors.length)),
    );
    const retained = Object.fromEntries(usable);
    // 解除工单后恢复关联前的本地值，移除来自旧项目的填写，避免跨任务混用。
    for (const [key, original] of imported.current) {
      if (key !== linkKey && visibleFields.has(key) && original)
        retained[key] = original;
      else delete retained[key];
    }
    const omitted = Object.keys(values).filter(
      (key) => values[key].trim() && retained[key] !== values[key],
    );
    const withNotes = role(next[0]) !== "commit";
    const reasons = [
      // 移除最后一个提示词也是选择修改，不能因列表为空而跳过保护。
      !sameOrder(ids, baseline.current)
        ? "将替换尚未保存的提示词或片段顺序。"
        : "",
      omitted.length
        ? "将移除不适用的填写项：" + omitted.join("、") + "。"
        : "",
      batch ? "将解除当前工单关联及单项备注，禅道面板勾选保留。" : "",
      override ? "将结束临时编辑，按新组合重新生成预览。" : "",
      retained[linkKey]?.trim()
        ? "将继续使用手动填写的任务链接，请核实对应任务。"
        : "",
      retained[notesKey]?.trim() && (!withNotes || !notesOn)
        ? "原说明将保留" +
          (withNotes ? "并重新参与生成。" : "，收尾时默认不引用。")
        : "",
    ].filter(Boolean);
    const perform = () => {
      setConfirm(undefined);
      setIds(next);
      baseline.current = next;
      detach();
      imported.current.clear();
      setValues(retained);
      setOverride(undefined);
      rememberStage(next[0]);
      setNotesOn(withNotes);
      setPage("快捷组合");
      toast.success("已使用所选组合");
    };
    if (reasons.length)
      setConfirm({
        remote: !!batch,
        title: "替换工作台提示词？",
        detail: [
          ...reasons,
          "保留适用的说明和同名变量。取消可保持当前工作台。",
        ].join("\n"),
        action: "使用此组合",
        run: perform,
      });
    else perform();
  };
  // 类型冲突由生成器提示，手动切换优先于自动推荐。
  const setField = (key: string, value: string, fromSource = false) => {
    // 项目资料沿用工单导入的还原规则。用户手改后归为独立填写，不在切换账号时撤回。
    if (fromSource) {
      if (!imported.current.has(key))
        imported.current.set(key, values[key] ?? "");
    } else imported.current.delete(key);
    setValues((old) => ({ ...old, [key]: value }));
  };
  // 历史文本可原样重拷；继续编辑必须保留所有原引用，不能静默漏掉已删约束。
  const resume = (draft: NonNullable<Library["history"][number]["draft"]>) => {
    if (!draft.ids.every((id) => restorable(draft, id))) {
      toast.error("部分提示词已删除，请直接复制历史原文");
      return;
    }
    const restore = () => {
      startBlank();
      setNotesOn(true);
      setOverride(undefined);
      imported.current.clear();
      setValues(draft.values);
      // 与草稿恢复一致，纯文本历史的空列表本身不表示未保存的选择修改。
      baseline.current =
        !draft.ids.length ||
        data.combos.some((c) => sameOrder(c.ids, draft.ids))
          ? draft.ids
          : ["general"];
      setTemporary(draft.snapshots ?? []);
      setIds(draft.ids);
      rememberStage(draft.ids[0]);
      setPage("快捷组合");
      setConfirm(undefined);
    };
    if (
      batch ||
      zen.selected.length ||
      override ||
      Object.values(values).some(Boolean) ||
      (ids.length > 0 &&
        ids.join() !== draft.ids.join() &&
        !(ids.length === 1 && ids[0] === "general"))
    ) {
      setConfirm({
        title: "载入历史任务？",
        detail: draft.snapshots?.length
          ? "将恢复历史中的在线模板快照和填写内容，本地模板沿用当前版本。"
          : "将替换当前填写内容，并使用提示词库中的最新版本。",
        action: "载入",
        run: restore,
      });
    } else restore();
  };
  const create = (shortcut = false) => {
    setCreatingShortcut(shortcut);
    setEditor({
      id: "",
      name: "",
      body: "",
      category: shortcut
        ? initialCategory("复核")
        : (localCategories(data.prompts, config).find(
            (c) => c === libraryFilter,
          ) ?? initialCategory("需求")),
      star: !shortcut && libraryFilter === "收藏",
    });
  };
  const closeEditor = () => {
    setCreatingShortcut(false);
    setEditor(undefined);
  };
  const promptReferences = (prompt: Prompt) => {
    const positions = [
      ...storedDrafts
        .filter(
          (d) =>
            d.ids.includes(prompt.id) || d.batch?.secondary.includes(prompt.id),
        )
        .map((d) => "草稿 · " + d.name),
      ...(mainIds.includes(prompt.id) || batch?.secondary.includes(prompt.id)
        ? ["当前工作台"]
        : []),
      ...data.combos
        .filter((item) => item.ids.includes(prompt.id))
        .map((item) => "组合 · " + item.name),
      ...(data.shortcutIds.includes(prompt.id)
        ? ["快捷追问 · " + prompt.name]
        : []),
      ...data.integration.rules.flatMap((rule) =>
        [rule.task, rule.bug].some((id) =>
          data.combos.some(
            (combo) => combo.id === id && combo.ids.includes(prompt.id),
          ),
        )
          ? ["项目默认组合 · " + rule.name]
          : [],
      ),
    ];
    return positions;
  };
  const savePrompt = (
    p: Prompt,
    pinned: boolean,
    strategy: "update" | "duplicate" = "update",
  ) => {
    // 从工作台编辑临时版本时始终创建独立副本，写入成功后再让当前组引用它。
    const transient =
      temporary.some((t) => t.id === p.id) && !directory.localById.has(p.id);
    if (transient && data.prompts.some((local) => local.name === p.name.trim()))
      return toast.error("本地已有同名提示词，请为副本修改名称");
    const duplicate = transient || strategy === "duplicate";
    const updated = {
      ...p,
      ...(duplicate
        ? {
            source: undefined,
            online: undefined,
            passive: p.online ? true : p.passive,
            role: roleOf(p),
          }
        : {}),
      id: duplicate || !p.id ? crypto.randomUUID() : p.id,
    };
    const old = !duplicate
      ? data.prompts.find((item) => item.id === p.id)
      : undefined;
    const prompts = old
      ? data.prompts.map((item) => (item.id === old.id ? updated : item))
      : [updated, ...data.prompts];
    const changed =
      old && (old.body !== updated.body || old.role !== updated.role);
    const previousPrompts = changed
      ? [
          ...data.previousPrompts.filter((item) => item.prompt.id !== old.id),
          { prompt: old, savedAt: Date.now() },
        ].slice(-1000)
      : data.previousPrompts;
    const shortcutIds = setShortcut(data.shortcutIds, updated.id, pinned);
    void commit({ ...data, prompts, shortcutIds, previousPrompts }, () => {
      if (transient) {
        const remap = (keys: string[]) =>
          keys.map((id) => (id === p.id ? updated.id : id));
        setIds(remap);
        setBatch((old) => old && { ...old, secondary: remap(old.secondary) });
        setTemporary((items) => items.filter((item) => item.id !== p.id));
      }
      if (
        page === "提示词库" &&
        localCategories(data.prompts, config).includes(libraryFilter) &&
        updated.category !== libraryFilter
      )
        setLibraryFilter(updated.category);
      closeEditor();
      const message = duplicate
        ? "已另存为独立提示词"
        : creatingShortcut && pinned
          ? "已保存快捷追问"
          : "已保存提示词";
      const epoch = viewEpoch.current;
      if (old) toast.success(message);
      else
        toast.success(message, {
          duration: 8000,
          action: {
            label: "查看",
            onClick: () => viewSaved(updated.id, false, epoch),
          },
        });
    });
  };
  const restoreLatest = async (
    kind: "prompt" | "combo",
    before: Library,
    id: string,
    onRestored?: () => void,
  ): Promise<boolean> => {
    const current = client.getQueryData<{ data: Library; revision: number }>(
      queryKey,
    );
    if (!current || lock.current) {
      toast.info("正在保存其他内容，请稍后重试");
      return false;
    }
    try {
      const next =
        kind === "prompt"
          ? restoreRemovedPrompt(current.data, before, id)
          : restoreRemovedCombo(current.data, before, id);
      lock.current = true;
      setBusy(true);
      const saved = await saveLibrary(current.revision, next);
      client.setQueryData(queryKey, saved);
      onRestored?.();
      toast.success(
        kind === "prompt"
          ? "已撤销删除并恢复提示词引用"
          : "已撤销删除并恢复组合",
      );
      return true;
    } catch (error) {
      toast.error(
        typeof error === "string" ? error : "无法安全撤销，现有数据保持不变",
      );
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  // 通知在退出动画期间仍可能收到点击。重置成功后旧删除操作不能把原有内容写回新库。
  const undoEpoch = useRef(0);
  // 通知由公共宿主管理。旧工作台卸载后，即使通知仍在退场也不能调用旧的保存闭包。
  useLayoutEffect(
    () => () => {
      undoEpoch.current++;
      viewEpoch.current++;
    },
    [],
  );
  /** 只在撤销确实完成后关闭对应通知，避免失败时失去重试入口。 */
  const toastWithUndo = (message: string, undo: () => Promise<boolean>) => {
    const epoch = undoEpoch.current;
    let toastId: string | number;
    toastId = toast(message, {
      duration: 8000,
      action: {
        label: "撤销",
        onClick: (event) => {
          if (epoch !== undoEpoch.current) return;
          event?.preventDefault?.();
          if (
            lock.current ||
            transferLock.current ||
            document.querySelector('[role="dialog"]')
          )
            return;
          void undo().then((restored) => {
            if (restored) toast.dismiss(toastId);
          });
        },
      },
    });
  };
  // 用户维护组合时同步说明对项目默认值的影响，不能让下一次导入静默沿用错误规则。
  const ruleNotice = (next: Library) =>
    next.integration !== data.integration
      ? "相关项目规则中失效的默认组合将改为「不指定组合」。"
      : "";
  const remove = (p: Prompt) => {
    const snapshot = {
      ...p,
      id: "temp-" + crypto.randomUUID(),
      role: roleOf(p),
    };
    const next = removePrompt(data, p.id, snapshot);
    const preserve = (id: string) => (id === p.id ? snapshot.id : id);
    const combos = data.combos.filter((c) => c.ids.includes(p.id));
    const primary = combos.filter((c) => c.ids[0] === p.id);
    const drafts = storedDrafts.filter(
      (d) => d.ids.includes(p.id) || d.batch?.secondary.includes(p.id),
    );
    const rules = promptReferences(p).filter((position) =>
      position.startsWith("项目默认组合"),
    );
    const selectionBefore = [...mainIds];
    const selectionAfter = mainIds.map(preserve);
    const secondaryBefore = [...(batch?.secondary ?? [])];
    const secondaryAfter = secondaryBefore.map(preserve);
    const ticketLinks = batch?.items
      .map((ticket) => identity(ticket.link))
      .join("\0");
    setConfirm({
      title: "删除「" + p.name + "」？",
      detail: [
        (mainIds.includes(p.id) || secondaryBefore.includes(p.id)) &&
          "当前工作台将保留临时快照，仍可继续编辑。",
        ...config.stages
          .filter((s) => s.promptId === p.id && !s.deleted)
          .map((s) => "解除阶段关联 · " + s.name),
        data.shortcutIds.includes(p.id) && "同时移出快捷追问。",
        drafts.length > 0 &&
          "影响 " +
            drafts.length +
            " 份草稿，按原文保留快照。" +
            drafts.map((d) => d.name).join("、"),
        combos.length > 0 &&
          "作为主提示词 " +
            primary.length +
            " 组，附加片段 " +
            (combos.length - primary.length) +
            " 组。删除空组合 " +
            combos.filter((c) => c.ids.length === 1).length +
            " 个。",
        ...primary
          .filter((c) => c.ids.length > 1)
          .map(
            (c) =>
              "「" +
              c.name +
              "」的主提示词将改为「" +
              directory.localById.get(c.ids[1])?.name +
              "」。",
          ),

        ...rules,
        ruleNotice(next),
        "复制历史原文保持不变。",
      ]
        .filter(Boolean)
        .join("\n"),
      action: "删除",
      run: () => {
        void commit(next, () => {
          setConfirm(undefined);
          if (mainIds.includes(p.id) || secondaryBefore.includes(p.id)) {
            setTemporary((old) => [...old, snapshot]);
            setIds(selectionAfter);
            setBatch((old) => old && { ...old, secondary: secondaryAfter });
          }
          setSavedDrafts((list) =>
            list.map((d) => snapshotDraft(d, p, snapshot)),
          );
          setCheckpoint((d) => d && snapshotDraft(d, p, snapshot));
          toastWithUndo("已删除提示词「" + p.name + "」", () =>
            restoreLatest("prompt", data, p.id, () => {
              setTemporary((old) =>
                old.filter((item) => item.id !== snapshot.id),
              );
              const current = activeSelection.current;
              if (
                selectionBefore.includes(p.id) &&
                current.ids.join("\0") === selectionAfter.join("\0")
              )
                setIds(selectionBefore);
              if (
                secondaryBefore.includes(p.id) &&
                current.batch &&
                current.batch.secondary.join("\0") ===
                  secondaryAfter.join("\0") &&
                current.batch.items
                  .map((ticket) => identity(ticket.link))
                  .join("\0") === ticketLinks
              )
                setBatch((old) =>
                  old ? { ...old, secondary: secondaryBefore } : old,
                );
            }),
          );
        });
      },
    });
  };
  /**
   * 直接使用只改当前编辑组。校验失败或取消确认时保留试填窗口和所有原有输入。
   * @param items 按目录顺序选中的提示词，空选择不操作。
   * @param append 追加到组末尾，重复项跳过，同源不同版本由用户确认。
   * @param trial 试填窗口当前选中模板对应的字段，不覆盖工作台非空值。
   * @param applied 成功切换后关闭详情的回调，列表直接操作时缺省。
   */
  const useOnlineItems = (
    items: OnlinePrompt[],
    append: boolean,
    trial: Record<string, string> = {},
    applied?: () => void,
  ) => {
    const origin = online.source?.id;
    if (!origin || busy || !items.length || !online.settings?.enabled) return;
    if (
      items.some(
        (p) =>
          JSON.stringify(directory.onlineById.get(p.id)) !== JSON.stringify(p),
      )
    )
      return toast.info("目录已更新，请重新选择");
    const incoming = items.map((p) => snapshot(p, origin));
    const { unique, versions } = matchSnapshots(chosen, incoming);
    const primary = incoming[0];
    const carried = Object.entries(trial).filter(([, v]) => !!v.trim());
    const fields = Object.fromEntries(
      carried.filter(
        ([key]) =>
          !values[key]?.trim() && !(key === linkKey && batch?.items.length),
      ),
    );
    const reserved = carried.filter(
      ([k, v]) => !Object.hasOwn(fields, k) && values[k] !== v,
    );
    const shouldReplace = items.length > 1;
    // 单条只切换主模板。已有等价附加项提升到首位，防止主模板与片段重复。
    const remaining = chosen
      .slice(1)
      .filter((p) => matchSnapshots([p], incoming).unique.length > 0);
    const proposed = append
      ? [...chosen.map((p) => versions.get(p.id) ?? p), ...unique]
      : shouldReplace
        ? incoming
        : [primary, ...remaining];
    const unchanged =
      proposed.length === chosen.length &&
      proposed.every(
        (p, i) =>
          p.name === chosen[i].name &&
          p.category === chosen[i].category &&
          p.body === chosen[i].body &&
          roleOf(p) === roleOf(chosen[i]),
      );
    if (unchanged && !Object.keys(fields).length) {
      if (!append) {
        applied?.();
        setPage("快捷组合");
      }
      return toast.info("当前组合已包含所选内容，已保留原有填写");
    }
    const typed = new Set(proposed.map(issueKind).filter(Boolean));
    if (typed.size > 1)
      return toast.error("需求和 Bug 模板需要分组使用，请分别选择");
    if (mixed && typed.size && !typed.has(mode === "bug" ? "bug" : "task"))
      return toast.info("请先切换到对应的工单分组");
    // 单类工单也要提前检查。仅保留在面板里、不会参与生成的工单不限制通用模板。
    if (
      !mixed &&
      batch?.items.length &&
      typed.size &&
      !typed.has(batch.items[0].kind) &&
      (include || compose(proposed, {}).fields.includes(linkKey))
    )
      return toast.info("所选提示词与当前工单类型不符，请先更换或解除工单关联");
    const apply = () => {
      if (lock.current) return;
      const latest = currentSource.current;
      if (
        origin !== latest.source?.id ||
        !latest.catalog ||
        latest.catalog.revision !== online.catalog?.revision ||
        items.some(
          (item) =>
            !latest.catalog?.prompts.some(
              (p) =>
                p.id === item.id &&
                p.body === item.body &&
                p.name === item.name &&
                p.role === item.role &&
                p.category === item.category,
            ),
        )
      ) {
        setConfirm(undefined);
        return toast.info("来源已变化，请重新选择");
      }
      const group = unchanged ? chosen : proposed;
      const next = group.map((p) => p.id);
      const other =
        mixed && mode === "bug" ? mainIds : (batch?.secondary ?? []);
      const needed = new Set([...next, ...other]);
      setTemporary((prev) =>
        [...prev, ...incoming].filter((p) => needed.has(p.id)),
      );
      if (mixed && mode === "bug")
        setBatch((old) => old && { ...old, secondary: next });
      else setIds(next);
      if (!append || !chosen.length) {
        rememberStage(group[0].id);
        if (!append) {
          if (!unchanged) {
            setNotesOn(roleOf(group[0]) !== "commit");
            setOverride(undefined);
          }
        }
      }
      if (Object.keys(fields).length)
        setValues((old) => ({ ...old, ...fields }));
      applied?.();
      setPage("快捷组合");
      setConfirm(undefined);
      setInvalidField(undefined);
      if (reserved.length)
        toast.info("已保留工作台原值 · " + reserved.map(([k]) => k).join("、"));
      else if (append) {
        const skipped = items.length - unique.length - versions.size;
        toast.success(
          [
            unique.length ? "已追加 " + unique.length + " 个片段" : "",
            versions.size ? "已切换 " + versions.size + " 个版本" : "",
            skipped ? "已跳过 " + skipped + " 个重复片段" : "",
            Object.keys(fields).length ? "已带入试填内容" : "",
          ]
            .filter(Boolean)
            .join("，"),
        );
      }
    };
    const reasons = [
      !append &&
      !unchanged &&
      chosen.length &&
      (shouldReplace || !sameOrder(ids, baseline.current))
        ? shouldReplace
          ? "将替换当前组的主提示词和附加片段。"
          : "只更换主提示词，保留其他片段和已填写的内容。"
        : "",
      versions.size
        ? "同一来源的模板版本不同，将在工作台使用所选版本，本地库保持不变。"
        : "",
      override
        ? append || unchanged
          ? "手动编辑的正文将保留，请检查预览并按需重新生成。"
          : "将结束临时编辑并按模板重新生成预览。"
        : "",
      reserved.length
        ? "以下字段已填写，保留工作台中的值 · " +
          reserved.map(([k]) => k).join("、")
        : "",
    ].filter(Boolean);
    if (reasons.length)
      setConfirm({
        title: append ? "确认追加到当前组合？" : "使用所选提示词？",
        detail: reasons.join("\n"),
        action: append ? "确认追加" : "确认使用",
        run: apply,
      });
    else apply();
  };
  // 通知可能跨页存活。按提交映射中的本地 ID 从最新快照重新取值，保留原搜索及分类，
  // 不修改当前组合。恢复、删除、并发保存或已有模态对话框时不能打开旧编辑器。
  const viewEpoch = useRef(0);
  const viewSaved = (
    id: string,
    isCombo: boolean,
    epoch: number,
    inDetail = false,
  ) => {
    if (epoch !== viewEpoch.current) return;
    if (
      lock.current ||
      transferLock.current ||
      (!inDetail && document.querySelector('[role="dialog"]'))
    ) {
      toast.info("请先完成当前操作");
      return;
    }
    const current = client.getQueryData<{ data: Library }>(queryKey)?.data;
    const target = (isCombo ? current?.combos : current?.prompts)?.find(
      (p) => p.id === id,
    );
    if (!target) {
      toast.info("该本地内容已移除");
      return;
    }
    if ("ids" in target) setCombo(target);
    else {
      // 从详情打开本地编辑器时保留底层试填和滚动位置，普通通知仍定位本地库。
      if (!inDetail) {
        setPage("提示词库");
        setOnlineActive(false);
      }
      setEditor(target);
    }
  };
  /** 一次性提交提示词、依赖映射和组合。只有成功后才能将工作台的临时引用切换到本地。 */
  const saveOnline = (
    request: SaveRequest,
    plan: ReturnType<typeof planOnline>,
    afterSave?: DetailSaved,
  ) => {
    if (plan.issues.length || lock.current || !plan.changed) return;
    if (
      !requestCurrent(
        request,
        currentSource.current.source?.id,
        currentSource.current.catalog,
      )
    )
      return toast.info("来源已变化，请重新选择");
    void commit(plan.next, () => {
      if (request.workspace && plan.saved) {
        if (sameOrder(ids, request.combo!.ids)) {
          const next = plan.saved.ids;
          if (mixed && mode === "bug")
            setBatch((old) => old && { ...old, secondary: next });
          else setIds(next);
          baseline.current = next;
        }
        setCombo(undefined);
      }
      setSaveRequest(undefined);
      const id = request.combo
        ? plan.saved?.id
        : plan.mapping.get(request.templates[0]?.id);
      const isCombo = !!request.combo;
      const epoch = viewEpoch.current;
      const message = isCombo
        ? "已保存到常用组合"
        : plan.overwritten
          ? "已更新本地提示词"
          : "已添加到本地提示词库";
      // 模态详情外的通知不可点击。详情自己显示反馈，另存副本也按本次实际写入的 ID 定位。
      if (afterSave) {
        afterSave(
          message,
          id ? () => viewSaved(id, isCombo, epoch, true) : undefined,
        );
        return;
      }
      toast.success(
        message,
        id && !request.workspace
          ? {
              duration: 7500,
              action: {
                label: "查看",
                onClick: () => viewSaved(id, isCombo, epoch),
              },
            }
          : undefined,
      );
    });
  };
  const addOnline = (item: OnlineItem, afterSave?: DetailSaved) => {
    if (!online.source || !online.catalog || busy || lock.current) return;
    const found = directory.find(item);
    if (found && directory.status(item) === "已添加") {
      if ("ids" in found) setCombo(found);
      else setEditor(found);
      return;
    }
    const members = directory.members(item);
    if (members.some((p) => !p)) return toast.info("目录已更新，请重新选择");
    const request = requestFor(
      item,
      online.source.id,
      members,
      online.catalog.revision,
    );
    const plan = planOnline(data, request, {}, ids);
    if (
      request.combo ||
      members.some(
        (p) =>
          p.role && !data.prompts.some((local) => roleOf(local) === p.role),
      ) ||
      plan.rows.some((row) => row.conflict) ||
      plan.issues.length
    )
      setSaveRequest({ ...request, afterSave });
    else if (plan.changed) saveOnline(request, plan, afterSave);
    else {
      // 无需写入的完全复用也可能命中之前另存的副本，不能回退到同名记录。
      const mapped = plan.mapping.get(request.templates[0]?.id);
      const reused = mapped && directory.localById.get(mapped);
      if (reused) setEditor(reused);
      else toast.info("本地已存在相同内容");
    }
  };
  const onlineState = (p: Prompt) => {
    const link = p.online;
    if (!link) return;
    const src = online.settings?.sources.find((s) => s.id === link.origin);
    const item =
      online.source?.id === link.origin
        ? directory.onlineById.get(link.id)
        : undefined;
    const status: OnlineStatus =
      online.settings && !src
        ? "来源已移除"
        : !online.settings?.enabled
          ? "来源已停用"
          : item
            ? directory.status(item)
            : online.source?.id === link.origin && online.catalog
              ? "来源已移除"
              : "已添加";
    return {
      name: src?.name ?? "在线来源",
      status,
      open: item && status !== "已添加" ? () => addOnline(item) : undefined,
    };
  };
  const saveCombo = (combo: Combo) => {
    if (!combo.name.trim() || !combo.ids.length) return;
    const item = {
      ...combo,
      id: combo.id || crypto.randomUUID(),
      name: combo.name.trim(),
    };
    if (data.combos.some((c) => c.id !== item.id && c.name === item.name)) {
      toast.error("已有同名组合");
      return;
    }
    if (item.ids.some((id) => !directory.localById.has(id))) {
      const templates = promptsById(workspace.prompts, item.ids);
      if (templates.length !== item.ids.length)
        return toast.error("部分依赖已失效，请重新选择");
      setSaveRequest({
        workspace: true,
        templates,
        combo: { ...combo, name: item.name },
      });
      return;
    }
    const combos = combo.id
      ? data.combos.map((c) => (c.id === item.id ? item : c))
      : [item, ...data.combos];
    const next = withCombos(data, combos);
    const save = () =>
      void commit(next, () => {
        setConfirm(undefined);
        if (sameOrder(ids, item.ids)) baseline.current = ids;
        setCombo(undefined);
        toast.success("已保存组合");
      });
    if (ruleNotice(next))
      setConfirm({
        title: "更新组合和项目规则？",
        detail: ruleNotice(next),
        action: "更新",
        run: save,
      });
    else save();
  };
  const changeCombo = (c: Combo, replace: boolean) => {
    if (replace && !ids.length) return toast.info("请先选择提示词");
    if (replace && ids.some((id) => !directory.localById.has(id))) {
      setSaveRequest({
        workspace: true,
        templates: chosen,
        combo: { ...c, ids },
      });
      return;
    }
    const combos = replace
      ? data.combos.map((old) => (old.id === c.id ? { ...c, ids } : old))
      : data.combos.filter((item) => item.id !== c.id);
    const next = withCombos(data, combos);
    const action = replace ? "更新" : "删除";
    setConfirm({
      title: action + "「" + c.name + "」？",
      detail: [
        replace
          ? chosen.map((p) => p.name).join(" → ")
          : "保留组合中的全部提示词。",
        ruleNotice(next),
      ]
        .filter(Boolean)
        .join("\n"),
      action,
      run: () =>
        void commit(next, () => {
          setConfirm(undefined);
          if (replace) baseline.current = ids;
          if (!replace)
            toastWithUndo("已删除组合「" + c.name + "」", () =>
              restoreLatest("combo", data, c.id),
            );
        }),
    });
  };
  // 撤销只在同一次编辑上下文有效。新输入、切换、重新认证及恢复草稿都会使旧回调失效。
  const undoContext = useRef({
    values,
    override,
    batch,
    mode,
    ids,
    session: zen.session,
    notesOn,
  });
  undoContext.current = {
    values,
    override,
    batch,
    mode,
    ids,
    session: zen.session,
    notesOn,
  };
  const resetInput = (clearFields: boolean) => {
    const after = clearFields ? {} : values;
    const previousImported = new Map(imported.current);
    const before = override;
    if (clearFields) {
      imported.current.clear();
      setValues(after);
    }
    setOverride(undefined);
    if (!before && !Object.values(values).some(Boolean)) return;
    toastWithUndo(clearFields ? "已清空输入" : "已重新生成预览", async () => {
      const now = undoContext.current;
      if (
        now.values !== after ||
        now.override ||
        now.batch !== batch ||
        now.ids !== ids ||
        now.mode !== mode ||
        now.session !== zen.session ||
        now.notesOn !== notesOn
      ) {
        toast.info("工作台已变化，未覆盖新的内容");
        return true;
      }
      imported.current = previousImported;
      setValues(values);
      setOverride(before);
      return true;
    });
  };
  const clear = (fresh: boolean) => {
    if (fresh && !dirtyDraft() && !zen.selected.length) {
      startBlank();
      return;
    }
    setConfirm({
      title: fresh ? "新建空白草稿？" : "清空本次填写的内容？",
      detail: fresh
        ? "将放弃未保存的选择、填写内容和临时预览。已保存版本仍可从草稿列表取回。"
        : "清空手动填写的变量、说明和临时预览。保留提示词、关联工单、单项说明和面板勾选。",
      action: fresh ? "放弃并新建" : "清空",
      run: () => {
        if (!fresh) resetInput(true);
        else startBlank();
        setConfirm(undefined);
      },
      stash: fresh && dirtyDraft(),
    });
  };
  // 历史原文是惰性纯文本。即使正文看起来像路径、变量或工单也不重新解析。
  const resumeText = (text: string) => {
    const run = () => {
      startBlank();
      setOverride({
        text,
        base: compose([], {}).text,
        fromBatch: false,
        passive: true,
      });
      setPage("快捷组合");
    };
    if (hasCurrentDraft() || zen.selected.length)
      setConfirm({
        title: "作为纯文本继续编辑？",
        detail: "将替换当前工作台内容，不恢复模板和工单关联。",
        action: "载入",
        run,
      });
    else run();
  };
  const historyEpoch = useRef(0);
  useLayoutEffect(() => {
    if (!data.remember) historyEpoch.current++;
  }, [data.remember]);
  const removeHistory = (entry: Library["history"][number]) => {
    const epoch = historyEpoch.current;
    void commit(
      { ...data, history: data.history.filter((h) => h.id !== entry.id) },
      () => {
        if (!data.remember) {
          toast.success("已删除记录");
          return;
        }
        toastWithUndo("已删除记录", async () => {
          const latest = client.getQueryData<{
            data: Library;
            revision: number;
          }>(queryKey);
          if (
            !latest ||
            !latest.data.remember ||
            epoch !== historyEpoch.current
          )
            return true;
          const rows = latest.data.history;
          if (
            rows.some((h) => h.id === entry.id || h.text === entry.text) ||
            rows.length >= historyLimit
          ) {
            toast.info("已有相同记录或历史已满，未覆盖现有内容");
            return true;
          }
          // 根据最新版本合并，不用删除时捕获的旧列表。时间相同时保留新记录优先。
          const merged = [...rows, entry].sort((a, b) => b.time - a.time);
          lock.current = true;
          setBusy(true);
          try {
            const saved = await saveLibrary(latest.revision, {
              ...latest.data,
              history: merged,
            });
            client.setQueryData(queryKey, saved);
            return true;
          } catch {
            toast.error("恢复失败，请重试");
            return false;
          } finally {
            lock.current = false;
            setBusy(false);
          }
        });
      },
    );
  };
  const clearHistory = () =>
    setConfirm({
      title: "清空复制历史？",
      detail:
        "删除本机全部历史记录并重置片段使用次数和最近使用列表，提示词库和组合不受影响。",
      action: "清空",
      run: () =>
        void commit({ ...data, history: [] }, () => {
          historyEpoch.current++;
          toast.dismiss();
          setConfirm(undefined);
        }),
    });
  // 整组顺序与收藏同步保存，应用重启沿用；任何操作都不改组合内部顺序。
  const moveIn = (
    key: "prompts" | "combos",
    visible: string[],
    from: string,
    to: string,
  ) => {
    const rows = reorderGroup<Prompt | Combo>(data[key], visible, from, to);
    if (rows !== data[key]) void commit({ ...data, [key]: rows });
  };
  // 工作台和提示词库共用同一收藏位，按当前快照切换，不覆盖其他字段。
  const starPrompt = (prompt: Prompt) =>
    void commit({
      ...data,
      prompts: data.prompts.map((old) =>
        old.id === prompt.id ? { ...old, star: !old.star } : old,
      ),
    });
  const starCombo = (c: Combo) =>
    void commit({
      ...data,
      combos: data.combos.map((old) =>
        old.id === c.id ? { ...old, star: !old.star } : old,
      ),
    });
  const newCombo = () => setCombo({ id: "", name: "", ids: [] });
  // 快捷列表和组合都只引用提示词。移出列表不删除原文，也不改变工作台选择。
  const toggleShortcut = (p: Prompt) => {
    const pinned = !data.shortcutIds.includes(p.id);
    void commit(
      { ...data, shortcutIds: setShortcut(data.shortcutIds, p.id, pinned) },
      () => {
        toast.success(
          pinned ? "已加入快捷追问" : "已移出快捷追问，提示词仍保留在库中",
        );
      },
    );
  };
  const shortcut = ({ p, fill, text }: (typeof shortcuts)[number]) => {
    if (lock.current) return;
    if (fill) setAsking(p);
    else copy(p.name, text, undefined, undefined, false, p.id);
  };
  // 使用与保存和关闭保护相同的锁。备份、版本检查和重置必须用一次 IPC 完成，拒绝时不改变界面。
  const reset = async (kind: ResetKind) => {
    if (lock.current || transferLock.current || online.busy || zen.connecting)
      throw Error("正在保存、连接或处理来源，请稍后重试。");
    lock.current = true;
    setBusy(true);
    try {
      const plan = planReset(raw, kind, savedDrafts, checkpoint);
      const sidebar = localStorage.getItem(sidebarKey);
      const saved = await resetLibrary(revision, raw, plan.data, kind, {
        ...safetySession(),
        sidebarCollapsed:
          sidebar === "true" || sidebar === "false"
            ? sidebar === "true"
            : undefined,
      });
      client.setQueryData(queryKey, {
        data: saved.data,
        revision: saved.revision,
      });
      viewEpoch.current++;
      undoEpoch.current++;
      toast.dismiss();
      let warning: string | undefined;
      backups.refresh();
      if (kind !== "builtins") {
        const warnings: string[] = [];
        if (!updates.reset()) warnings.push("更新偏好");
        if (!backups.resetPolicy()) warnings.push("定期备份");
        try {
          await resetInterface();
        } catch {
          warnings.push("界面偏好");
        }
        try {
          await resetWindowPreferences(kind === "factory");
        } catch {
          warnings.push("托盘或开机启动，请在通用设置中核实");
        }
        // 已落库后，视图偏好失败仅提示用户；不能把一次成功的重置报告为失败并诱导重复操作。
        try {
          localStorage.removeItem(sidebarKey);
          localStorage.removeItem(zenViewKey);
        } catch {
          warnings.push("侧栏和禅道视图偏好");
        }
        if (warnings.length)
          warning =
            "数据库已恢复，以下项目未能全部重置：" + warnings.join("、") + "。";
        window.dispatchEvent(new Event("agent-tips:reset-sidebar"));
        zen.setKind("task");
        zen.setSort("id");
        // resetQueries 同步移除旧配置。重新读取仅访问本机，读取失败由来源管理提供重试。
        void client.resetQueries({ queryKey: settingsKey, exact: true });
      }
      restored(kind, saved.backupPath, warning);
      return saved.backupPath;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const navigation = nav.filter(
    ([t]) => t !== "我的禅道" || data.integration.enabled,
  );
  const navigate = (t: Page) => (t === "我的禅道" ? openZen() : setPage(t));
  const toggleTheme = () => commit({ ...data, theme: dark ? "light" : "dark" });
  return (
    <>
      <Toaster
        theme={dark ? "dark" : "light"}
        position="bottom-center"
        offset={{
          bottom:
            !settings && page === "快捷组合"
              ? "var(--copy-notice-offset, 88px)"
              : 20,
        }}
        mobileOffset={{ bottom: !settings && page === "快捷组合" ? 88 : 20 }}
        duration={2000}
        closeButton
        toastOptions={{ className: "ui-toast" }}
      />
      {transferTools.drag && (
        <div className="package-drop" role="status" aria-live="polite">
          <LibraryBig />
          释放以导入 Agent Tips 分享或备份文件
        </div>
      )}
      {settings ? (
        <Settings
          backups={backups}
          tab={settings}
          requestLeave={leaveSettings}
          reset={reset}
          change={setSettings}
          data={data}
          save={commit}
          zen={zen}
          busy={busy}
          back={() => {
            setSettings(undefined);
            if (page === "我的禅道" && !data.integration.enabled)
              setPage("快捷组合");
          }}
          clear={clearHistory}
          updates={updates}
          open={() => openZen()}
          openTransfer={(mode: TransferMode) => transferTools.open(mode)}
          shortcutStatus={shortcutStatus}
          drafts={savedDrafts}
          saveDrafts={(enabled, drafts) => {
            void commit(
              {
                ...data,
                persistDrafts: enabled,
                workspaceDrafts: enabled ? drafts : [],
                savedWorkspace: enabled ? checkpoint : undefined,
              },
              () => {
                setSavedDrafts(drafts);
                toast.success(
                  enabled ? "已启用本机草稿保存" : "已关闭本机草稿保存",
                );
              },
            );
          }}
        />
      ) : (
        <div className="shell">
          <Sidebar
            actions={navigation.map(([title, icon]) => ({
              label: title,
              icon,
              active: page === title,
              onClick: () => navigate(title),
              count: title === "提示词库" ? data.prompts.length : undefined,
            }))}
            railFooter={
              <>
                <NavItem
                  label={dark ? "切换浅色" : "切换深色"}
                  icon={dark ? Sun : Moon}
                  onClick={toggleTheme}
                />
                <NavItem
                  label="设置"
                  icon={Settings2}
                  onClick={() =>
                    setSettings(updates.release?.newer ? "关于" : "通用")
                  }
                  dot={updates.release?.newer}
                />
              </>
            }
            rail={
              <>
                <div className="rail-divider" />
                <RailMenu
                  label="常用组合"
                  icon={Bookmark}
                  add={newCombo}
                  manage={() => setManageCombos(true)}
                  managementLabel="管理常用组合"
                  items={data.combos.map((c) => ({
                    name: c.name,
                    id: c.id,
                    active: active?.id === c.id,
                    run: () => useComboFromSearch(c.ids),
                  }))}
                />
                <RailMenu
                  label="快捷追问"
                  icon={Copy}
                  add={() => create(true)}
                  manage={() => setManaging(true)}
                  items={shortcuts.map((item) => ({
                    name: item.p.name,
                    id: item.p.id,
                    fill: item.fill,
                    run: () => shortcut(item),
                  }))}
                />
              </>
            }
            footer={
              <div className="side-bottom">
                <NavItem
                  label="设置"
                  icon={Settings2}
                  collapsed={false}
                  dot={updates.release?.newer}
                  onClick={() =>
                    setSettings(updates.release?.newer ? "关于" : "通用")
                  }
                />
                <IconButton
                  className="icon"
                  title={dark ? "切换浅色" : "切换深色"}
                  onClick={toggleTheme}
                >
                  {dark ? <Sun /> : <Moon />}
                </IconButton>
              </div>
            }
          >
            <div className="side-heading">
              <span className="mr-auto">常用组合</span>
              <HelpTip side="bottom" title="如何保存和使用常用组合">
                在工作台点「保存为常用组合」记录提示词和顺序，不包含本次填写的内容。点击组合名称即可套用，通过更多操作可追加或编辑。
              </HelpTip>
              <IconButton
                title="管理常用组合"
                onClick={() => setManageCombos(true)}
              >
                <ListOrdered />
              </IconButton>
              <IconButton title="新建常用组合" onClick={newCombo}>
                <Plus />
              </IconButton>
            </div>
            <div
              role="group"
              className="scroll side-list"
              aria-label="常用组合列表"
            >
              {data.combos.map((c) => (
                <div
                  className={
                    "combo " +
                    (page === "快捷组合" && active?.id === c.id
                      ? "selected"
                      : "")
                  }
                  key={c.id}
                >
                  <HoverTip side="right" content={c.name} overflowOnly>
                    <button
                      className="nav flex-1 min-w-0"
                      onClick={() => useComboFromSearch(c.ids)}
                    >
                      {c.star ? (
                        <Star fill="currentColor" className="accent" />
                      ) : (
                        <Bookmark />
                      )}
                      <span className="truncate">{c.name}</span>
                    </button>
                  </HoverTip>
                  <Actions
                    name={c.name}
                    items={[
                      [
                        c.star ? "取消收藏组合" : "收藏组合",
                        Star,
                        () => starCombo(c),
                      ],
                      ["编辑组合", Pencil, () => setCombo(c)],
                      [
                        "创建组合副本",
                        Copy,
                        () => {
                          const suffix = (number: number) =>
                            number === 1 ? "（副本）" : `（副本 ${number}）`;
                          let number = 1;
                          let name = "";
                          do {
                            const tail = suffix(number);
                            name = c.name.slice(0, 80 - tail.length) + tail;
                            number++;
                          } while (
                            data.combos.some((item) => item.name === name)
                          );
                          setCombo({
                            ...c,
                            id: "",
                            online: undefined,
                            source: undefined,
                            name,
                            star: false,
                          });
                        },
                      ],
                      [
                        "使用此组合",
                        ListRestart,
                        () => useComboFromSearch(c.ids),
                      ],
                      [
                        "追加到当前组合",
                        ListPlus,
                        () => appendPromptGroup(c.ids),
                      ],
                      [
                        "复制分享内容",
                        Copy,
                        () =>
                          void transferTools.share({
                            prompts: [],
                            combos: [c.id],
                            shortcuts: [],
                          }),
                      ],
                      [
                        "导出组合文件",
                        Download,
                        () =>
                          void transferTools.share(
                            { prompts: [], combos: [c.id], shortcuts: [] },
                            true,
                          ),
                      ],
                      [
                        "用当前选择更新此组合",
                        Pencil,
                        () => changeCombo(c, true),
                      ],
                      ["删除组合", Trash2, () => changeCombo(c, false)],
                    ]}
                  />
                </div>
              ))}
            </div>
            <div className="side-heading">
              <span className="mr-auto">快捷追问</span>
              <HelpTip side="bottom" title="怎样自定义快捷追问">
                点击加号新建，点击列表按钮从提示词库添加或调整顺序。无变量的追问点击即复制，有变量的追问先填写。更多操作可预览、编辑或移出。
              </HelpTip>
              <IconButton
                title="管理快捷追问"
                onClick={() => setManaging(true)}
              >
                <ListOrdered />
              </IconButton>
              <IconButton title="新建快捷追问" onClick={() => create(true)}>
                <Plus />
              </IconButton>
            </div>
            <div
              ref={shortcutList}
              role="group"
              className="scroll side-list grow"
              aria-label="快捷追问列表"
            >
              {shortcuts.map((item) => {
                const { p, fill } = item;
                return (
                  <div key={p.id} className="combo">
                    <HoverTip
                      content={
                        (fill ? "填写后复制" : "点击复制") +
                        " · " +
                        p.name +
                        "\n" +
                        p.body.slice(0, 200)
                      }
                      side="right"
                      delay={300}
                    >
                      <button
                        className="nav flex-1 min-w-0"
                        onClick={() => shortcut(item)}
                      >
                        {fill ? <TextCursorInput /> : <Copy />}
                        <span className="truncate">{p.name}</span>
                      </button>
                    </HoverTip>
                    <Actions
                      name={"快捷追问「" + p.name + "」"}
                      items={[
                        ["预览追问", Eye, () => setAsking(p)],
                        [
                          "追加到当前组合",
                          ListPlus,
                          () => {
                            if (ids.includes(p.id))
                              toast.info("当前组合已包含这条提示词");
                            else useIds([...ids, p.id]);
                          },
                        ],
                        ["编辑提示词", Pencil, () => setEditor(p)],
                        ["移出快捷追问", ListMinus, () => toggleShortcut(p)],
                      ]}
                    />
                  </div>
                );
              })}
              {!shortcuts.length && (
                <button
                  className="nav text-caption"
                  onClick={() => setManaging(true)}
                >
                  <Plus />
                  从提示词库添加
                </button>
              )}
            </div>
          </Sidebar>
          <main>
            <WindowBar
              title={page}
              icon={pageIcon}
              extra={
                data.integration.enabled && (
                  <QuickAccess
                    configured={!!data.integration.server}
                    zen={zen}
                    opened={picking}
                    full={page === "我的禅道"}
                    open={() => openZen(true)}
                    close={() => setPicking(false)}
                    settings={connect}
                  >
                    {picking && picker}
                  </QuickAccess>
                )
              }
            >
              {page === "快捷组合" && (
                <>
                  <HoverTip
                    content={"保存、暂存或切换工作台草稿 · " + activeDraftName}
                  >
                    <button
                      className="btn draft-trigger"
                      onClick={() => {
                        setDraftName(activeDraftName);
                        setDraftDialog(true);
                      }}
                    >
                      <Layers />
                      <span className="truncate">草稿 · {activeDraftName}</span>
                      {inactiveDrafts.length > 0 && (
                        <span className="badge">{inactiveDrafts.length}</span>
                      )}
                    </button>
                  </HoverTip>
                  <button className="btn" onClick={() => clear(true)}>
                    <Plus />
                    新建草稿
                  </button>
                  <HoverTip
                    content={
                      !ids.length
                        ? "请先选择提示词"
                        : busy
                          ? "正在保存，请稍候"
                          : "保存提示词及顺序 · Ctrl + S"
                    }
                  >
                    <button
                      className="btn"
                      aria-keyshortcuts="Control+S"
                      onClick={openSaveCombo}
                      disabled={!ids.length || busy}
                    >
                      <BookmarkPlus />
                      保存为常用组合
                    </button>
                  </HoverTip>
                  <Actions
                    name={
                      !chosen.length
                        ? "先选择提示词，再分享可复用模板"
                        : "分享当前" +
                          shareScope +
                          "的提示词及顺序，不包含本次输入或工单"
                    }
                    icon={Share2}
                    label="分享"
                    disabled={!chosen.length || busy || transferBusy}
                    items={[
                      [
                        "复制" + shareScope + "分享内容",
                        Copy,
                        () => shareCurrent(false),
                      ],
                      [
                        "导出" + shareScope + "分享文件",
                        Download,
                        () => shareCurrent(true),
                      ],
                    ]}
                  />
                </>
              )}
              {page === "提示词库" && !onlineActive && (
                <button
                  className="btn primary"
                  onClick={() => create(libraryFilter === "快捷追问")}
                >
                  <Plus />
                  {libraryFilter === "快捷追问" ? "新建快捷追问" : "新建提示词"}
                </button>
              )}
              {page === "复制历史" && (
                <button
                  className="btn"
                  disabled={!data.history.length}
                  onClick={clearHistory}
                >
                  <Trash2 />
                  清空历史
                </button>
              )}
              {page === "我的禅道" && (
                <button className="btn" onClick={() => setSettings("任务来源")}>
                  连接设置
                </button>
              )}
              <HoverTip content="统一搜索 · 双击 Shift">
                <button className="btn" onClick={() => setSearchOpen(true)}>
                  <Search />
                  搜索
                </button>
              </HoverTip>
            </WindowBar>
            {page === "我的禅道" && picker}
            {page === "快捷组合" && (
              <div className="workflow">
                <Select
                  label="任务类型"
                  value={flow}
                  placeholder={flowStatus || "选择流程"}
                  options={availableFlows.map((f) => [f.id, f.name])}
                  onChange={(value) => {
                    const step = choices(value)[0];
                    const target = step && stageTarget(step, data.prompts);
                    if (target) {
                      useIds(switchStage(ids, target.id), undefined, step);
                    } else {
                      setLastFlow(value);
                      setStageId(undefined);
                    }
                  }}
                />
                {!!flow && choices(flow).length > 0 && (
                  <SegmentedControl
                    label="使用阶段"
                    value={current?.id ?? ""}
                    items={choices(flow).map((s) => ({
                      value: s.id,
                      label: s.name,
                    }))}
                    onValueChange={(id) => {
                      const step = choices(flow).find((s) => s.id === id);
                      if (step && step.promptId)
                        useIds(
                          switchStage(ids, step.promptId),
                          undefined,
                          step,
                        );
                    }}
                  />
                )}
                {flowStatus && (
                  <span className="muted text-caption" role="status">
                    {flowStatus}
                  </span>
                )}
                <HelpTip title="怎样切换使用阶段">
                  切换阶段只替换主提示词，附加片段和已填写的内容都会保留。新流程可在「管理流程」中添加阶段并关联提示词。开始独立任务时选择「新建草稿」。
                </HelpTip>
                <button
                  className="btn ml-auto"
                  type="button"
                  onClick={() => setManager("flows")}
                >
                  管理流程
                </button>
              </div>
            )}
            {page === "快捷组合" && (
              <Composer
                organization={config}
                key={ids[0]}
                prompts={data.prompts}
                history={data.history}
                star={starPrompt}
                chosen={chosen}
                select={useIds}
                values={values}
                sources={sources}
                sourceNames={sourceNames}
                notesOn={notesOn}
                toggleNotes={role(ids[0]) === "commit" ? setNotesOn : undefined}
                context={
                  zen.session && (batch || manualMatches.length)
                    ? {
                        items: allTickets,
                        templateCount: batch?.items.length ?? 0,
                        active: batch?.items.length
                          ? usingBatch
                          : !!references.length,
                        refreshing: !zen.error && (zen.busy || zen.expired),
                        canToggle: !requiresLinks || !batch?.items.length,
                        stale: zenStale,
                        generation: zen.session.generation,
                        change: changeBatch,
                        include: (enabled) => {
                          setInclude(enabled);
                          if (batch?.referencesPaused && enabled)
                            setBatch(
                              (old) =>
                                old && { ...old, referencesPaused: false },
                            );
                        },
                        matches: manualMatches,
                        attach: attachManual,
                        associate: () => associate(manualMatches),
                        open: () => openZen(true),
                      }
                    : undefined
                }
                setField={setField}
                invalidField={
                  invalidField?.ids === ids ? invalidField.name : undefined
                }
                result={{
                  ...result,
                  text: visible,
                  segments: referencePreview.segments,
                }}
                clear={() => clear(false)}
                openZen={
                  data.integration.enabled ? () => openZen(true) : undefined
                }
                mode={mode}
                setMode={(v) => {
                  const target = (v === "bug" ? batch!.secondary : mainIds)[0];
                  setMode(v);
                  setInclude(role(target) !== "commit");
                  if (batch?.references?.length)
                    setBatch(
                      (old) =>
                        old && {
                          ...old,
                          referencesPaused: role(target) === "commit",
                        },
                    );
                  setNotesOn(role(target) !== "commit");
                }}
                mixed={mixed && (usingBatch || mode !== "all")}
                editableText={baseVisible}
                ticketTail={referencePreview.tail}
                passive={passivePreview}
                editing={!!override}
                stale={!!stale}
                updatePreview={(text) => {
                  if (text === undefined) resetInput(false);
                  else
                    setOverride({
                      text,
                      base: override?.base ?? result.text,
                      fromBatch: usingBatch || !!override?.fromBatch,
                      passive: passivePreview,
                    });
                }}
                clearExtras={clearExtras}
                edit={setEditor}
                copy={copyResult}
                busy={busy}
              />
            )}
            <div className="library-host" hidden={page !== "提示词库"}>
              <PromptLibraryPage
                online={online}
                onCheckUpdate={updates.checkWithFeedback}
                viewLocal={(item) => {
                  const local = directory.find(item);
                  if (!local || lock.current) return;
                  if ("ids" in local) setCombo(local);
                  else setEditor(local);
                }}
                visible={page === "提示词库"}
                active={onlineActive}
                setActive={setOnlineActive}
                status={directory.status}
                save={addOnline}
                useItems={useOnlineItems}
                busy={busy || transferBusy}
                copy={(name, text, done) =>
                  copy(
                    name,
                    text,
                    undefined,
                    done,
                    false,
                    undefined,
                    undefined,
                    true,
                    undefined,
                    true,
                  )
                }
              >
                <LibraryView
                  organization={config}
                  create={() => create(libraryFilter === "快捷追问")}
                  manage={() => setManager("categories")}
                  memory={libraryView}
                  visible={page === "提示词库" && !onlineActive}
                  onlineState={onlineState}
                  filter={libraryFilter}
                  setFilter={setLibraryFilter}
                  shortcutIds={data.shortcutIds}
                  toggleShortcut={toggleShortcut}
                  prompts={data.prompts}
                  usePrompt={(p, append) =>
                    useIds(append ? [...ids, p.id] : [p.id])
                  }
                  edit={setEditor}
                  remove={remove}
                  move={(ids, a, b) => moveIn("prompts", ids, a, b)}
                  star={starPrompt}
                  copy={(p) =>
                    copy(p.name, p.body, undefined, undefined, false, p.id)
                  }
                  share={(p, file) =>
                    void transferTools.share(
                      { prompts: [p.id], combos: [], shortcuts: [] },
                      file,
                    )
                  }
                  importContent={() => transferTools.open("import")}
                  exportContent={() => transferTools.open("export")}
                />
              </PromptLibraryPage>
            </div>
            {page === "复制历史" && (
              <div className="page">
                <SearchInput
                  className="mb-4"
                  placeholder="搜索提示词、禅道编号或正文"
                  value={search}
                  onChange={(value) => {
                    historyTop.current = 0;
                    setSearch(value);
                  }}
                />
                <div
                  className="scroll grow"
                  ref={(node) => {
                    if (node) node.scrollTop = historyTop.current;
                  }}
                  onScroll={(e) =>
                    (historyTop.current = e.currentTarget.scrollTop)
                  }
                >
                  {history.map((h) => (
                    <div className="record" key={h.id}>
                      <Clock3 className="muted" />
                      <button
                        className="text-left min-w-0 grow"
                        onClick={() => setDetail(h)}
                      >
                        <strong className="block truncate">
                          <Highlight text={h.name} query={search} />
                        </strong>
                        <span className="muted block truncate mt-1">
                          <Highlight
                            text={excerpt(h.text, search)}
                            query={search}
                          />
                        </span>
                      </button>
                      <span className="muted text-caption shrink-0">
                        {new Date(h.time).toLocaleString("zh-CN")}
                      </span>
                      <IconButton
                        title="作为纯文本继续编辑"
                        onClick={() => resumeText(h.text)}
                      >
                        <HistoryText />
                      </IconButton>
                      {h.draft &&
                        h.draft.ids.every((id) => restorable(h.draft!, id)) && (
                          <IconButton
                            title="按当前本地模板或历史在线快照重新生成"
                            aria-label="继续编辑"
                            onClick={() => h.draft && resume(h.draft)}
                          >
                            <Pencil />
                          </IconButton>
                        )}
                      <IconButton
                        title="复制"
                        onClick={() =>
                          copy(
                            h.name,
                            h.text,
                            h.draft,
                            undefined,
                            false,
                            h.sourceId,
                            h.promptIds,
                            true,
                          )
                        }
                      >
                        <Copy />
                      </IconButton>
                      <IconButton
                        className="icon"
                        title="删除记录"
                        onClick={() => removeHistory(h)}
                      >
                        <Trash2 />
                      </IconButton>
                    </div>
                  ))}
                  {!history.length && (
                    <div className="empty">
                      {search ? (
                        <>
                          没有匹配记录
                          <button
                            className="btn mx-auto mt-3"
                            onClick={() => setSearch("")}
                          >
                            清除搜索
                          </button>
                        </>
                      ) : data.remember ? (
                        "复制成功的提示词会保留在这里"
                      ) : (
                        "已关闭历史记录"
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>
        </div>
      )}
      {manageCombos && (
        <Modal title="管理常用组合" close={closeComboManager}>
          <SearchInput
            className="mb-3"
            value={comboSearch}
            onChange={setComboSearch}
            placeholder="搜索常用组合"
          />
          <p className="muted text-caption mb-3">
            {comboSearch.trim()
              ? "清空搜索后可调整组合顺序。"
              : "收藏置顶。拖动手柄或按空格后用上下键调整同组顺序，松开或再次按空格保存。"}
          </p>
          <div className="scroll">
            <SortableList
              items={shownCombos}
              disabled={!!comboSearch.trim()}
              move={(a, b) =>
                moveIn(
                  "combos",
                  data.combos.map((c) => c.id),
                  a,
                  b,
                )
              }
            >
              {(c) => (
                <div className="record">
                  <HoverTip content={c.name} overflowOnly>
                    <button
                      className="truncate grow text-left"
                      onClick={() => setCombo(c)}
                    >
                      {c.name}
                    </button>
                  </HoverTip>
                  <IconButton
                    title={c.star ? "取消收藏组合" : "收藏组合"}
                    className={"icon " + (c.star ? "accent" : "")}
                    disabled={busy}
                    onClick={() => starCombo(c)}
                  >
                    <Star fill={c.star ? "currentColor" : "none"} />
                  </IconButton>
                  <IconButton title="编辑组合" onClick={() => setCombo(c)}>
                    <Pencil />
                  </IconButton>
                  <IconButton
                    title="删除组合"
                    onClick={() => changeCombo(c, false)}
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              )}
            </SortableList>
            {!shownCombos.length && (
              <p className="empty">
                {data.combos.length ? "没有匹配的常用组合" : "还没有常用组合"}
              </p>
            )}
          </div>
          <div className="buttons mt-3">
            <button className="btn" onClick={newCombo}>
              <Plus />
              新建组合
            </button>
            <button className="btn primary" onClick={closeComboManager}>
              完成
            </button>
          </div>
        </Modal>
      )}
      {manager && (
        <OrganizationDialog
          data={data}
          initial={manager}
          active={[...mainIds, ...(batch?.secondary ?? [])]}
          drafts={storedDrafts}
          busy={busy}
          close={() => setManager(undefined)}
          save={(next) =>
            commit(next, () => {
              const old = config.categories.find(
                (c) => !c.deleted && c.name === libraryFilter,
              );
              if (old)
                setLibraryFilter(
                  next.organization.categories.find(
                    (c) => c.id === old.id && enabledItem(c),
                  )?.name ?? "全部",
                );
            })
          }
        />
      )}
      {editor && (
        <Editor
          organization={config}
          allPrompts={data.prompts}
          initial={editor}
          transient={
            !!editor.id &&
            !directory.localById.has(editor.id) &&
            temporary.some((t) => t.id === editor.id)
          }
          shortcut={creatingShortcut || data.shortcutIds.includes(editor.id)}
          references={promptReferences(editor)}
          previous={
            data.previousPrompts.find((item) => item.prompt.id === editor.id)
              ?.prompt
          }
          close={closeEditor}
          save={savePrompt}
          busy={busy}
        />
      )}
      {transferTools.transfer && (
        <TransferDialog
          data={
            transferTools.transfer.mode === "export" &&
            (transferTools.transfer.snapshot ||
              transferTools.transfer.selection?.prompts.some((id) =>
                temporary.some((p) => p.id === id),
              ))
              ? workspace
              : data
          }
          transfer={transferTools.transfer}
          busy={busy || transferBusy}
          run={runTransfer}
          close={transferTools.close}
          revision={revision}
          active={ids}
          drafts={storedDrafts}
          hasDraft={
            !!batch ||
            !!override ||
            Object.values(values).some((v) => v.trim()) ||
            (mainIds.length > 0 &&
              !(mainIds.length === 1 && mainIds[0] === "general"))
          }
          create={(body) => {
            setCreatingShortcut(false);
            setEditor({
              id: "",
              name: "",
              category: initialCategory("规范"),
              body,
              star: false,
            });
            transferTools.close();
          }}
          save={(next, restore, done) =>
            commit(next, () => {
              if (restore) {
                backups.refresh();
                // 完整恢复已更换本地库。旧通知不能打开同 ID 的其他内容或把恢复前的删除项写回。
                viewEpoch.current++;
                undoEpoch.current++;
                toast.dismiss();
                baseline.current = [];
                imported.current.clear();
                setTemporary([]);
                setBatch(undefined);
                setInclude(false);
                setMode("all");
                setIds([]);
                setValues({});
                setOverride(undefined);
                setNotesOn(true);
                setAsking(undefined);
                setPicking(false);
                loadedDraft.current = undefined;
                setActiveDraftId(undefined);
                setActiveDraftName("新任务");
                setLastFlow("通用");
                setStageId(undefined);
                setInvalidField(undefined);
                setDetail(undefined);
                setRecovered(false);
                setDraftName("");
                zen.clearSelection();
              }
              done();
            })
          }
          view={(nextIds) => {
            // 结果页也可能由设置中的拖入操作打开。先结束已完成的导入，再走同一套离开确认。
            transferTools.close();
            const run = () => {
              setSettings(undefined);
              if (nextIds?.length) useComboFromSearch(nextIds);
              else {
                setOnlineActive(false);
                setPage("提示词库");
              }
            };
            if (leaveSettings.current)
              leaveSettings.current({
                label: nextIds?.length
                  ? "放弃并前往工作台"
                  : "放弃并查看提示词库",
                run,
              });
            else run();
          }}
        />
      )}
      {combo && (
        <OrderedPromptEditor
          kind="combo"
          initial={combo}
          prompts={workspace.prompts}
          save={saveCombo}
          close={() => setCombo(undefined)}
          busy={busy}
        />
      )}
      {saveRequest && (
        <PromptDiffDialog
          data={data}
          request={saveRequest}
          active={ids}
          busy={busy}
          close={() => setSaveRequest(undefined)}
          save={(plan) => saveOnline(saveRequest, plan, saveRequest.afterSave)}
        />
      )}
      {managing && (
        <OrderedPromptEditor
          kind="shortcuts"
          initial={{ ids: data.shortcutIds }}
          prompts={data.prompts}
          close={() => setManaging(false)}
          save={(shortcutIds) =>
            void commit({ ...data, shortcutIds }, () => {
              setManaging(false);
              toast.success("已更新快捷追问");
            })
          }
          busy={busy}
        />
      )}
      {asking && (
        <ShortcutDialog
          prompt={asking}
          list={zenStale ? undefined : zen.data}
          context={values}
          items={
            zenStale
              ? []
              : allTickets.filter(
                  (t) =>
                    !t.warning &&
                    (!issueKind(asking) || issueKind(asking) === t.kind),
                )
          }
          busy={busy}
          close={() => {
            setFillFocus(undefined);
            setAsking(undefined);
          }}
          copy={(text, remote) =>
            copy(
              asking.name,
              text,
              undefined,
              () => {
                setAsking(undefined);
                setFillFocus(undefined);
                returnFocus(fillFocus);
              },
              remote,
              asking.id,
            )
          }
        />
      )}
      {confirm && !invalidConfirm && (
        <Modal
          title={confirm.title}
          locked={busy}
          close={() => setConfirm(undefined)}
        >
          <p className="muted mb-5 break-words whitespace-pre-wrap scroll max-h-[50vh]">
            {confirm.detail}
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setConfirm(undefined)}
            >
              取消
            </button>
            <button
              className={confirm.stash ? "btn danger" : "btn inverse"}
              disabled={busy}
              onClick={confirm.run}
            >
              {confirm.action}
            </button>
            {confirm.stash && (
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => void saveCurrent(true, activeDraftName)}
              >
                暂存并新建
              </button>
            )}
          </div>
        </Modal>
      )}
      {detail && !invalidDetail && (
        <Modal
          title={detail.id ? "历史正文" : "复制失败，请手动选择正文"}
          wide
          close={() => setDetail(undefined)}
        >
          <div className="scroll">
            <Preview
              text={detail.text}
              passive={!!detail.id || detail.passive}
            />
          </div>
          <button
            className="btn primary self-end mt-4"
            disabled={busy}
            onClick={() =>
              detail.remote && detail.source !== zen.data
                ? toast.info("列表已更新，请返回重新核实")
                : copy(
                    detail.name,
                    detail.text,
                    detail.draft,
                    detail.onCopied,
                    detail.remote,
                    detail.sourceId,
                    detail.promptIds,
                    detail.id ? true : detail.passive,
                    detail.localPaths,
                    !!detail.catalog,
                  )
            }
          >
            <Copy />
            复制
          </button>
        </Modal>
      )}
      {duplicateSelection && (
        <Modal
          title="检查相同提示词"
          close={() => setDuplicateSelection(undefined)}
        >
          <p className="muted mb-4">
            已有提示词「{duplicateSelection.prompt.name}
            」与选中文字正文完全相同。可打开已有内容，或仍然创建独立
            {duplicateSelection.shortcut ? "追问" : "提示词"}。
          </p>
          <div className="buttons">
            <button
              className="btn"
              onClick={() => setDuplicateSelection(undefined)}
            >
              取消
            </button>
            {duplicateSelection.shortcut &&
              !data.shortcutIds.includes(duplicateSelection.prompt.id) && (
                <button
                  className="btn"
                  onClick={() => {
                    toggleShortcut(duplicateSelection.prompt);
                    setDuplicateSelection(undefined);
                  }}
                >
                  加入现有快捷追问
                </button>
              )}
            <button
              className="btn"
              onClick={() => {
                setEditor(duplicateSelection.prompt);
                setCreatingShortcut(duplicateSelection.shortcut);
                setDuplicateSelection(undefined);
              }}
            >
              打开已有提示词
            </button>
            <button
              className="btn primary"
              onClick={() => {
                setEditor({
                  id: "",
                  name: "",
                  category: initialCategory(
                    duplicateSelection.shortcut ? "复核" : "规范",
                  ),
                  body: duplicateSelection.text,
                  star: false,
                });
                setCreatingShortcut(duplicateSelection.shortcut);
                setDuplicateSelection(undefined);
              }}
            >
              仍然新建
            </button>
          </div>
        </Modal>
      )}
      {appendConflict && (
        <Modal
          title="组合主提示词与当前选择不同"
          close={() => setAppendConflict(undefined)}
        >
          <p className="muted mb-4">
            可以只追加该组合中兼容的附加片段，也可以改为使用整个组合。当前输入、工单和说明会保留。
          </p>
          <div className="buttons">
            <button
              className="btn"
              onClick={() => setAppendConflict(undefined)}
            >
              取消
            </button>
            <button
              className="btn"
              onClick={() => {
                const incoming = appendConflict;
                setAppendConflict(undefined);
                appendPromptGroup(incoming, true);
              }}
            >
              只追加兼容约束
            </button>
            <button
              className="btn primary"
              onClick={() => {
                const incoming = appendConflict;
                setAppendConflict(undefined);
                useComboFromSearch(incoming);
              }}
            >
              使用整个组合
            </button>
          </div>
        </Modal>
      )}
      {draftDialog && (
        <Modal
          title="工作台草稿"
          wide
          locked={busy}
          close={() =>
            draftName !== activeDraftName
              ? setDiscardName(true)
              : setDraftDialog(false)
          }
        >
          <p className="muted mb-3">
            当前草稿「{activeDraftName}」可原地保存，另有 8 个暂存位。
            {data.persistDrafts
              ? "本机保留最后一次成功保存的版本，可能包含路径和工单信息。"
              : "仅本次会话有效，退出后不保留。"}
          </p>
          <div className="mb-3">
            <FieldLabel htmlFor="draft-name" required>
              暂存名称
            </FieldLabel>
            <input
              id="draft-name"
              disabled={busy}
              aria-required="true"
              className="field mt-2 w-full"
              value={draftName}
              maxLength={80}
              placeholder="例如：任务 #123 的复核"
              onChange={(event) => setDraftName(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2 mb-4">
            <HoverTip
              content={draftBlock || "更新最近保存的版本，继续编辑当前工作台"}
            >
              <button
                className="btn primary"
                disabled={!!draftBlock}
                onClick={() => void saveCurrent(false)}
              >
                保存当前草稿
              </button>
            </HoverTip>
            <HoverTip content={draftBlock || "放入暂存列表并开始独立任务"}>
              <button
                className="btn"
                disabled={!!draftBlock}
                onClick={() => void saveCurrent(true)}
              >
                <Plus />
                暂存当前并新建空白草稿
              </button>
            </HoverTip>
          </div>
          <div className="label">
            <strong>
              已暂存 · {savedDrafts.length} / 8
              {checkpoint && !activeDraftId ? " · 含上次工作台入口" : ""}
            </strong>
            <span className="muted ml-auto">按最近暂存时间排序</span>
          </div>
          <div className="scroll draft-list">
            {[...inactiveDrafts]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((draft) => {
                const missing = [
                  ...draft.ids,
                  ...(draft.batch?.secondary ?? []),
                ].filter((id) => !restorable(draft, id));
                return (
                  <div className="draft-row" key={draft.id}>
                    <button
                      className="text-left grow min-w-0"
                      disabled={busy}
                      onClick={() => {
                        if (
                          dirtyDraft() ||
                          missing.length ||
                          draftName !== activeDraftName
                        )
                          setDraftToRestore(draft);
                        else void switchDraft(draft);
                      }}
                    >
                      <HoverTip overflowOnly content={draft.name}>
                        <strong className="block truncate">{draft.name}</strong>
                      </HoverTip>
                      <span className="muted text-caption truncate block">
                        {draft.ids.length} 个提示词 ·{" "}
                        {(draft.batch?.items.length ?? 0) +
                          (draft.batch?.references?.length ?? 0)}{" "}
                        条关联工单 ·{" "}
                        {new Date(draft.updatedAt).toLocaleString("zh-CN")}
                        {missing.length ? " · 部分提示词已不存在" : ""}
                      </span>
                    </button>
                    <IconButton
                      title={"删除草稿「" + draft.name + "」"}
                      onClick={() => setDraftToDelete(draft)}
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                );
              })}
            {!inactiveDrafts.length && <p className="empty">还没有暂存草稿</p>}
          </div>
          <div className="buttons mt-4">
            <button
              className="btn primary"
              onClick={() =>
                draftName !== activeDraftName
                  ? setDiscardName(true)
                  : setDraftDialog(false)
              }
            >
              完成
            </button>
          </div>
          {discardName && (
            <Modal
              title="放弃草稿名称修改？"
              close={() => setDiscardName(false)}
            >
              <div className="buttons">
                <button
                  data-initial-focus
                  className="btn"
                  onClick={() => setDiscardName(false)}
                >
                  继续编辑
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    setDiscardName(false);
                    setDraftDialog(false);
                  }}
                >
                  放弃
                </button>
              </div>
            </Modal>
          )}
          {draftToRestore && (
            <Modal
              locked={busy}
              title={
                partialDraft ? "部分提示词已不存在" : "先暂存当前内容再切换？"
              }
              close={() => setDraftToRestore(undefined)}
            >
              <p className="muted mb-4">
                {dirtyDraft() && "将先暂存当前工作台，再"}打开「
                {draftToRestore.name}」。
                {partialDraft &&
                  "有 " +
                    partialDraft.missing.size +
                    " 条提示词已删除。缺失的主提示词不会由片段替代，未套用的片段和手填内容可在恢复后查看。"}
              </p>
              <div className="buttons">
                <button
                  className="btn"
                  data-initial-focus
                  onClick={() => setDraftToRestore(undefined)}
                >
                  取消
                </button>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    void switchDraft(
                      draftToRestore,
                      draftName.trim() || activeDraftName,
                    )
                  }
                >
                  {partialDraft ? "恢复可用内容" : "暂存并切换"}
                </button>
              </div>
            </Modal>
          )}
          {draftToDelete && (
            <Modal
              locked={busy}
              title="删除暂存草稿？"
              close={() => setDraftToDelete(undefined)}
            >
              <p className="muted mb-4">
                将删除「{draftToDelete.name}
                」中的提示词选择、变量、工单和说明。此操作不会更改禅道缓存或提示词库。
              </p>
              <div className="buttons">
                <button
                  className="btn"
                  data-initial-focus
                  onClick={() => setDraftToDelete(undefined)}
                >
                  取消
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    void saveDraftList(
                      savedDrafts.filter(
                        (item) => item.id !== draftToDelete.id,
                      ),
                      checkpoint?.id === draftToDelete.id
                        ? undefined
                        : checkpoint,
                    ).then((saved) => {
                      if (saved) setDraftToDelete(undefined);
                    });
                  }}
                >
                  删除草稿
                </button>
              </div>
            </Modal>
          )}
        </Modal>
      )}
      {recovered && recovery && (
        <Modal title="已恢复可用内容" close={() => setRecovered(false)}>
          <div className="scroll">
            <p className="muted">
              未恢复 {recovery.missing.size}{" "}
              条已删除的提示词。原保存版本保留至下次保存。请先取回需要的手填内容，再重新选择主提示词。
            </p>
            {recovery.held.map((id) => {
              const item =
                directory.localById.get(id) ??
                checkpoint?.snapshots?.find((p) => p.id === id);
              return (
                item && (
                  <details key={id} className="break-words my-3">
                    <summary>未套用片段 · {item.name}</summary>
                    <textarea
                      aria-label={item.name}
                      readOnly
                      className="field w-full"
                      value={item.body}
                    />
                  </details>
                )
              );
            })}
            {Object.entries(values)
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <label key={k} className="block my-3 break-words">
                  {k}
                  <textarea readOnly className="field w-full" value={v} />
                </label>
              ))}
          </div>
          <div className="buttons">
            <button
              data-initial-focus
              className="btn primary"
              onClick={() => setRecovered(false)}
            >
              继续编辑
            </button>
          </div>
        </Modal>
      )}
      {pendingClose.length > 0 && (
        <Modal title="放弃未保存的修改？" close={() => setPendingClose([])}>
          <p className="muted mb-4">
            {pendingClose.join("、")}
            尚未保存。继续退出将放弃这些修改，不保存口令或令牌。
            {protectClose.current() && "下一步将确认工作台草稿。"}
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setPendingClose([])}
            >
              取消关闭
            </button>
            <button
              className="btn danger"
              disabled={busy || online.busy || zen.connecting}
              onClick={() => {
                setPendingClose([]);
                if (protectClose.current()) setClosePrompt(true);
                else closeAfterDecision();
              }}
            >
              放弃修改并继续
            </button>
          </div>
        </Modal>
      )}
      {closePrompt && (
        <Modal
          title="工作台草稿尚未保存"
          locked={busy}
          close={() => setClosePrompt(false)}
        >
          <p className="muted mb-4">
            {!data.persistDrafts
              ? "开启本机草稿保存后，当前及暂存的 " +
                (storedDrafts.length + Number(dirtyDraft() && !activeDraftId)) +
                " 份草稿将保留在此电脑，可能包含路径、工单和业务正文。放弃会丢失本次会话内容。"
              : hasCurrentDraft()
                ? "关闭后当前工作台输入和临时预览会丢失。可保存到本机，或放弃本次工作台草稿。"
                : "当前工作台已清空。保存会更新该草稿，放弃后保留上次保存的版本。"}
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setClosePrompt(false)}
            >
              取消关闭
            </button>
            <button
              className="btn danger"
              disabled={busy}
              onClick={closeAfterDecision}
            >
              放弃并关闭
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={persistDraftsOnClose}
            >
              {data.persistDrafts ? "保存到本机并关闭" : "开启保存并关闭"}
            </button>
          </div>
        </Modal>
      )}
      {searchOpen && (
        <GlobalSearch
          create={() => create()}
          data={data}
          close={() => {
            setSearchOpen(false);
            setSearchFocus(undefined);
          }}
          copy={(name, text, prompt) =>
            copy(
              name,
              text,
              prompt ? { ids: [prompt.id], values: {} } : undefined,
              () => returnFocus(searchFocus),
              false,
              prompt?.id,
            )
          }
          fill={(prompt) => {
            setFillFocus(searchFocus);
            setAsking(prompt);
          }}
          useCombo={(incoming) => {
            setSettings(undefined);
            useComboFromSearch(incoming);
          }}
          selectedIds={ids}
          appendScope={shareScope}
          appendPrompt={(prompt) => {
            if (!available(prompt.id) || ids.includes(prompt.id)) return;
            setSettings(undefined);
            useIds(
              appendPromptIds(ids, [prompt.id]),
              ids.length
                ? `已将「${prompt.name}」追加到${shareScope}`
                : `已将「${prompt.name}」设为${shareScope}主提示词`,
            );
          }}
          appendCombo={(incoming) => {
            setSettings(undefined);
            appendPromptGroup(incoming);
          }}
        />
      )}
    </>
  );
}
