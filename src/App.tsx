/**
 * 侧栏切页保留当前组合；只将明确保存的模板、组合、偏好和成功复制的历史落盘。
 * 复制和保存共用互斥入口，避免连击时基于同一个旧版本重复提交。
 * @author ahui
 */
import { inspect, pathsIn, descriptions } from "./lib/references";
import { Sidebar, NavItem, RailMenu } from "./components/shell/Sidebar";
import { ShortcutDialog } from "./components/ShortcutDialog";
import { SortableList } from "./components/ui/sortable-list";
import { OrderedPromptEditor } from "./components/ComboEditor";
import { HelpTip } from "./components/ui/HelpTip";
import { SegmentedControl } from "./components/ui/segmented-control";
import { TextMenu } from "./components/ui/context-menu";
import { HoverTip, IconButton } from "./components/ui/HoverTip";
import { SearchInput } from "./components/ui/search-input";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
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
import { loadLibrary, saveLibrary } from "./lib/api";
import { recordCopy } from "./lib/fragmentSearch";
import { roleOf, flows, flowFor, switchStage, type Flow } from "./lib/workflow";
import {
  compose,
  categories,
  notesKey,
  linkKey,
  issueKind,
  normalizeLinks,
  removePrompt,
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
import { Composer, Preview } from "./components/Composer";
import { Editor, LibraryView } from "./components/Library";
import { Actions, FieldLabel, Modal } from "./components/ui";
import { WindowBar } from "./components/WindowBar";
import { Settings, type Tab } from "./components/settings/Settings";
import { useUpdates } from "./hooks/useUpdates";
import { QuickAccess } from "./components/zentao/QuickAccess";
import type { Apply, TicketCopy } from "./components/zentao/TicketPrompt";
import { promptsById, resolveScenario } from "./lib/scenarios";
import { Picker } from "./components/zentao/Picker";
import { useZentao } from "./hooks/useZentao";
import { useImportExport } from "./hooks/useImportExport";
import { TransferDialog } from "./components/transfer/TransferDialog";
import { GlobalSearch } from "./components/GlobalSearch";
import { validateAccelerator } from "./lib/shortcuts";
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
  remote?: boolean;
  title: string;
  detail: string;
  action: string;
  run: () => void;
};

/** 加载失败时阻止进入可写界面，避免把默认值误存为用户现有数据。 */
export function App() {
  const query = useQuery({ queryKey, queryFn: loadLibrary });
  if (query.isError)
    return (
      <div className="empty">
        <WindowBar title="Agent Tips" icon={LibraryBig} />
        提示词库无法读取，原数据已保留。
        <button className="btn" onClick={() => query.refetch()}>
          重新加载
        </button>
      </div>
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
      <Workspace {...query.data} />
    </TextMenu>
  );
}

