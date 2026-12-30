/**
 * 工作区仅管理当前草稿的显示和交互。模板内容、历史、用户偏好统一由上层提交。
 * @author ahui
 */
import { useListFocus } from "../hooks/useRowAnchor";
import { Checkbox } from "./ui/checkbox";
import { MaterialButton, ReferenceList, ReferenceLink } from "./References";
import { createPortal } from "react-dom";
import { references, replaceReference } from "../lib/references";
import { roleOf } from "../lib/workflow";
import { FragmentPicker, type FragmentView } from "./FragmentPicker";
import { PromptFields } from "./PromptFields";
import { useReferences, useReferenceSnapshot } from "../hooks/useReferences";
import { SegmentedControl } from "./ui/segmented-control";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { HelpTip } from "./ui/HelpTip";
import { excerpt } from "../lib/fragmentSearch";
import { Highlight, SearchInput } from "./ui/search-input";
import { focusFieldError, revealItem } from "./ui/scroll";
import {
  readPosition,
  restoreReading,
  showCaret,
  type ReadingPosition,
} from "./ui/preview-position";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  FileText,
  Maximize2,
  Pencil,
  RefreshCw,
  X,
  Layers3,
  ListMinus,
} from "lucide-react";
import {
  compose,
  materialIssue,
  type PreviewIssue,
  validUrl,
  linkKey,
  notesKey,
  matches,
  type Library,
  type Prompt,
  type PreviewSourceSegment,
} from "../lib/prompts";
import { Glyph, Modal } from "./ui";
import { rowLabels } from "./ui/row-labels";
import { SortableList } from "./ui/sortable-list";
import { reorderIds } from "../lib/order";

import { TaskContext, type ContextProps } from "./zentao/TaskContext";
import {
  needsTicketReview,
  type Kind,
  type indexMaterials,
} from "../lib/zentao";
/** 只移动到能修复首错的入口，不代替用户切组。混合组的 Bug 主项需先通过原分组控件进入。 */
export function focusCopyIssue(issue: PreviewIssue, mode: Kind | "all") {
  const panel = document.querySelector(".workspace");
  if (!panel || panel.closest("[hidden]")) return;
  const target =
    issue.target === "field"
      ? document.getElementById("v-" + issue.field)
      : issue.target === "tickets"
        ? panel.querySelector<HTMLElement>(
            ".task-context [aria-expanded], .task-context [data-open-tickets]",
          )
        : issue.group === "bug" && mode !== "bug"
          ? panel.querySelector<HTMLElement>(
              '.preview .segments button[data-value="bug"]:not(:disabled)',
            )
          : undefined;
  const control = target ?? panel.querySelector<HTMLElement>(".field.picker");
  // 错误定位包含标题和就地修复按钮。短窗不足一整组时优先保证实际控件可见。
  focusFieldError(control, control?.closest(".group-field") ?? null);
}
/** 临时页面记忆只属于当前工作台，对应主项或任务变化时由上层整体释放，不进入草稿、历史或分享包。 */
export interface WorkspaceView {
  fragments: FragmentView;
  position?: {
    work: number;
    builder: number;
    selected: number;
    preview: number;
    text: string;
    editing: boolean;
    selection?: [number, number, "forward" | "backward" | "none"];
  };
}

interface Props {
  memory?: WorkspaceView;
  clear: () => void;
  clearExtras: () => void;
  openZen?: () => void;
  context?: ContextProps;
  notesOn: boolean;
  toggleNotes?: (next: boolean) => void;
  mode: Kind | "all";
  setMode: (mode: Kind | "all") => void;
  mixed: boolean;
  editing: boolean;
  /** 上层保留手改前的保护标记，同时能解析仅存在于草稿的临时模板。 */
  passive?: boolean;
  /** 与手改正文分开，避免每个输入事件再次写入自动生成的工单。 */
  editableText: string;
  /** 工单已失权时暂时撤下包含远端信息的结果，保留本机原始填写，核实前也不能展开或编辑旧正文。 */
  protectedPreview?: boolean;
  ticketTail: { text: string; segments: PreviewSourceSegment[] };
  stale: boolean;
  updatePreview: (text?: string) => void;
  organization?: Library["organization"];
  prompts: Prompt[];
  history: Library["history"];
  star: (prompt: Prompt) => void | Promise<boolean>;
  chosen: Prompt[];
  select: (ids: string[]) => void;
  append?: (prompt: Prompt) => void;
  appendPlan?: (
    ids: string[],
    combo: boolean,
  ) => { blocked: string; versions?: number };
  scope?: string;
  values: Record<string, string>;
  projectMaterials?: ReturnType<typeof indexMaterials>;
  setField: (key: string, value: string, fromSource?: boolean) => void;
  invalidField?: string;
  result: ReturnType<typeof compose>;
  edit: (p: Prompt, path?: string) => void;
  issue?: PreviewIssue;
  copyFeedback?: ReactNode;
  listBusy?: boolean;
  copyBlock?: BlockCopy;
  copy: (leavePreview?: (focus: () => void) => void) => void;
  busy: boolean;
}

/**
 * 按实际输出判断整段正文是否只能作为纯文本处理。混合工单中左栏只展示一组，
 * 另一组也可能含在线片段。仅切换到本地分组时不应禁用用户主动维护的文件引用。
 * @param segments 当前分组实际生成的来源区间，无模板 ID 的分隔符和工单标题不参与判断。
 * @param prompts 本次生成可用的模板，包含本地副本和临时模板。
 * @returns 命中在线内容、已解除关联的受保护副本或无法核实的模板时返回 true。
 */
export function isPassivePreview(
  segments: readonly PreviewSourceSegment[],
  prompts: readonly Prompt[],
): boolean {
  const ids = new Set<string>();
  for (const segment of segments) {
    if (segment.promptId) ids.add(segment.promptId);
  }
  if (!ids.size) return false;
  for (const prompt of prompts) {
    if (!ids.delete(prompt.id)) continue;
    if (prompt.online || prompt.passive) return true;
    if (!ids.size) return false;
  }
  // 来源缺失时无法证明内容由用户自行填写，不向引用检查队列传递正文。
  return true;
}

