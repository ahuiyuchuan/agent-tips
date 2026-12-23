/**
 * 工作区仅管理当前草稿的显示和交互。模板内容、历史、用户偏好统一由上层提交。
 * @author ahui
 */
import { Checkbox } from "./ui/checkbox";
import { MaterialButton, ReferenceList, ReferenceLink } from "./References";
import { references } from "../lib/references";
import { roleOf } from "../lib/workflow";
import { FragmentPicker } from "./FragmentPicker";
import { PromptFields } from "./PromptFields";
import { useReferences } from "../hooks/useReferences";
import { SegmentedControl } from "./ui/segmented-control";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { HelpTip } from "./ui/HelpTip";
import { SearchInput } from "./ui/search-input";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  FileText,
  Maximize2,
  Pencil,
  X,
  Layers3,
  ListMinus,
} from "lucide-react";
import {
  compose,
  validUrl,
  linkKey,
  notesKey,
  matches,
  type Library,
  type Prompt,
  type PreviewSourceSegment,
} from "../lib/prompts";
import { Glyph, Modal } from "./ui";
import { SortableList } from "./ui/sortable-list";
import { reorderIds } from "../lib/order";

import { TaskContext, type ContextProps } from "./zentao/TaskContext";
import type { Kind } from "../lib/zentao";
interface Props {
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
  ticketTail: { text: string; segments: PreviewSourceSegment[] };
  stale: boolean;
  updatePreview: (text?: string) => void;
  organization?: Library["organization"];
  prompts: Prompt[];
  history: Library["history"];
  star: (prompt: Prompt) => void;
  chosen: Prompt[];
  select: (ids: string[]) => void;
  values: Record<string, string>;
  sources?: Record<string, string>;
  sourceNames?: Record<string, string>;
  setField: (key: string, value: string, fromSource?: boolean) => void;
  invalidField?: string;
  result: ReturnType<typeof compose>;
  edit: (p: Prompt) => void;
  copy: () => void;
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

/**
 * 只渲染生成器提供的来源范围。每个模板、独立说明和独立工单组各用一块淡色背景，装饰不写入可复制正文。
 * @param text 最终纯文本，始终是复制、统计和历史记录使用的原始正文。
 * @param segments 生成过程中记录的 UTF-16 来源区间，手改部分不提供区间，自动追加的工单仍保留来源。
 * @param passive 来自在线目录的正文只显示文本，不发起本机路径探测或生成可点击链接。
 * @param highlightedIds 需要短暂强调的提示词 ID，不会触发自动滚动。
 */
export function Preview({
  text,
  segments = [],
  highlightedIds,
  passive = false,
}: {
  passive?: boolean;
  text: string;
  segments?: PreviewSourceSegment[];
  highlightedIds?: ReadonlySet<string>;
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
          state={files.states.get(file.path) ?? "unknown"}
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
  return (
    <>
      {!!invalid.length && (
        <div role="status" className="danger p-3 text-caption">
          有 {invalid.length} 处本地引用不可用，请检查标红路径。
          <button
            type="button"
            className="btn ml-2 inline-flex"
            onClick={files.refresh}
          >
            重新检查
          </button>
        </div>
      )}
      <div
        className="preview-text"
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
  prompts,
  organization,
  history,
  star,
  chosen,
  select,
  values,
  sources,
  sourceNames,
  setField,
  invalidField,
  result,
  edit,
  copy,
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
  const fragmentInput = useRef<HTMLInputElement>(null);
  const selectedList = useRef<HTMLDivElement>(null);
  const previewScroll = useRef<HTMLDivElement>(null);
  const previousIds = useRef(new Set(chosen.map((prompt) => prompt.id)));
  const highlightTimer = useRef<number>();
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
  const locatePreview = (promptId: string) => {
    if (editing) return;
    const container = previewScroll.current;
    const target = Array.from(
      container?.querySelectorAll<HTMLElement>("[data-prompt-id]") ?? [],
    ).find((element) => element.dataset.promptId === promptId);
    if (!target || !container) return;
    highlight([promptId]);
    // 只滚动右侧预览，超长片段也从首行开始。左侧焦点和输入位置不动。
    container.scrollBy?.({
      top:
        target.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        12,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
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
  const copyButton = (
    <button className="btn primary copy" disabled={busy} onClick={copy}>
      <Copy />
      复制提示词<kbd>Ctrl + Enter</kbd>
    </button>
  );
  const summary = (
    <span className="muted text-caption">
      {Array.from(result.text).length.toLocaleString("zh-CN")} 字
    </span>
  );
  return (
    <div className="workspace">
      <section className="builder scroll">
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
          sources={sources}
          sourceNames={sourceNames}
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
                <button className="mini accent" onClick={openZen}>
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
            <small className="muted text-badge font-normal">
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
              {(prompt, index) => (
                <div className="flex min-w-0 flex-1 items-center gap-1">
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
                      disabled={editing || !generated.has(prompt.id)}
                      onClick={() => locatePreview(prompt.id)}
                    >
                      {prompt.name}
                    </button>
                  </HoverTip>
                  <IconButton
                    className="icon"
                    title="从组合中移除附加片段"
                    aria-label="移除片段"
                    onClick={() => toggle(prompt)}
                  >
                    <X />
                  </IconButton>
                </div>
              )}
            </SortableList>
          </div>
        )}
        <FragmentPicker
          organization={organization}
          prompts={prompts}
          history={history}
          chosen={chosen}
          input={fragmentInput}
          add={toggle}
          star={star}
          busy={busy}
        />
      </section>
      <section className="preview">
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
              onClick={() => updatePreview(editing ? undefined : editableText)}
            >
              {editing ? "重新生成" : "编辑预览"}
            </button>
          </HoverTip>
          <span className="ml-auto">{summary}</span>
          {editing && (
            <MaterialButton
              area={editArea}
              value={editableText}
              change={updatePreview}
            />
          )}
          <IconButton
            className="icon"
            title="展开预览"
            onClick={() => setExpanded(true)}
          >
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
          <div className={"p-3 " + (result.errors.length ? "danger" : "muted")}>
            {stale
              ? "临时预览未同步。重新生成会替换手动编辑内容。"
              : (result.errors[0] ?? "同时选择了仅分析和修改要求，请核实")}
          </div>
        )}
        {editing ? (
          <>
            <p className="preview-edit-note text-caption muted" role="status">
              正文为纯文本，片段定位暂不可用。重新生成会替换当前手动编辑内容。需要保留时，请先复制当前正文。
              {ticketTail.text && "关联工单随正文复制，可在左侧调整。"}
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
                <Preview {...ticketTail} passive={passivePreview} />
              </div>
            )}
          </>
        ) : (
          <div className="scroll grow" key={primary?.id} ref={previewScroll}>
            {result.text ? (
              <Preview
                text={result.text}
                segments={result.segments}
                passive={passivePreview}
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
        <div className="copy-foot">{copyButton}</div>
      </section>
      {picker && (
        <Modal title="选择主提示词" close={() => setPicker(false)}>
          <SearchInput
            autoFocus
            placeholder="搜索名称、分类或正文"
            value={search}
            onChange={setSearch}
          />
          <div className="scroll pick-list">
            {prompts
              .filter((p) => matches(p, search))
              .map((p) => (
                <button className="option" key={p.id} onClick={() => pick(p)}>
                  <Glyph category={p.category} />
                  <span className="truncate">{p.name}</span>
                  {p.id === primary?.id && <Check className="accent" />}
                  <span className="ml-auto shrink-0 muted text-caption">
                    {p.category}
                  </span>
                </button>
              ))}
            {!prompts.some((p) => matches(p, search)) && (
              <div className="empty">没有匹配的提示词</div>
            )}
          </div>
        </Modal>
      )}
      {expanded && (
        <Modal wide title="完整预览" close={() => setExpanded(false)}>
          <div className="scroll grow">
            <Preview
              text={result.text}
              segments={result.segments}
              passive={passivePreview}
              highlightedIds={highlightedIds}
            />
          </div>
          <div className="mt-4 flex items-center justify-between">
            {summary}
            <button
              className="btn primary"
              disabled={busy || !result.text}
              onClick={() => {
                // 校验失败时先退出模态焦点范围，工作台才能把光标定位到缺失字段。
                if (result.errors.length || result.missing.length) {
                  setExpanded(false);
                  requestAnimationFrame(copy);
                } else copy();
              }}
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