/** 通过版本校验的快照驱动全局界面。未保存的输入仅在当前窗口有效。 */
function Workspace({
  data: raw,
  revision,
}: {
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
  const [page, setPage] = useState<Page>("快捷组合");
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
  const [lastFlow, setLastFlow] = useState<Flow>("通用");
  const [searchFocus, setSearchFocus] = useState<number>();
  const [fillFocus, setFillFocus] = useState<number>();
  const [searchOpen, setSearchOpen] = useState(false);
  // Windows 注册和注销是异步的。同一快捷键快速关开时，旧请求必须先释放自己的注册。
  const shortcutQueue = useRef(Promise.resolve());
  const [shortcutStatus, setShortcutStatus] = useState<
    "off" | "registering" | "active" | "failed" | "unavailable"
  >("off");
  const [savedDrafts, setSavedDrafts] = useState<WorkspaceDraft[]>(() =>
    data.persistDrafts ? data.workspaceDrafts : [],
  );
  const [activeDraftId, setActiveDraftId] = useState<string>();
  const [activeDraftName, setActiveDraftName] = useState("当前草稿");
  const [draftDialog, setDraftDialog] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftToRestore, setDraftToRestore] = useState<WorkspaceDraft>();
  const [draftToDelete, setDraftToDelete] = useState<WorkspaceDraft>();
  const [duplicateSelection, setDuplicateSelection] = useState<{
    prompt: Prompt;
    text: string;
    shortcut: boolean;
  }>();
  const [appendConflict, setAppendConflict] = useState<string[]>();
  const [closePrompt, setClosePrompt] = useState(false);
  const allowClose = useRef(false);
  const role = (id: string) => roleOf(data.prompts.find((p) => p.id === id));
  const stage = (r: string) =>
    data.prompts.find((p) => p.id === r) ??
    data.prompts.find((p) => roleOf(p) === r);
  const currentFlow = flowFor(role(ids[0]), lastFlow);
  const available = (id: string) => data.prompts.some((p) => p.id === id);
  const starters = (Object.keys(flows) as Flow[]).filter((key) =>
    flows[key].some(([id]) => id !== "commit" && !!stage(id)),
  );
  const flow = starters.includes(currentFlow)
    ? currentFlow
    : (starters[0] ?? currentFlow);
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
  const updates = useUpdates();
  const [picking, setPicking] = useState(false);
  const [override, setOverride] = useState<{
    base: string;
    text: string;
    fromBatch: boolean;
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
    if (data.persistDrafts) setSavedDrafts(data.workspaceDrafts);
  }, [data.persistDrafts, data.workspaceDrafts]);

  useEffect(() => {
    const openSearch = (event: Event) => {
      setSearchFocus(
        (event as CustomEvent<number | undefined>).detail ?? undefined,
      );
      setSearchOpen(true);
    };
    const saveSelection = (event: Event) => {
      const detail = (event as CustomEvent<{ text: string; shortcut: boolean }>)
        .detail;
      if (!detail?.text?.trim()) return;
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
          category: detail.shortcut ? "复核" : "规范",
          body: detail.text,
          star: false,
        });
        if (/https?:\/\/|[A-Za-z]:\\|\\\\[^\\]+\\/.test(detail.text))
          toast.info("正文可能包含工单链接或本机路径，请保存前检查敏感内容");
      }
    };
    window.addEventListener("agent-tips:open-search", openSearch);
    window.addEventListener("agent-tips:save-selection", saveSelection);
    return () => {
      window.removeEventListener("agent-tips:open-search", openSearch);
      window.removeEventListener("agent-tips:save-selection", saveSelection);
    };
  }, [data.prompts]);

  useEffect(() => {
    if (!data.globalSearch.enabled) {
      setShortcutStatus("off");
      return;
    }
    if (!isTauri()) {
      setShortcutStatus("unavailable");
      return;
    }
    let disposed = false;
    const accelerator = data.globalSearch.accelerator.trim();
    const invalid = validateAccelerator(accelerator);
    if (invalid) {
      setShortcutStatus("failed");
      toast.error(invalid);
      return;
    }
    let opening = false;
    let registered = false;
    setShortcutStatus("registering");
    shortcutQueue.current = shortcutQueue.current
      .then(async () => {
        if (disposed) return;
        await register(accelerator, (event) => {
          if (
            event.state !== "Pressed" ||
            disposed ||
            opening ||
            lock.current ||
            document.querySelector(
              '[role="dialog"],[role="menu"],[role="listbox"]',
            ) ||
            (document.hasFocus() &&
              document.activeElement?.matches(
                "input,textarea,[contenteditable=true]",
              ))
          )
            return;
          opening = true;
          const currentWindow = getCurrentWindow();
          // 后台 WebView 可能保留上一次输入焦点。只限制前台编辑，不阻止从其他应用唤起。
          void (async () => {
            const generation = await invoke<number | null>(
              "capture_search_focus",
            ).catch(() => null);
            if (disposed) return;
            await currentWindow.unminimize();
            await currentWindow.show();
            await currentWindow
              .setFocus()
              .catch(() =>
                toast.info("搜索已打开，若窗口未置前请使用应用内搜索入口"),
              );
            if (
              !disposed &&
              !document.querySelector(
                '[role="dialog"],[role="menu"],[role="listbox"]',
              )
            )
              window.dispatchEvent(
                new CustomEvent("agent-tips:open-search", {
                  detail: generation,
                }),
              );
          })()
            .catch(() => {
              if (!disposed)
                toast.error("无法显示搜索窗口，请使用应用内搜索入口");
            })
            .finally(() => {
              opening = false;
            });
        });
        registered = true;
        if (!disposed) setShortcutStatus("active");
      })
      .catch((error) => {
        if (!disposed) {
          setShortcutStatus("failed");
          toast.error(
            "全局快捷键注册失败，应用内搜索仍可使用 · " +
              (typeof error === "string" ? error : "该快捷键可能已被占用"),
          );
        }
      });
    return () => {
      disposed = true;
      // 即使注册晚于卸载完成，也在下一次注册前清理。注册失败的组合不属于本次操作。
      shortcutQueue.current = shortcutQueue.current
        .then(async () => {
          if (registered) await unregister(accelerator);
        })
        .catch(() => {
          toast.error("系统未能注销原快捷键，请重启应用后重试");
        });
    };
  }, [data.globalSearch.enabled, data.globalSearch.accelerator]);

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
    batch: batch ? { ...batch, linksOnly: false } : undefined,
    mode,
    include,
    notesOn,
    lastFlow,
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
  const saveDraftList = async (drafts: WorkspaceDraft[]) => {
    if (!data.persistDrafts) {
      setSavedDrafts(drafts);
      return true;
    }
    return commit({ ...data, workspaceDrafts: drafts }, () => {
      setSavedDrafts(drafts);
    });
  };
  const restoreDraft = (draft: WorkspaceDraft) => {
    const missing = [...draft.ids, ...(draft.batch?.secondary ?? [])].filter(
      (id) => !available(id),
    );
    if (missing.length) {
      toast.error(
        "草稿引用的提示词已删除，请先检查提示词库 · " + missing.length + " 项",
      );
      return;
    }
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
    setIds(draft.ids);
    setBatch(restoredBatch);
    setMode(draft.mode);
    setInclude(draft.include);
    setNotesOn(draft.notesOn);
    setLastFlow(draft.lastFlow);
    setValues(restoredValues);
    setOverride(restoredOverride);
    imported.current = sameAccount
      ? new Map(Object.entries(draft.imported))
      : new Map();
    setActiveDraftId(draft.id);
    setActiveDraftName(draft.name);
    setDraftDialog(false);
    setDraftToRestore(undefined);
    setPage("快捷组合");
  };
  const storeCurrentAndStart = async () => {
    const name = draftName.trim();
    if (!name) {
      document.getElementById("draft-name")?.focus();
      return toast.error("请为暂存草稿填写名称");
    }
    if (!hasCurrentDraft()) return toast.info("当前没有需要暂存的工作台内容");
    if (
      savedDrafts.length >= 8 &&
      !savedDrafts.some((draft) => draft.id === activeDraftId)
    )
      return toast.error("最多暂存 8 个草稿，请先删除一个再继续");
    const current = captureDraft(name);
    const drafts = [
      ...savedDrafts.filter((draft) => draft.id !== current.id),
      current,
    ];
    if (!(await saveDraftList(drafts))) return;
    baseline.current = [];
    setIds([]);
    setBatch(undefined);
    setMode("all");
    setInclude(false);
    setNotesOn(true);
    setValues({});
    imported.current.clear();
    setOverride(undefined);
    setLastFlow("通用");
    setActiveDraftId(undefined);
    setActiveDraftName("新任务");
    setDraftDialog(false);
    setDraftName("");
    toast.success("已暂存并开始空白草稿");
  };
  const switchDraft = async (
    draft: WorkspaceDraft,
    outgoingName = activeDraftName,
  ): Promise<void> => {
    const missing = [...draft.ids, ...(draft.batch?.secondary ?? [])].filter(
      (id) => !available(id),
    );
    if (missing.length) {
      toast.error("草稿引用的提示词已删除，请先检查提示词库");
      return;
    }
    const currentMissing = hasCurrentDraft();
    if (
      currentMissing &&
      savedDrafts.length >= 8 &&
      !savedDrafts.some((item) => item.id === draft.id)
    ) {
      toast.error("暂存列表已滿，先删除一份草稿或清理当前内容");
      return;
    }
    const staged = currentMissing
      ? [...savedDrafts, captureDraft(outgoingName)]
      : savedDrafts;
    const next = staged.filter((item) => item.id !== draft.id);
    if (currentMissing || data.persistDrafts) {
      if (!(await saveDraftList(next))) return;
    } else setSavedDrafts(next);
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
  const persistDraftsOnClose = () => {
    const list = hasCurrentDraft()
      ? [
          ...savedDrafts.filter((draft) => draft.id !== activeDraftId),
          captureDraft(),
        ]
      : savedDrafts;
    if (list.length > 8) {
      toast.error("最多暂存 8 个草稿，请先删除一份再关闭窗口");
      return;
    }
    void commit({ ...data, persistDrafts: true, workspaceDrafts: list }, () => {
      setSavedDrafts(list);
      closeAfterDecision();
    });
  };
  // 监听器只注册一次。每次按键重新订阅会在旧订阅释放、新订阅生效之间漏掉关闭请求。
  // Tauri 在请求未被阻止时调用 destroy，主窗口需同时具备 close 和 destroy 权限。
  const protectClose = useRef(false);
  useLayoutEffect(() => {
    protectClose.current =
      hasCurrentDraft() || (!data.persistDrafts && savedDrafts.length > 0);
  });
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let closeRequest: ReturnType<
      ReturnType<typeof getCurrentWindow>["onCloseRequested"]
    >;
    try {
      const currentWindow = getCurrentWindow();
      if (typeof currentWindow.onCloseRequested !== "function") return;
      closeRequest = currentWindow.onCloseRequested((event) => {
        if (allowClose.current) {
          allowClose.current = false;
          return;
        }
        if (lock.current) {
          event.preventDefault();
          toast.info("正在处理，请稍后关闭窗口");
          return;
        }
        if (protectClose.current) {
          event.preventDefault();
          setClosePrompt(true);
        }
      });
    } catch {
      // 浏览器内有些测试桩会模拟 IPC，却没有注册真实窗口对象。
      return;
    }
    let unlisten: (() => void) | undefined;
    void closeRequest
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch(() => {
        if (!cancelled) toast.error("关闭保护未能启用，请先暂存草稿再退出");
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  // 认证后异步读首屏，未授权、未启用或尚未主动恢复登录时不发请求。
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
      remote?: boolean;
      source?: typeof zen.data;
    }
  >();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const transferLock = useRef(false);
  const transferTools = useImportExport(data, busy || transferBusy);
  const runTransfer = (action: () => Promise<void>) => {
    if (transferLock.current || busy) return;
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
  const chosen = promptsById(data.prompts, ids);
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
        promptsById(data.prompts, mainIds),
        input,
        batch!,
        data.prompts,
        mode,
      )
    : local;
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
  const history = data.history.filter((h) =>
    (h.name + " " + h.text).toLowerCase().includes(search.trim().toLowerCase()),
  );

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  // 先确认系统剪贴板写入成功，再记录历史。二者不能原子提交，存储失败要区分提示。
  const commit = async (
    next: Library,
    done?: () => void,
    entry?: Library["history"][number],
    acceptedReferences = false,
    remote = false,
  ): Promise<boolean> => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    let copied = false;
    try {
      if (entry) {
        // 在真正复制时重新核实引用，覆盖编辑期间文件删除或移动的情况。
        if (!acceptedReferences) {
          const paths = pathsIn(entry.text);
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
            if (reason) {
              if (remote && !stillCurrent()) {
                toast.error("工单状态已更新，请重新核实后复制");
                return false;
              }
              setConfirm({
                remote,
                title: "部分文件引用需要检查",
                detail: reason + "\n可取消并重新关联，或按当前路径原样复制。",
                action: "仍然复制",
                run: () => {
                  setConfirm(undefined);
                  void commit(next, done, entry, true, remote);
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
        await navigator.clipboard.writeText(entry.text);
        copied = true;
        // 重试成功就关闭手动复制窗口，原历史详情仍可继续查看。
        setDetail((old) => (old?.id === "" ? undefined : old));
      }
      if (next !== data) {
        const saved = await saveLibrary(revision, next);
        client.setQueryData(queryKey, saved);
      }
      done?.();
      if (copied) toast.success("已复制「" + entry!.name + "」到剪贴板");
      return true;
    } catch (err) {
      if (entry && !copied) {
        toast.error("复制失败，请检查剪贴板权限或手动选择预览文字");
        // 保存原快照供重试，防止因重建正文丢失可继续编辑的字段或写入不同的内容。
        if (!remote || stillCurrent())
          setDetail({
            ...entry,
            id: "",
            onCopied: done,
            remote,
            source: remote ? zen.data : undefined,
          });
      } else {
        if (copied) done?.();
        toast.error(
          (copied ? "已复制，历史保存失败。" : "保存失败。") +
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
    };
    const next = data.remember
      ? {
          ...data,
          history: recordCopy(data.history, entry),
        }
      : data;
    void commit(next, done, entry, false, remote);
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
      toast.error(result.errors[0] ?? "请填写" + result.missing.join("、"));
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
              values: Object.fromEntries(
                Object.entries(values).filter(([k]) => used.has(k)),
              ),
            },
        usedTickets.length ? () => zen.rememberUsed(usedTickets) : undefined,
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
      );
    };
    if (stale || result.conflict || (usingBatch && mixed && mode === "all"))
      setConfirm({
        remote: remotePreview,
        title: "确认复制当前预览？",
        detail: stale
          ? "输入已变化，临时编辑的预览未同步。可取消后重新生成。"
          : result.conflict
            ? "组合同时包含仅分析和修改要求，请核实。"
            : "将同时复制任务和 Bug 两组内容，可切换分组单独复制。",
        action: "复制预览",
        run: perform,
      });
    else perform();
  };
  // 单条、批量与工作台共用生成器和成功回调。直接复制只用面板本次明确填写的内容。
  const copyTickets: TicketCopy = (name, text, items, done) =>
    copy(
      name,
      text,
      undefined,
      () => {
        zen.rememberUsed(items);
        done?.();
      },
      true,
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
      zen.rememberUsed(additions);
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
    const target = promptsById(data.prompts, requested);
    const immediate = renderBatch(
      target,
      { [notesKey]: supplement },
      incoming,
      data.prompts,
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
      promptsById(data.prompts, primary),
      nextValues,
      next,
      data.prompts,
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
      setLastFlow(flowFor(role(primary[0]), flow));
      setPage("快捷组合");
      zen.rememberUsed(incoming.items);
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
    setSettings("禅道连接");
  };
  const picker = (
    <Picker
      zen={zen}
      data={data}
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
        !(
          target.closest(".workspace") &&
          (e.key === "Enter" || e.key.toLowerCase() === "k")
        )
      )
        return;
      if (e.key === "Enter" && page === "快捷组合") {
        e.preventDefault();
        copyResult();
      }
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const useIds = (next: string[]) => {
    setLastFlow(flowFor(role(next[0]), flow));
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
  const appendPromptGroup = (incoming: string[], constraintsOnly = false) => {
    const current = ids;
    if (!incoming.length) return toast.info("组合没有可追加的片段");
    const currentPrimary = data.prompts.find(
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
      if (current.length === 0) {
        setLastFlow(flowFor(role(next[0]), flow));
        setInclude(false);
      }
      if (mode === "bug" && mixed)
        setBatch((old) => old && { ...old, secondary: next });
      else setIds(next);
      setPage("快捷组合");
      toast.success(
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
    const templates = promptsById(data.prompts, next);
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
        ? "将继续使用手动填写的禅道链接，请核实对应任务。"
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
      setLastFlow(flowFor(role(next[0]), flow));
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
    if (invalidField?.name === key && value.trim()) setInvalidField(undefined);
    setValues((old) => ({ ...old, [key]: value }));
  };
  // 历史文本可原样重拷；继续编辑必须保留所有原引用，不能静默漏掉已删约束。
  const resume = (draft: NonNullable<Library["history"][number]["draft"]>) => {
    if (!draft.ids.every(available)) {
      toast.error("部分提示词已删除，请直接复制历史原文");
      return;
    }
    const restore = () => {
      detach();
      zen.clearSelection();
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
      setIds(draft.ids);
      setLastFlow(flowFor(role(draft.ids[0]), "通用"));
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
        detail: "将替换当前填写内容，并使用提示词库中的最新版本。",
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
        ? "复核"
        : (categories.find((c) => c === libraryFilter) ?? "需求"),
      star: !shortcut && libraryFilter === "收藏",
    });
  };
  const closeEditor = () => {
    setCreatingShortcut(false);
    setEditor(undefined);
  };
  const promptReferences = (prompt: Prompt) => {
    const positions = [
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
    const duplicate = strategy === "duplicate";
    const updated = {
      ...p,
      ...(duplicate ? { source: undefined, role: roleOf(p) } : {}),
      id: duplicate || !p.id ? crypto.randomUUID() : p.id,
    };
    const old = !duplicate
      ? data.prompts.find((item) => item.id === p.id)
      : undefined;
    const prompts = old
      ? data.prompts.map((item) => (item.id === old.id ? updated : item))
      : [updated, ...data.prompts];
    const changed = old && JSON.stringify(old) !== JSON.stringify(updated);
    const previousPrompts = changed
      ? [
          ...data.previousPrompts.filter((item) => item.prompt.id !== old.id),
          { prompt: old, savedAt: Date.now() },
        ].slice(-1000)
      : data.previousPrompts;
    const shortcutIds = setShortcut(data.shortcutIds, updated.id, pinned);
    void commit({ ...data, prompts, shortcutIds, previousPrompts }, () => {
      closeEditor();
      toast.success(
        duplicate
          ? "已另存为独立提示词"
          : creatingShortcut && pinned
            ? "已保存快捷追问"
            : "已保存提示词",
      );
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
  /** 只在撤销确实完成后关闭对应通知，避免失败时失去重试入口。 */
  const toastWithUndo = (message: string, undo: () => Promise<boolean>) => {
    let toastId: string | number;
    toastId = toast(message, {
      duration: 8000,
      action: {
        label: "撤销",
        onClick: () => {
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
    const next = removePrompt(data, p.id);
    const count = data.combos.filter((c) => c.ids.includes(p.id)).length;
    const selectionBefore = [...mainIds];
    const selectionAfter = mainIds.filter((id) => id !== p.id);
    const secondaryBefore = [...(batch?.secondary ?? [])];
    const secondaryAfter = secondaryBefore.filter((id) => id !== p.id);
    const ticketLinks = batch?.items
      .map((ticket) => identity(ticket.link))
      .join("\0");
    setConfirm({
      title: "删除「" + p.name + "」？",
      detail:
        (mainIds.includes(p.id) || batch?.secondary.includes(p.id)
          ? "也将从工作台当前组合移除。"
          : "") +
        (data.shortcutIds.includes(p.id) ? "同时移出快捷追问。" : "") +
        "从 " +
        count +
        " 个组合中移除，空组合将被删除。复制历史保持不变。" +
        ruleNotice(next),
      action: "删除",
      run: () => {
        const remaining = mainIds.filter((id) => id !== p.id);
        void commit(next, () => {
          setConfirm(undefined);
          setIds(remaining);
          if (ids[0] === p.id) {
            setInclude(false);
            setNotesOn(true);
          }
          setBatch(
            (old) =>
              old && {
                ...old,
                secondary: old.secondary.filter((id) => id !== p.id),
              },
          );
          toastWithUndo("已删除提示词「" + p.name + "」", () =>
            restoreLatest("prompt", data, p.id, () => {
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
  const clear = (fresh: boolean) =>
    setConfirm({
      title: fresh ? "新建空白草稿？" : "清空本次填写的内容？",
      detail: fresh
        ? "清除当前选择、填写内容和临时预览。"
        : "清空手动填写的变量、说明和临时预览。保留提示词、关联工单、单项说明和面板勾选。",
      action: "清空",
      run: () => {
        if (!fresh) resetInput(true);
        else {
          baseline.current = [];
          imported.current.clear();
          setValues({});
          setOverride(undefined);
          detach();
          zen.clearSelection();
          setNotesOn(true);
          setIds([]);
          setLastFlow("通用");
        }
        setConfirm(undefined);
      },
    });
  const clearHistory = () =>
    setConfirm({
      title: "清空复制历史？",
      detail:
        "删除本机全部历史记录并重置片段使用次数和最近使用列表，提示词库和组合不受影响。",
      action: "清空",
      run: () =>
        void commit({ ...data, history: [] }, () => setConfirm(undefined)),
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
        offset={{ bottom: !settings && page === "快捷组合" ? 88 : 20 }}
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
          tab={settings}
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
                  onClick={() => setSettings("通用")}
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
                <button
                  className="nav flex-1"
                  onClick={() => setSettings("通用")}
                >
                  <Settings2 />
                  设置{updates.release?.newer && <i className="new-dot" />}
                </button>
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
              <IconButton
                title="管理常用组合"
                onClick={() => setManageCombos(true)}
              >
                <ListOrdered />
              </IconButton>
              <IconButton className="icon" title="新建组合" onClick={newCombo}>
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
                          setCombo({ ...c, id: "", name, star: false });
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
              <HelpTip title="怎样自定义快捷追问">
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
                  <button
                    className="btn draft-trigger"
                    onClick={() => {
                      setDraftName(activeDraftName);
                      setDraftDialog(true);
                    }}
                  >
                    <Layers />
                    <span className="truncate">草稿 · {activeDraftName}</span>
                    {savedDrafts.length > 0 && (
                      <span className="badge">{savedDrafts.length}</span>
                    )}
                  </button>
                  <button className="btn" onClick={() => clear(true)}>
                    <Plus />
                    新建草稿
                  </button>
                  <HoverTip content="保存组合 · Ctrl + S">
                    <button
                      className="btn"
                      aria-keyshortcuts="Control+S"
                      onClick={openSaveCombo}
                      disabled={!ids.length || busy}
                    >
                      <BookmarkPlus />
                      保存组合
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
              {page === "提示词库" && (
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
                <button className="btn" onClick={() => setSettings("禅道连接")}>
                  连接设置
                </button>
              )}
              <button className="btn" onClick={() => setSearchOpen(true)}>
                <Search />
                搜索
              </button>
            </WindowBar>
            {page === "我的禅道" && picker}
            {page === "快捷组合" && starters.length > 0 && (
              <div className="workflow">
                <Select
                  label="任务类型"
                  value={flow}
                  options={starters.map((key) => [
                    key,
                    key === "需求"
                      ? "禅道需求"
                      : key === "Bug"
                        ? "禅道 Bug"
                        : key === "通用"
                          ? "通用"
                          : "说明文档",
                  ])}
                  onChange={(value) => {
                    const target = flows[value as Flow].find(
                      ([id]) => !!stage(id),
                    );
                    if (target) useIds(switchStage(ids, stage(target[0])!.id));
                  }}
                />
                <SegmentedControl
                  label="使用阶段"
                  value={role(ids[0])}
                  items={flows[flow]
                    .filter(([id]) => !!stage(id))
                    .map(([value, label]) => ({ value, label }))}
                  onValueChange={(id) =>
                    useIds(switchStage(ids, stage(id)!.id))
                  }
                />
                <HelpTip title="怎样切换使用阶段">
                  切换阶段只替换主提示词，附加片段和已填写的内容都会保留。开始独立任务时选择「新建草稿」。
                </HelpTip>
              </div>
            )}
            {page === "快捷组合" && (
              <Composer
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
                editing={!!override}
                stale={!!stale}
                updatePreview={(text) => {
                  if (text === undefined) resetInput(false);
                  else
                    setOverride({
                      text,
                      base: override?.base ?? result.text,
                      fromBatch: usingBatch || !!override?.fromBatch,
                    });
                }}
                clearExtras={clearExtras}
                edit={setEditor}
                copy={copyResult}
                busy={busy}
              />
            )}
            {page === "提示词库" && (
              <LibraryView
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
            )}
            {page === "复制历史" && (
              <div className="page">
                <SearchInput
                  className="mb-4"
                  placeholder="搜索提示词、禅道编号或正文"
                  value={search}
                  onChange={setSearch}
                />
                <div className="scroll grow">
                  {history.map((h) => (
                    <div className="record" key={h.id}>
                      <Clock3 className="muted" />
                      <button
                        className="text-left min-w-0 grow"
                        onClick={() => setDetail(h)}
                      >
                        <strong className="block truncate">{h.name}</strong>
                        <span className="muted block truncate mt-1">
                          {h.text}
                        </span>
                      </button>
                      <span className="muted text-caption shrink-0">
                        {new Date(h.time).toLocaleString("zh-CN")}
                      </span>
                      {h.draft && (
                        <IconButton
                          title="继续编辑"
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
                          )
                        }
                      >
                        <Copy />
                      </IconButton>
                      <IconButton
                        className="icon"
                        title="删除记录"
                        onClick={() =>
                          commit({
                            ...data,
                            history: data.history.filter(
                              (old) => old.id !== h.id,
                            ),
                          })
                        }
                      >
                        <Trash2 />
                      </IconButton>
                    </div>
                  ))}
                  {!history.length && (
                    <div className="empty">
                      {search
                        ? "没有匹配记录"
                        : data.remember
                          ? "复制成功的提示词会保留在这里"
                          : "已关闭历史记录"}
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>
        </div>
      )}
      {manageCombos && (
        <Modal title="管理常用组合" close={() => setManageCombos(false)}>
          <p className="muted text-caption mb-3">
            收藏置顶。拖动手柄或按空格后用上下键调整同组顺序，松开或再次按空格保存。
          </p>
          <div className="scroll">
            <SortableList
              items={data.combos}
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
                  <button
                    className="truncate grow text-left"
                    onClick={() => setCombo(c)}
                  >
                    {c.name}
                  </button>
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
            {!data.combos.length && <p className="empty">还没有常用组合</p>}
          </div>
          <div className="buttons mt-3">
            <button className="btn" onClick={newCombo}>
              <Plus />
              新建组合
            </button>
            <button
              className="btn primary"
              onClick={() => setManageCombos(false)}
            >
              完成
            </button>
          </div>
        </Modal>
      )}
      {editor && (
        <Editor
          initial={editor}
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
          data={data}
          transfer={transferTools.transfer}
          busy={busy || transferBusy}
          run={runTransfer}
          close={transferTools.close}
          revision={revision}
          active={ids}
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
              category: "规范",
              body,
              star: false,
            });
            transferTools.close();
          }}
          save={(next, restore, done) => {
            void commit(next, () => {
              if (restore) {
                imported.current.clear();
                setBatch(undefined);
                setInclude(false);
                setMode("all");
                setIds([]);
                setValues({});
                setOverride(undefined);
                setNotesOn(true);
                setAsking(undefined);
                setPicking(false);
                setActiveDraftId(undefined);
                setActiveDraftName("新任务");
                zen.clearSelection();
              }
              done();
            });
          }}
          view={(nextIds) => {
            setSettings(undefined);
            setPage("快捷组合");
            if (nextIds?.length) useComboFromSearch(nextIds);
          }}
        />
      )}
      {combo && (
        <OrderedPromptEditor
          kind="combo"
          initial={combo}
          prompts={data.prompts}
          save={saveCombo}
          close={() => setCombo(undefined)}
          busy={busy}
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
      {confirm && (
        <Modal title={confirm.title} close={() => setConfirm(undefined)}>
          <p className="muted mb-5 break-words whitespace-pre-wrap">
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
              className="btn inverse"
              disabled={busy}
              onClick={confirm.run}
            >
              {confirm.action}
            </button>
          </div>
        </Modal>
      )}
      {detail && (
        <Modal
          title={detail.id ? "历史正文" : "复制失败，请手动选择正文"}
          wide
          close={() => setDetail(undefined)}
        >
          <div className="scroll">
            <Preview text={detail.text} />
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
                  category: duplicateSelection.shortcut ? "复核" : "规范",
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
        <Modal title="工作台草稿" wide close={() => setDraftDialog(false)}>
          <p className="muted mb-3">
            当前草稿「{activeDraftName}」不会自动写入提示词库。暂存最多保留 8
            份，不影响禅道待办列表和面板勾选。
          </p>
          <div className="mb-3">
            <FieldLabel htmlFor="draft-name" required>
              暂存名称
            </FieldLabel>
            <input
              id="draft-name"
              aria-required="true"
              className="field mt-2 w-full"
              value={draftName}
              maxLength={80}
              placeholder="例如：任务 #123 的复核"
              onChange={(event) => setDraftName(event.target.value)}
            />
          </div>
          <button
            className="btn mb-4"
            disabled={!hasCurrentDraft()}
            onClick={storeCurrentAndStart}
          >
            <Plus />
            暂存当前并新建空白草稿
          </button>
          <div className="label">
            <strong>已暂存 · {savedDrafts.length} / 8</strong>
            <span className="muted ml-auto">按最近暂存时间排序</span>
          </div>
          <div className="scroll draft-list">
            {[...savedDrafts]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((draft) => {
                const missing = [
                  ...draft.ids,
                  ...(draft.batch?.secondary ?? []),
                ].filter((id) => !available(id));
                return (
                  <div className="draft-row" key={draft.id}>
                    <button
                      className="text-left grow min-w-0"
                      disabled={!!missing.length}
                      onClick={() => {
                        if (hasCurrentDraft()) setDraftToRestore(draft);
                        else void switchDraft(draft);
                      }}
                    >
                      <strong className="block truncate">{draft.name}</strong>
                      <span className="muted text-caption truncate block">
                        {draft.ids.length} 个提示词 ·{" "}
                        {(draft.batch?.items.length ?? 0) +
                          (draft.batch?.references?.length ?? 0)}{" "}
                        条关联工单 ·{" "}
                        {new Date(draft.updatedAt).toLocaleString("zh-CN")}
                        {missing.length ? " · 引用已删除提示词，无法恢复" : ""}
                      </span>
                    </button>
                    <button
                      className="icon"
                      aria-label={"删除草稿「" + draft.name + "」"}
                      onClick={() => setDraftToDelete(draft)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                );
              })}
            {!savedDrafts.length && <p className="empty">还没有暂存草稿</p>}
          </div>
          <div className="buttons mt-4">
            <button
              className="btn primary"
              onClick={() => setDraftDialog(false)}
            >
              完成
            </button>
          </div>
          {draftToRestore && (
            <Modal
              title="先暂存当前内容再切换？"
              close={() => setDraftToRestore(undefined)}
            >
              <p className="muted mb-4">
                将以「{draftName.trim() || activeDraftName}
                」保存当前工作台，再打开「{draftToRestore.name}
                」。如果暂存列表已满，需要先删除一份。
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
                  onClick={() => {
                    const target = draftToRestore;
                    setActiveDraftName(draftName.trim() || activeDraftName);
                    setDraftToRestore(undefined);
                    switchDraft(target, draftName.trim() || activeDraftName);
                  }}
                >
                  暂存并切换
                </button>
              </div>
            </Modal>
          )}
          {draftToDelete && (
            <Modal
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
      {closePrompt && (
        <Modal title="工作台草稿尚未保存" close={() => setClosePrompt(false)}>
          <p className="muted mb-4">
            {hasCurrentDraft()
              ? "关闭后当前工作台输入和临时预览会丢失。可保存到本机，或放弃本次工作台草稿。"
              : "关闭后本次会话暂存的草稿会丢失。"}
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
              保存到本机并关闭
            </button>
          </div>
        </Modal>
      )}
      <GlobalSearch
        key={String(searchOpen)}
        data={data}
        open={searchOpen}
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
        useCombo={useComboFromSearch}
        selectedIds={ids}
        appendScope={shareScope}
        appendPrompt={(prompt) => {
          if (!available(prompt.id) || ids.includes(prompt.id)) return;
          useIds(appendPromptIds(ids, [prompt.id]));
          toast.success(
            ids.length
              ? `已将「${prompt.name}」追加到${shareScope}`
              : `已将「${prompt.name}」设为${shareScope}主提示词`,
          );
        }}
        appendCombo={(incoming) => appendPromptGroup(incoming)}
      />
    </>
  );
}