/** 单段沿用所在页面的复制、权限和历史规则。传给资料检查的区间以片段首字符为零点。 */
type BlockCopy = (block: {
  name: string;
  text: string;
  /** 独立说明和工单组没有模板来源，不能计入任一提示词的使用记录。 */
  promptId?: string;
  segments: PreviewSourceSegment[];
}) => void;

/**
 * 只渲染生成器提供的来源范围。每个模板、独立说明和独立工单组各用一块淡色背景，装饰不写入可复制正文。
 * @param text 最终纯文本，始终是复制、统计和历史记录使用的原始正文。
 * @param segments 生成过程中记录的 UTF-16 来源区间，手改部分不提供区间，自动追加的工单仍保留来源。
 * @param passive 来自在线目录的正文只显示文本，不发起本机路径探测或生成可点击链接。
 * @param copyBlock 仅有可靠来源且支持分段的场景提供，复制当前生成结果，不带展示标题。
 * @param blockHint 非空时阻止分段写入，例如工单待核实或提交中。
 * @param statusTarget 工作台提供的固定提示位置，其他预览在正文前显示同一操作。
 * @param referenceActions 按真实来源提供修改入口，只读预览和在线正文不参与修改。
 * @param highlightedIds 需要短暂强调的提示词 ID，不会触发自动滚动。
 */
export function Preview({
  text,
  segments = [],
  copyBlock,
  blockHint,
  statusTarget,
  referenceActions,
  highlightedIds,
  passive = false,
}: {
  passive?: boolean;
  text: string;
  segments?: PreviewSourceSegment[];
  copyBlock?: BlockCopy;
  blockHint?: string;
  highlightedIds?: ReadonlySet<string>;
  statusTarget?: HTMLElement | null;
  referenceActions?: (
    source: PreviewSourceSegment | undefined,
    path: string,
  ) => Pick<
    React.ComponentProps<typeof ReferenceLink>,
    "replace" | "editSource" | "context" | "sourceKey"
  >;
}) {
  // 模板可能把路径紧贴在“资料：”后。逐段识别可保留变量的完整边界，
  // 也不会把远端前后缀拼入路径。受保护的正文只着色，绝不加入本地检查队列。
  const paths = segments.length
    ? segments.flatMap((segment) => {
        if (
          !["variable", "input", "ticket-note", "prompt", "extra"].includes(
            segment.kind,
          )
        )
          return [];
        return references(text.slice(segment.start, segment.end)).map(
          ({ path, start, end }) => ({
            path,
            start: start + segment.start,
            end: end + segment.start,
          }),
        );
      })
    : references(text);
  const files = useReferences(passive ? "" : paths.map((file) => file.path));
  const invalid = files.paths.filter((path) =>
    ["missing", "denied", "unsupported"].includes(files.states.get(path) ?? ""),
  );
  // 重新检查成功会卸载错误行及其按钮。仅在该按钮仍持有焦点、正文没有变化时，
  // 将键盘交还本次核实的第一处问题路径。用户已转去填写、换页或取消时不抢回。
  const previewBody = useRef<HTMLDivElement>(null);
  const checking = useRef<{
    button: HTMLButtonElement;
    path: string;
    text: string;
  }>();
  useLayoutEffect(() => {
    const request = checking.current;
    if (!request || files.pending) return;
    checking.current = undefined;
    if (
      request.button.isConnected ||
      request.text !== text ||
      document.activeElement !== document.body ||
      previewBody.current?.closest('[hidden],[inert],[aria-hidden="true"]')
    )
      return;
    const target = Array.from(
      previewBody.current?.querySelectorAll<HTMLButtonElement>(
        "button.inline-reference",
      ) ?? [],
    ).find((link) => link.textContent === request.path);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [files.pending, files.error, files.states, text]);
  // 两个有序区间流依次消费。保留所有原始字符（包括空行和缩进），不向正文插入标签或占位空格。
  // 文件名可含花括号，按实际路径区间一次渲染为可定位链接，不在中途拆断路径。
  let fileIndex = 0,
    sourceIndex = 0,
    offset = 0;
  const content: ReactNode[] = [];
  let previousSection: string | undefined;
  let sourceBlock:
    | {
        promptId?: string;
        promptIndex?: number;
        standalone?: PreviewSourceSegment["standalone"];
        caption?: string;
        missingField?: string;
        start: number;
        label: string;
        end: number;
        highlighted: boolean;
        nodes: ReactNode[];
      }
    | undefined;
  /** 将同一来源组的连续区间收进淡色容器，变量、工单和路径不会拆分背景。 */
  const flushSourceBlock = () => {
    if (!sourceBlock) return;
    const { start, end, label, promptId, missingField } = sourceBlock;
    const hint = blockHint || (missingField && "请先填写本段的" + missingField);
    content.push(
      <div
        className={
          "preview-source-block " +
          (sourceBlock.standalone
            ? "preview-" + sourceBlock.standalone + "-block"
            : sourceBlock.promptIndex === 0
              ? "preview-primary-block"
              : "preview-extra-block") +
          (sourceBlock.highlighted ? " preview-highlight" : "")
        }
        data-extra-index={
          sourceBlock.promptIndex
            ? (sourceBlock.promptIndex - 1) % 6
            : undefined
        }
        data-source-start={sourceBlock.start}
        tabIndex={sourceBlock.promptId ? -1 : undefined}
        data-prompt-index={sourceBlock.promptIndex}
        data-prompt-id={sourceBlock.promptId}
        data-source-label={sourceBlock.caption}
        role="group"
        aria-label={sourceBlock.label}
        data-trailing-break={
          sourceBlock.end < text.length && text[sourceBlock.end - 1] === "\n"
            ? ""
            : undefined
        }
        key={
          sourceBlock.standalone
            ? sourceBlock.standalone + "-" + sourceBlock.start
            : "prompt-" + sourceBlock.promptId + "-" + sourceBlock.promptIndex
        }
      >
        {copyBlock && (
          <IconButton
            className="icon preview-copy"
            title="仅复制这一段"
            aria-label={"复制本段 · " + label}
            disabled={!!hint}
            disabledHint={hint}
            onKeyDown={(event) => {
              // 与整体复制快捷键分开，按住回车或空格不能连续提交。
              if (event.repeat && (event.key === "Enter" || event.key === " "))
                event.preventDefault();
            }}
            onClick={() => {
              // 仅在点击时截取本段。重复正文、相同变量、路径和多组工单均按真实区间处理。
              copyBlock({
                name: label,
                promptId,
                text: text.slice(start, end),
                segments: segments
                  .filter((s) => s.start >= start && s.end <= end)
                  .map((s) => ({
                    ...s,
                    start: s.start - start,
                    end: s.end - start,
                  })),
              });
            }}
          >
            <Copy />
          </IconButton>
        )}
        {sourceBlock.nodes}
      </div>,
    );
    sourceBlock = undefined;
  };
  const appendNode = (
    node: ReactNode,
    source: PreviewSourceSegment | undefined,
    key: number,
  ) => {
    // 模板内的变量和工单随模板着色。独立来源由生成器明确标出，不伪造提示词 ID，
    // 避免将工单计入使用次数、片段定位或短暂高亮。
    const promptIndex = source?.promptIndex;
    const hasPromptBlock =
      !!source?.promptId && promptIndex !== undefined && promptIndex >= 0;
    if (source && (hasPromptBlock || source.standalone)) {
      if (
        !sourceBlock ||
        sourceBlock.standalone !== source.standalone ||
        sourceBlock.promptId !== source.promptId ||
        sourceBlock.promptIndex !== promptIndex
      ) {
        flushSourceBlock();
        sourceBlock = {
          promptId: source.promptId,
          promptIndex,
          standalone: source.standalone,
          start: key,
          missingField: source.missingField,
          // 独立说明与左侧可编辑字段同名，读屏需要明确区分预览和输入。
          label:
            source.standalone === "input"
              ? source.label + "预览"
              : (source.section ?? source.label),
          caption: source.standalone
            ? source.section
            : (source.section ?? source.label),
          end: offset,
          highlighted:
            !!source.promptId && !!highlightedIds?.has(source.promptId),
          nodes: [],
        };
      }
      sourceBlock.end = offset;
      // 区间可能渲染成链接或 Tooltip，以原始偏移作为稳定标识，避免动态内容更新时复用错误节点。
      sourceBlock.nodes.push(<Fragment key={key}>{node}</Fragment>);
      return;
    }
    flushSourceBlock();
    content.push(<span key={key}>{node}</span>);
  };
  while (offset < text.length) {
    while (segments[sourceIndex]?.end <= offset) sourceIndex++;
    const next = segments[sourceIndex];
    const source = next?.start <= offset ? next : undefined;
    const file = paths[fileIndex];
    const start = offset;
    let node: ReactNode;
    if (file?.start === start) {
      fileIndex++;
      offset = file.end;
      node = passive ? (
        <span className="preview-link">{file.path}</span>
      ) : (
        <ReferenceLink
          inline
          path={file.path}
          {...referenceActions?.(source, file.path)}
          state={files.states.get(file.path) ?? "unknown"}
          failed={!!files.error}
          limited={files.limited}
          refresh={files.refresh}
        />
      );
    } else {
      offset = Math.min(
        file?.start ?? text.length,
        source?.end ?? next?.start ?? text.length,
        text.length,
      );
      node = text.slice(start, offset);
    }
    if (!source || source.kind === "separator") {
      appendNode(node, source, start);
      continue;
    }
    const section = source.section ?? source.label;
    const heading =
      section !== previousSection && (source.section || source.kind === "input")
        ? section
        : undefined;
    previousSection = section;
    // 来源装饰仅保留语义属性和悬停说明，颜色统一由所属来源组的整块容器承载。
    const chunk = (
      <span
        className={
          "preview-source source-" +
          source.kind +
          (file?.start === start
            ? " source-path"
            : source.kind === "ticket-link" ||
                (source.kind === "variable" &&
                  validUrl(text.slice(start, offset)))
              ? " preview-link"
              : "")
        }
        data-prompt-id={source.promptId}
        data-source-label={
          (source.promptIndex ?? 0) > 0 || source.kind === "variable"
            ? undefined
            : heading
        }
        key={start}
      >
        {node}
      </span>
    );
    appendNode(
      source.label !== heading &&
        file?.start !== start &&
        !["prompt", "extra", "variable"].includes(source.kind) ? (
        <HoverTip content={source.label} delay={250}>
          {chunk}
        </HoverTip>
      ) : (
        chunk
      ),
      source,
      start,
    );
  }
  flushSourceBlock();
  // 将反馈和重试放在同一处，检查进出忙碌状态时不重建正文或改变其滚动位置。
  const warning =
    files.error ||
    (invalid.length ? `有 ${invalid.length} 处本地引用不可用` : "");
  const status = warning && (
    <div
      role="status"
      className="danger flex items-center justify-end gap-1 min-w-0 text-caption"
    >
      <HoverTip content={warning} overflowOnly>
        <span className="truncate">{warning}</span>
      </HoverTip>
      <IconButton
        title="重新检查"
        disabled={files.limited}
        disabledHint={files.error}
        aria-busy={files.pending}
        onClick={(event) => {
          if (document.activeElement === event.currentTarget)
            checking.current = {
              button: event.currentTarget,
              path: invalid[0] ?? files.paths[0],
              text,
            };
          files.refresh();
        }}
      >
        <RefreshCw className={files.pending ? "animate-spin" : undefined} />
      </IconButton>
    </div>
  );
  return (
    <>
      {statusTarget ? createPortal(status, statusTarget) : status}
      <div
        className="preview-text"
        ref={previewBody}
        onCopy={(e) => {
          const selection = window.getSelection();
          if (!selection?.rangeCount || selection.isCollapsed) return;
          const range = selection.getRangeAt(0);
          if (!e.currentTarget.contains(range.commonAncestorContainer)) return;
          // 浏览器的富文本复制会附带颜色和链接，限定在正文选区内只写入精确的文本节点。
          e.preventDefault();
          e.clipboardData.setData("text/plain", range.toString());
        }}
      >
        {content}
      </div>
    </>
  );
}

/** 同一提示词既可作为主提示词，也可以在其他场景中作为附加段落。 */
export function Composer({
  memory,
  prompts,
  organization,
  history,
  star,
  chosen,
  select,
  append,
  appendPlan,
  scope,
  values,
  projectMaterials,
  setField,
  invalidField,
  result,
  edit,
  copy,
  copyBlock,
  issue,
  copyFeedback,
  listBusy,
  busy,
  clear,
  openZen,
  context,
  notesOn,
  toggleNotes,
  mode,
  setMode,
  mixed,
  editing,
  passive,
  editableText,
  protectedPreview,
  ticketTail,
  stale,
  updatePreview,
  clearExtras,
}: Props) {
  const [primary, ...extras] = chosen;
  const editArea = useRef<HTMLTextAreaElement>(null);
  const passivePreview =
    passive ??
    (isPassivePreview(result.segments, prompts) ||
      (editing && chosen.some((p) => !!p.online || !!p.passive)));
  const fallbackRole = (
    {
      develop: "general",
      fix: "generalFix",
      regression: "generalReview",
      review: "generalReview",
      sample: "generalReview",
      taskReview: "generalReview",
      bugReview: "generalReview",
      analysis: "generalDoc",
      bugAnalysis: "diagnose",
    } as Record<string, string>
  )[roleOf(primary) ?? ""];
  const fallback = prompts.find(
    (p) => fallbackRole && roleOf(p) === fallbackRole,
  )?.id;
  const hasLinks = result.fields.includes(linkKey);
  const [picker, setPicker] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState(0);
  const mainResults = useRef<HTMLDivElement>(null);
  const mainCandidates = picker
    ? prompts.filter((p) => matches(p, search))
    : [];
  const candidateName = rowLabels(mainCandidates);
  const currentIndex = Math.min(cursor, mainCandidates.length - 1);
  const candidate = mainCandidates[currentIndex];
  const [searchFocused, setSearchFocused] = useState(false);
  useLayoutEffect(() => {
    const list = mainResults.current;
    const row = list?.children[currentIndex];
    if (list && row && searchFocused) revealItem(list, row);
  }, [currentIndex, search, searchFocused, candidate?.id]);
  const work = useRef<HTMLDivElement>(null);
  const builder = useRef<HTMLElement>(null);
  const fragmentInput = useRef<HTMLInputElement>(null);
  const selectedList = useRef<HTMLDivElement>(null);
  const returnTo = useListFocus();
  const previewScroll = useRef<HTMLDivElement>(null);
  const previousIds = useRef(new Set(chosen.map((prompt) => prompt.id)));
  const highlightTimer = useRef<number>();
  const located = useRef<{ target: HTMLElement; text: string }>();
  const editingAt = useRef<number>();
  const reading = useRef<{ position: ReadingPosition; text: string }>();
  // 仅在离开本页时记录位置。编辑开始时，保存旧容器的 cleanup 不得把阅读状态写回新文本框。
  const currentText = useRef(result.text);
  useLayoutEffect(() => {
    currentText.current = result.text;
  }, [result.text]);
  // React 可能先卸载上方的流程栏，导致双栏在卸载前短暂变高、滚动上限被截短。
  // 记录用户实际看到的偏移，只在卸载读数确实被新上限裁掉时使用。弱引用不保留已卸载节点。
  const lastScroll = useRef(new WeakMap<HTMLElement, number>());
  const savedTop = (el: HTMLElement | null) => {
    if (!el) return 0;
    const top = lastScroll.current.get(el);
    return top !== undefined &&
      top > el.scrollHeight - el.clientHeight &&
      el.scrollTop >= el.scrollHeight - el.clientHeight - 1
      ? top
      : el.scrollTop;
  };
  useLayoutEffect(() => {
    const workspace = work.current,
      panel = builder.current;
    if (!workspace || !panel) return;
    const saved = memory?.position;
    const area = editArea.current,
      preview = area ?? previewScroll.current;
    if (saved && memory) {
      memory.position = undefined;
      workspace.scrollTop = saved.work;
      panel.scrollTop = saved.builder;
      if (selectedList.current) selectedList.current.scrollTop = saved.selected;
      if (
        saved.text === currentText.current &&
        saved.editing === editing &&
        preview
      ) {
        if (area && saved.selection) area.setSelectionRange(...saved.selection);
        preview.scrollTop = saved.preview;
      }
    }
    if (area && editingAt.current !== undefined) {
      const caret = editingAt.current;
      editingAt.current = undefined;
      area.focus({ preventScroll: true });
      showCaret(area, caret);
      revealItem(workspace, area);
    }
    return () => {
      if (!memory) return;
      memory.position = {
        work: savedTop(workspace),
        builder: savedTop(panel),
        selected: savedTop(selectedList.current),
        preview: savedTop(preview),
        text: currentText.current,
        editing,
        selection: area
          ? [area.selectionStart, area.selectionEnd, area.selectionDirection]
          : undefined,
      };
    };
  }, [editing, memory]);
  const currentPosition = () => {
    const area = editArea.current;
    if (area) {
      // 只读工单尾部不属于编辑框。文本框选区使用规范化换行，映射回实际原文的 UTF-16 偏移。
      let offset = area.selectionStart;
      if (editableText.includes("\r")) {
        offset = 0;
        for (let i = 0; i < area.selectionStart; i++) {
          if (editableText.startsWith("\r\n", offset)) offset++;
          offset++;
        }
      }
      return { offset, inset: 0 };
    }
    return previewScroll.current
      ? readPosition(
          previewScroll.current,
          result.text,
          located.current?.text === result.text
            ? located.current.target
            : undefined,
        )
      : { offset: 0, inset: 0 };
  };
  const expand = () => {
    reading.current = { position: currentPosition(), text: result.text };
    setExpanded(true);
  };
  const editCurrent = () => {
    if (editing) return updatePreview(undefined);
    const start = Math.min(editableText.length, currentPosition().offset);
    editingAt.current = editableText
      .slice(0, start)
      .replace(/\r\n?/g, "\n").length;
    updatePreview(editableText);
  };
  const [highlightedIds, setHighlightedIds] = useState<Set<string>>();
  const highlight = (ids: string[]) => {
    window.clearTimeout(highlightTimer.current);
    setHighlightedIds(new Set(ids));
    highlightTimer.current = window.setTimeout(
      () => setHighlightedIds(undefined),
      1400,
    );
  };
  const notes = useRef<HTMLTextAreaElement>(null);
  const ids = chosen.map((p) => p.id);
  useEffect(() => {
    const added = ids.filter((id) => !previousIds.current.has(id));
    previousIds.current = new Set(ids);
    if (added.length && !editing) highlight(added);
    // 追加时只在已选区域内显示最新一条，不打断外层候选列表和右侧预览的阅读位置。
    if (added.length && selectedList.current)
      selectedList.current.scrollTop = selectedList.current.scrollHeight;
  }, [chosen, editing]);
  useEffect(() => () => window.clearTimeout(highlightTimer.current), []);
  const locatePreview = (promptId: string, keyboard: boolean) => {
    const panel = previewScroll.current,
      workspace = work.current;
    if (editing || !workspace || !panel) return;
    const target = Array.from(
      panel.querySelectorAll<HTMLElement>(
        ".preview-source-block[data-prompt-id]",
      ),
    ).find((element) => element.dataset.promptId === promptId);
    if (!target) return;
    // 单栏的外层也在滚动。先使预览进入实际窗口，再对齐源段，双栏仅改右侧。
    const single = getComputedStyle(workspace).overflowY === "auto";
    if (single) revealItem(workspace, panel);
    const top = Math.max(
      workspace.getBoundingClientRect().top,
      panel.getBoundingClientRect().top,
    );
    panel.scrollTop += target.getBoundingClientRect().top - top;
    located.current = { target, text: result.text };
    if (keyboard || single) target.focus({ preventScroll: true });
    highlight([promptId]);
  };
  const generated = new Set(result.segments.map((segment) => segment.promptId));
  const pick = (p: Prompt) => {
    select([p.id, ...extras.map((e) => e.id).filter((id) => id !== p.id)]);
    setPicker(false);
  };
  const toggle = (p: Prompt) =>
    select(
      ids.includes(p.id) ? ids.filter((id) => id !== p.id) : [...ids, p.id],
    );
  // 主提示词固定在列表外，拖拽只重排附加片段并再次校验当前 ID。
  const reorderExtras = (from: string, to: string) => {
    if (!primary) return;
    const current = chosen.slice(1).map((prompt) => prompt.id);
    const next = reorderIds(current, from, to);
    if (next.some((id, index) => id !== current[index]))
      select([primary.id, ...next]);
  };
  const [statusTarget, setStatusTarget] = useState<HTMLDivElement | null>(null);
  const [expandedStatus, setExpandedStatus] = useState<HTMLDivElement | null>(
    null,
  );
  // 变量、任务说明和手改正文按字段重连，模板常量只进入其来源编辑器。不能全局替换相同路径。
  const referenceActions = (
    source: PreviewSourceSegment | undefined,
    path: string,
  ) => {
    const key = source?.kind === "input" ? notesKey : source?.field;
    if (key && values[key]) {
      const text = values[key];
      return {
        context: text,
        sourceKey: key,
        replace: (next: string) =>
          setField(key, replaceReference(text, path, next)),
      };
    }
    // 同号任务和 Bug、同路径的其他工单都不能跟着修改。失权或尚未核实时不开放写入。
    if (
      source?.ticketLink &&
      context &&
      !context.restricted &&
      !context.stale &&
      !context.refreshing
    ) {
      const ticket = context.items.find(
        (item) => item.link === source.ticketLink,
      );
      const note = ticket?.note;
      if (ticket && note && !needsTicketReview(ticket))
        return {
          context: note,
          sourceKey: JSON.stringify([context.generation, ticket.link]),
          replace: (next: string) =>
            context.change(
              context.items.map((item) =>
                item === ticket
                  ? { ...item, note: replaceReference(note, path, next) }
                  : item,
              ),
            ),
        };
    }
    if (editing && !source)
      return {
        context: editableText,
        sourceKey: "preview",
        replace: (next: string) =>
          updatePreview(replaceReference(editableText, path, next)),
      };
    if (source?.kind === "prompt" || source?.kind === "extra") {
      const template = prompts.find((p) => p.id === source.promptId);
      if (template?.body.includes(path))
        return { editSource: () => edit(template, path) };
    }
    return {};
  };
  const inspection = useReferenceSnapshot();
  const mismatch = materialIssue(result, inspection.states);
  const invalidPaths = editing
    ? []
    : result.segments.flatMap((s) =>
        s.kind === "variable" ||
        s.kind === "input" ||
        s.kind === "ticket-note" ||
        (!passivePreview && (s.kind === "prompt" || s.kind === "extra"))
          ? references(result.text.slice(s.start, s.end)).map(
              (file) => file.path,
            )
          : [],
      );
  const unavailable = new Set(
    invalidPaths.filter((path) => inspection.states.get(path) === "unknown"),
  );
  const empty = !result.text.trim();
  const disabled = busy || protectedPreview || (empty && !issue);
  useLayoutEffect(() => {
    if (protectedPreview) {
      setExpanded(false);
      located.current = undefined;
      reading.current = undefined;
    }
  }, [protectedPreview]);
  const reason =
    issue?.message ||
    mismatch?.message ||
    (empty
      ? "请输入内容或选择提示词"
      : stale
        ? "预览未同步，复制前需确认"
        : unavailable.size
          ? unavailable.size + " 处资料待确认"
          : invalidPaths.length &&
              (inspection.limit ||
                invalidPaths.some((path) => inspection.errors.has(path)))
            ? "资料未核实，复制前将重查"
            : !editing && result.conflict
              ? "分析与修改要求冲突，需确认"
              : mixed && mode === "all"
                ? "合并两组，复制前需确认"
                : "");
  // 推荐项目资料只依据套用的模板工单，或手填链接的匹配项。尾部另行追加的工单不参与映射。
  // 旧快照仍可展示，待办重验或项目变化待确认期间不能把候选路径写入字段。
  const materialStatus = context?.refreshing
    ? "checking"
    : context?.stale ||
        context?.items
          .slice(0, context.templateCount)
          .some((item) => item.warning)
      ? "unverified"
      : undefined;
  const copyButton = (
    <button
      className="btn primary copy"
      disabled={disabled}
      onClick={() => copy()}
    >
      <Copy />
      复制提示词<kbd>Ctrl + Enter</kbd>
    </button>
  );
  // 无关段落缺项不限制本段；权限、链接格式和工单状态仍由当前工作台统一把关。
  const blockHint = busy
    ? "正在处理上一项操作"
    : issue?.target === "tickets" || issue?.target === "main"
      ? issue.message
      : result.errors[0];
  const summary = (
    <HoverTip content={reason || "当前预览字符数"} overflowOnly>
      <span
        className={
          "max-w-full truncate text-caption " +
          (issue || mismatch ? "danger" : "muted")
        }
        role="status"
      >
        {reason ||
          Array.from(result.text).length.toLocaleString("zh-CN") + " 字"}
      </span>
    </HoverTip>
  );
  // 先卸载完整预览再定位字段。关闭后的下一次输入已经属于用户，不能再被延后到下一帧的回焦覆盖。
  const afterPreview = useRef<() => void>();
  useLayoutEffect(() => {
    const focus = afterPreview.current;
    afterPreview.current = undefined;
    if (!expanded) focus?.();
  }, [expanded]);
  const copyExpanded = () => {
    const owner = document.activeElement?.closest('[role="dialog"]');
    copy((focus) => {
      // 资料核实返回前可能已主动关闭并重新打开预览。原操作不能关闭新一层。
      if (owner && !owner.isConnected) return;
      afterPreview.current = focus;
      setExpanded(false);
    });
  };
  return (
    <div
      className="workspace"
      ref={work}
      onScrollCapture={(event) => {
        if (event.target instanceof HTMLElement)
          lastScroll.current.set(event.target, event.target.scrollTop);
      }}
    >
      <section className="builder scroll" ref={builder}>
        <div className="label field-heading">
          <div className="field-title">
            <span>主提示词</span>
            <HelpTip title="怎样组合多条提示词">
              第一条是主提示词，附加片段按所选顺序拼接，可拖动排序。点击已选片段的名称可定位预览。保存为常用组合只记录提示词和顺序，不包含本次填写的内容。
            </HelpTip>
          </div>
          {primary && (
            <div className="field-actions">
              <HoverTip
                content={
                  extras.length
                    ? "移除主提示词，将首个片段设为主提示词"
                    : "从本次组合移除主提示词"
                }
              >
                <button className="mini" onClick={() => select(ids.slice(1))}>
                  移除
                </button>
              </HoverTip>
              <HoverTip content="编辑当前主提示词">
                <button className="mini" onClick={() => edit(primary)}>
                  <Pencil />
                  编辑
                </button>
              </HoverTip>
            </div>
          )}
        </div>
        <button
          className="field picker"
          onClick={() => {
            setSearch("");
            setCursor(0);
            setSearchFocused(true);
            setPicker(true);
          }}
        >
          {primary && <Glyph category={primary.category} />}
          <span className="truncate flex-1 text-left">
            {primary?.name ?? "自由输入 · 可选提示词"}
          </span>
          <ChevronDown />
        </button>
        {context && <TaskContext {...context} />}
        <PromptFields
          workbench
          prefix="v-"
          result={result}
          values={values}
          projectMaterials={projectMaterials}
          ticketSource={materialStatus}
          setField={setField}
          invalidField={invalidField}
          batch={!!context?.active && !result.required.includes(linkKey)}
          openZen={openZen}
        />
        {result.missing.includes(linkKey) &&
          fallback &&
          prompts.some((p) => p.id === fallback) && (
            <button
              className="mini accent"
              onClick={() => select([fallback, ...ids.slice(1)])}
            >
              没有任务链接？切换到通用模板
            </button>
          )}
        <div className="group-field">
          <div className="label field-heading">
            <div className="field-title">
              <label htmlFor={notesOn ? "notes" : undefined}>任务说明</label>
              <HelpTip title="任务说明会添加到哪里">
                {
                  "本栏选填。收尾阶段默认不引用，勾选“本次引用说明”后纳入预览。模板里有 {{补充需求}} 时，内容填在第一次出现的位置。没有这个变量时，内容放在主提示词之后。"
                }
              </HelpTip>
              {toggleNotes && (
                <label className="field-choice text-caption muted">
                  <Checkbox
                    checked={notesOn}
                    onChange={(e) => toggleNotes(e.target.checked)}
                  />
                  本次引用说明
                </label>
              )}
            </div>
            <div className="field-actions">
              {!hasLinks && !context?.items.length && openZen && (
                <button
                  className="mini accent"
                  data-open-tickets
                  onClick={openZen}
                >
                  从禅道选择
                </button>
              )}
              <HoverTip content="清空本次填写和临时预览，保留提示词和工单关联">
                <button className="mini" onClick={clear}>
                  清空输入
                </button>
              </HoverTip>
              {notesOn && (
                <MaterialButton
                  workbench
                  area={notes}
                  value={values[notesKey] ?? ""}
                  change={(v) => setField(notesKey, v)}
                />
              )}
            </div>
          </div>
          {notesOn ? (
            <>
              <textarea
                id="notes"
                ref={notes}
                className="field"
                rows={hasLinks ? 4 : 6}
                value={values[notesKey] ?? ""}
                onChange={(e) => setField(notesKey, e.target.value)}
                placeholder={
                  hasLinks
                    ? "补充业务背景、改动范围或验收要求…"
                    : "输入需求、问题、日志、链接或文档路径…"
                }
              />
              <ReferenceList
                text={values[notesKey] ?? ""}
                change={(v) => setField(notesKey, v)}
              />
            </>
          ) : null}
        </div>
        <div className="label field-heading mt-5">
          <span className="field-title">
            <Layers3 />
            附加片段{" "}
            <small
              className="muted text-badge font-normal"
              aria-label={`已选附加片段 ${extras.length} 项`}
            >
              已选 {extras.length}
            </small>
          </span>
          <div className="field-actions" role="group" aria-label="附加片段操作">
            {!!extras.length && (
              <IconButton
                className="icon"
                title="清空附加片段"
                onClick={() => {
                  // 清空后按钮卸载，焦点交给常驻的搜索输入框。
                  fragmentInput.current?.focus({ preventScroll: true });
                  clearExtras();
                }}
              >
                <ListMinus />
              </IconButton>
            )}
          </div>
        </div>
        {extras.length > 0 && (
          <div
            ref={selectedList}
            className="order scroll"
            aria-label="已选附加片段"
          >
            <SortableList
              items={extras}
              groupBy={() => "extras"}
              move={reorderExtras}
            >
              {(prompt, index, label) => (
                <div
                  data-extra-id={prompt.id}
                  className="flex min-w-0 flex-1 items-center gap-1"
                >
                  <span className="text-badge w-5 shrink-0">{index + 1}</span>
                  <HoverTip
                    content={
                      editing
                        ? "临时编辑中，来源定位暂停"
                        : !generated.has(prompt.id)
                          ? "当前片段没有生成正文"
                          : "定位到实时预览 · " + prompt.name
                    }
                  >
                    <button
                      type="button"
                      className="preview-jump truncate flex-1 text-left"
                      aria-label={label}
                      disabled={editing || !generated.has(prompt.id)}
                      onClick={(event) =>
                        locatePreview(prompt.id, event.detail === 0)
                      }
                    >
                      {prompt.name}
                    </button>
                  </HoverTip>
                  <IconButton
                    className="icon"
                    title="从组合中移除附加片段"
                    aria-label={"移除片段 · " + label}
                    onClick={() => {
                      const neighbor = extras[index + 1] ?? extras[index - 1];
                      returnTo(
                        () =>
                          Array.from(
                            selectedList.current?.querySelectorAll<HTMLElement>(
                              "[data-extra-id]",
                            ) ?? [],
                          )
                            .find((el) => el.dataset.extraId === neighbor?.id)
                            ?.querySelector<HTMLElement>(
                              ".preview-jump:not(:disabled)",
                            ) ?? fragmentInput.current,
                      );
                      toggle(prompt);
                    }}
                  >
                    <X />
                  </IconButton>
                </div>
              )}
            </SortableList>
          </div>
        )}
        <FragmentPicker
          memory={memory?.fragments}
          organization={organization}
          prompts={prompts}
          history={history}
          chosen={chosen}
          input={fragmentInput}
          add={append ?? toggle}
          appendPlan={appendPlan}
          scope={scope}
          star={star}
          busy={listBusy ?? busy}
        />
      </section>
      <section className="preview">
        {protectedPreview ? (
          <div
            className="empty grow flex flex-col items-center justify-center gap-3"
            role="status"
          >
            <p>{issue?.message}。核实前已隐藏相关预览，填写仍保留。</p>
            {openZen && (
              <button className="btn" data-open-tickets onClick={openZen}>
                核实工单
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="preview-head">
              <Eye />
              <strong>{editing ? "临时编辑" : "实时预览"}</strong>
              <HoverTip
                content={
                  editing
                    ? "按当前输入重新生成，替换手动编辑内容"
                    : result.errors.length
                      ? "请先修正输入错误"
                      : result.missing.length
                        ? "请先填写必填项"
                        : "仅修改本次复制的正文，保留原提示词"
                }
              >
                <button
                  className="btn"
                  disabled={
                    !editing &&
                    (result.missing.length > 0 || result.errors.length > 0)
                  }
                  onClick={editCurrent}
                >
                  {editing ? "重新生成" : "编辑预览"}
                </button>
              </HoverTip>
              {/* 两类摘要各自保留完整提示，窄栏只压缩文字，重查和展开始终在同一行。 */}
              <div className="preview-status">
                {summary}
                <div className="min-w-0" ref={setStatusTarget} />
              </div>
              {editing && (
                <MaterialButton
                  area={editArea}
                  value={editableText}
                  change={updatePreview}
                />
              )}
              <IconButton className="icon" title="展开预览" onClick={expand}>
                <Maximize2 />
              </IconButton>
            </div>
            {mixed && (
              <SegmentedControl
                label="预览分组"
                className="stage-list m-2 self-start"
                value={mode}
                onValueChange={setMode}
                items={(
                  [
                    { value: "all", label: "合并" },
                    { value: "task", label: "仅任务" },
                    { value: "bug", label: "仅 Bug" },
                  ] as const
                ).map((item) => ({ ...item, disabled: editing }))}
              />
            )}
            {(stale || result.conflict || result.errors.length > 0) && (
              <div
                className={"p-3 " + (result.errors.length ? "danger" : "muted")}
              >
                {stale
                  ? "临时预览未同步。重新生成会替换手动编辑内容。"
                  : (result.errors[0] ?? "同时选择了仅分析和修改要求，请核实")}
              </div>
            )}
            {editing ? (
              <>
                <p
                  className="preview-edit-note text-caption muted"
                  role="status"
                >
                  正文为纯文本，片段定位暂不可用。重新生成会替换当前手动编辑内容。需要保留时，请先复制当前正文。
                  {ticketTail.text &&
                    "工单随正文复制，可在「关联工单」中调整。"}
                </p>
                <textarea
                  className="preview-text grow outline-none resize-none"
                  ref={editArea}
                  aria-label="临时编辑预览"
                  value={editableText}
                  onChange={(e) => updatePreview(e.target.value)}
                />
                {ticketTail.text && (
                  <div
                    className="scroll ticket-tail"
                    role="group"
                    aria-label="随正文复制的关联工单"
                  >
                    <Preview
                      {...ticketTail}
                      copyBlock={copyBlock}
                      blockHint={blockHint}
                      passive={passivePreview}
                      statusTarget={statusTarget}
                      referenceActions={referenceActions}
                    />
                  </div>
                )}
              </>
            ) : (
              <div
                className="scroll grow"
                key={primary?.id}
                ref={previewScroll}
              >
                {result.text ? (
                  <Preview
                    text={result.text}
                    segments={result.segments}
                    passive={passivePreview}
                    statusTarget={statusTarget}
                    referenceActions={referenceActions}
                    copyBlock={copyBlock}
                    blockHint={blockHint}
                    highlightedIds={highlightedIds}
                  />
                ) : (
                  <div className="empty">
                    <FileText className="mx-auto mb-3" />
                    输入内容或选择提示词
                  </div>
                )}
              </div>
            )}
          </>
        )}
        <div className="copy-foot">
          {!expanded && copyFeedback}
          {copyButton}
        </div>
      </section>
      {picker && (
        <Modal title="选择主提示词" close={() => setPicker(false)}>
          <div
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            className="shrink-0"
          >
            <SearchInput
              autoFocus
              placeholder="搜索名称、分类或正文"
              value={search}
              onChange={(v) => {
                setCursor(0);
                setSearch(v);
              }}
              onKeyDown={(e) => {
                if (
                  !candidate ||
                  !searchFocused ||
                  e.defaultPrevented ||
                  e.shiftKey ||
                  e.ctrlKey ||
                  e.altKey ||
                  e.metaKey
                )
                  return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setCursor(
                    (currentIndex +
                      (e.key === "ArrowUp" ? -1 : 1) +
                      mainCandidates.length) %
                      mainCandidates.length,
                  );
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.repeat) return;
                  const list = mainResults.current,
                    row = list?.children[currentIndex];
                  if (!row || !list || !row.classList.contains("active"))
                    return;
                  // 鼠标已滚走时首次回车仅重新显露活动行，不能替换看不见的主项。
                  const rect = row.getBoundingClientRect(),
                    view = list.getBoundingClientRect();
                  if (
                    rect.top < view.top - 1 ||
                    rect.bottom > view.bottom + 1
                  ) {
                    revealItem(list, row);
                    return;
                  }
                  pick(candidate);
                }
              }}
            />
            <span className="sr-only" role="status">
              {candidate && searchFocused
                ? `共 ${mainCandidates.length} 项，第 ${currentIndex + 1} 项，${candidate.name}，${candidate.category}，上下键选择，回车使用${candidate.id === primary?.id ? "，当前主项" : extras.some((p) => p.id === candidate.id) ? "，将移到主项" : ""}`
                : ""}
            </span>
          </div>
          <div className="scroll pick-list" ref={mainResults}>
            {mainCandidates.map((p, i) => {
              // 只解释名称与分类之外的正文命中，未检索和纯标题命中保持原行高。
              const known = (p.name + " " + p.category).toLowerCase();
              const bodyQuery = search
                .toLowerCase()
                .trim()
                .split(/\s+/)
                .filter((word) => !known.includes(word))
                .join(" ");
              return (
                <button
                  aria-label={candidateName(p) + " " + p.category}
                  className={
                    "option" +
                    (searchFocused && i === currentIndex ? " active" : "")
                  }
                  key={p.id}
                  onClick={() => pick(p)}
                >
                  <Glyph category={p.category} />
                  <span className="flex min-w-0 flex-col text-left">
                    <span className="truncate">
                      <Highlight text={p.name} query={search} />
                    </span>
                    {bodyQuery && (
                      <span className="truncate muted text-caption">
                        <Highlight
                          text={excerpt(p.body, bodyQuery)}
                          query={bodyQuery}
                        />
                      </span>
                    )}
                  </span>
                  {p.id === primary?.id && <Check className="accent" />}
                  <span className="ml-auto shrink-0 muted text-caption">
                    {p.category}
                  </span>
                </button>
              );
            })}
            {!candidate && (
              <div className="empty" role="status">
                没有匹配的提示词
              </div>
            )}
          </div>
        </Modal>
      )}
      {expanded && !protectedPreview && (
        <Modal
          wide
          title="完整预览"
          close={() => setExpanded(false)}
          onCopyShortcut={() => {
            if (!disabled) copyExpanded();
          }}
        >
          <div ref={setExpandedStatus} />
          <div
            className="scroll grow"
            tabIndex={0}
            ref={(node) => {
              // Portal 实际挂载后再测量，并且只执行一次。文件检查回包不能把用户拉回展开时的位置。
              if (!node || !reading.current) return;
              const saved = reading.current;
              reading.current = undefined;
              if (saved.text === result.text)
                restoreReading(node, result.text, saved.position);
            }}
          >
            <Preview
              text={result.text}
              segments={result.segments}
              passive={passivePreview}
              statusTarget={expandedStatus}
              referenceActions={referenceActions}
              copyBlock={copyBlock}
              blockHint={blockHint}
              highlightedIds={highlightedIds}
            />
          </div>
          {copyFeedback}
          {/* 与其他预览共用固定操作区，长问题只截断摘要，反馈避让和键盘焦点均按真实页脚测量。 */}
          <div className="buttons">
            <span className="min-w-0 flex flex-1">{summary}</span>
            <button
              className="btn primary"
              disabled={disabled}
              onClick={copyExpanded}
            >
              <Copy />
              复制提示词
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
