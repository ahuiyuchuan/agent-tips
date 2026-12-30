/**
 * 提示词管理与编辑。编辑器使用独立草稿，只有显式保存才更新引用它的组合和快捷追问。
 * @author ahui
 */
import { toast } from "sonner";
import { useUnsaved } from "../hooks/useUnsaved";
import { Checkbox } from "./ui/checkbox";
import { purposeLabel, roleOf } from "../lib/workflow";
import { SortableList } from "./ui/sortable-list";
import { defaults } from "../data/defaults";
import { MaterialButton, ReferenceList, NoteField } from "./References";
import { HelpTip } from "./ui/HelpTip";
import { SegmentedControl } from "./ui/segmented-control";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { excerpt } from "../lib/fragmentSearch";
import { showCaret } from "./ui/preview-position";
import { focusFieldError } from "./ui/scroll";
import { Highlight, SearchInput } from "./ui/search-input";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  ListPlus,
  ListMinus,
  Copy,
  FilePlus2,
  Pencil,
  Star,
  Trash2,
  Plus,
  Download,
  Upload,
  Eye,
  RotateCcw,
  Settings2,
} from "lucide-react";
import {
  copyName,
  notesKey,
  localCategories,
  categorySchema,
  compose,
  matches,
  type Prompt,
} from "../lib/prompts";
import type { OnlineStatus } from "../lib/online/catalog";
import { Select } from "./ui/select";
import { Actions, FieldLabel, Glyph, Modal } from "./ui";
import { PromptFields } from "./PromptFields";
import { insertTemplateVariable } from "../lib/template-insertion";
import { Preview } from "./Composer";

import { useListFocus, useRowAnchor } from "../hooks/useRowAnchor";
import { bindCategories, type Organization } from "../lib/organization";
interface LibraryProps {
  /** 持续等待时只禁用共享写锁的操作，保留阅读、搜索和滚动。 */
  busy?: boolean;
  organization?: Organization;
  manage?: () => void;
  /** 工作台输入时保留检索和位置，不渲染不可见的拖拽列表。 */
  visible?: boolean;
  /** 仅响应一次显式查看导入结果，普通切页始终沿用检索和滚动记忆。 */
  reveal?: string[];
  revealed?: () => void;
  /** 会话内跨设置页面保留位置，不写入本机偏好。 */
  memory?: React.MutableRefObject<{
    query: string;
    filter: string;
    top: number;
  }>;
  prompts: Prompt[];
  filter: string;
  setFilter: (filter: string) => void;
  shortcutIds: string[];
  toggleShortcut: (p: Prompt) => void;
  usePrompt: (p: Prompt) => void;
  /** 由工作台提供与侧栏同源的净增或版本判断，避免库内另算一套去重规则。 */
  appendAction: (p: Prompt) => [string, typeof Plus, () => void, "disabled"?];
  scope?: string;
  /** 与标题栏共用新建逻辑，空库也要尊重已改名、停用或删除的分类。 */
  create: () => void;
  edit: (p: Prompt) => void;
  remove: (p: Prompt) => void;
  move: (ids: string[], from: string, to: string) => void;
  star: (p: Prompt) => void | Promise<boolean>;
  copy: (p: Prompt) => void;
  share: (p: Prompt, file: boolean) => void;
  importContent: () => void;
  exportContent: () => void;
  /** 只有用户明确保存过的在线条目才具备关联关系，来源移除后仍能正常编辑本地正文。 */
  onlineState?: (p: Prompt) =>
    | {
        name: string;
        status: OnlineStatus;
        open?: () => void;
      }
    | undefined;
}

/** 列表展示摘要，完整正文可在编辑器查看。变量模板通过“使用”回到填写区。 */
export function LibraryView({
  visible = true,
  busy = false,
  reveal,
  revealed,
  organization,
  manage,
  memory,
  prompts,
  filter,
  setFilter,
  shortcutIds,
  toggleShortcut,
  usePrompt,
  appendAction,
  scope,
  create,
  edit,
  remove,
  move,
  star,
  copy,
  share,
  importContent,
  exportContent,
  onlineState,
}: LibraryProps) {
  const [query, setQuery] = useState(memory?.current.query ?? "");
  const rememberRow = useRowAnchor(prompts, busy);
  const list = useRef<HTMLDivElement>(null);
  const local = useRef({ filter, query, top: 0 });
  const position = memory ?? local;
  useLayoutEffect(() => {
    if (!list.current) return;
    const saved = position.current;
    const top =
      filter === saved.filter && query === saved.query ? saved.top : 0;
    list.current.scrollTop = top;
    position.current = { filter, query, top };
  }, [visible, query, filter]);
  const categories = localCategories(prompts, organization);
  // 分类停用、删除、改名或最后一条未分类内容移出后，回到有入口的筛选项。
  useLayoutEffect(() => {
    if (
      !["全部", "收藏", "快捷追问"].includes(filter) &&
      !categories.includes(filter)
    )
      setFilter("全部");
  }, [filter, prompts, setFilter, organization]);
  // 目标必须来自提交映射，同名副本不能按名称匹配。只清除真正阻挡目标的条件。
  useLayoutEffect(() => {
    if (!visible || !reveal?.length || !list.current) return;
    const selected = new Set(reveal);
    const targets = prompts.filter((p) => selected.has(p.id));
    const resetQuery = targets.some((p) => !matches(p, query));
    const resetFilter =
      filter !== "全部" &&
      targets.some((p) =>
        filter === "收藏"
          ? !p.star
          : filter === "快捷追问"
            ? !shortcutIds.includes(p.id)
            : filter !== p.category,
      );
    if (resetQuery) setQuery("");
    if (resetFilter) setFilter("全部");
    if (resetQuery || resetFilter) {
      toast.info(
        "已清除遮挡导入内容的" +
          (resetQuery && resetFilter
            ? "搜索和筛选"
            : resetQuery
              ? "搜索"
              : "筛选"),
      );
      return;
    }
    const row = Array.from(
      list.current.querySelectorAll<HTMLButtonElement>(
        "button[data-prompt-id]",
      ),
    ).find((node) => selected.has(node.dataset.promptId ?? ""));
    row?.focus({ preventScroll: true });
    // 调整旧筛选后首焦落在真实行内，连同行操作一起露出，避免反馈遮住定位结果。
    row?.closest(".record")?.scrollIntoView?.({ block: "nearest" });
    revealed?.();
  }, [visible, reveal, prompts, filter, query, shortcutIds]);
  if (!visible) return null;
  const pinned = new Map(shortcutIds.map((id, i) => [id, i]));
  const found = prompts.filter(
    (p) =>
      (filter === "全部" ||
        (filter === "收藏"
          ? p.star
          : filter === "快捷追问"
            ? pinned.has(p.id)
            : filter === p.category)) &&
      matches(p, query),
  );
  if (filter === "快捷追问")
    found.sort((a, b) => pinned.get(a.id)! - pinned.get(b.id)!);
  return (
    <div className="page">
      <div className="search-toolbar">
        <SearchInput
          placeholder="搜索提示词名称、分类或正文"
          value={query}
          onChange={setQuery}
        />
        <div role="group" aria-label="提示词导入导出" className="buttons">
          {manage && (
            <button className="btn" onClick={manage}>
              <Settings2 />
              管理分类
            </button>
          )}
          <HoverTip content="从分享文件或剪贴板导入提示词及组合">
            <button className="btn" onClick={importContent}>
              <Upload />
              导入
            </button>
          </HoverTip>
          <HoverTip content="选择要分享的提示词、组合和快捷追问">
            <button
              className="btn"
              onClick={exportContent}
              aria-label="导出提示词及组合"
            >
              <Download />
              导出
            </button>
          </HoverTip>
        </div>
      </div>
      <SegmentedControl
        label="提示词分类"
        className="filters library-categories scroll"
        value={filter}
        onValueChange={setFilter}
        items={["全部", "收藏", "快捷追问", ...categories].map((value) => ({
          value,
          label: value,
        }))}
      >
        <span className="muted ml-auto">{found.length} 条</span>
      </SegmentedControl>
      <div
        className="scroll grow library-records"
        ref={list}
        onScroll={(e) => {
          position.current.top = e.currentTarget.scrollTop;
        }}
      >
        <SortableList
          items={found}
          locked={busy}
          groupBy={filter === "快捷追问" ? () => "shortcuts" : undefined}
          move={(from, to) =>
            move(
              found.map((i) => i.id),
              from,
              to,
            )
          }
        >
          {(p, _, target) => {
            const origin = onlineState?.(p);
            const label = origin ? origin.name + " · " + origin.status : "";
            return (
              <div
                className="record"
                key={p.id}
                data-row-id={p.id}
                data-notice-region
              >
                <Glyph category={p.category} />
                <HoverTip
                  content={() =>
                    p.name +
                    "\n" +
                    (query.trim()
                      ? excerpt(p.body, query)
                      : p.body.slice(0, 180))
                  }
                  overflowOnly
                  delay={320}
                >
                  <button
                    className="text-left grow min-w-0"
                    aria-label={"编辑提示词 · " + target}
                    data-prompt-id={p.id}
                    data-row-action="open"
                    onClick={() => edit(p)}
                  >
                    <strong className="block truncate">
                      <Highlight text={p.name} query={query} />
                    </strong>
                    <span className="block truncate muted mt-1">
                      <Highlight
                        text={query.trim() ? excerpt(p.body, query) : p.body}
                        query={query}
                      />
                    </span>
                  </button>
                </HoverTip>
                {origin && (
                  <HoverTip
                    content={origin.open ? label + " · 查看差异" : label}
                  >
                    {origin.open ? (
                      <button
                        type="button"
                        className={
                          "local-origin mini " +
                          (origin.status === "已添加" ? "" : "accent")
                        }
                        onClick={origin.open}
                        aria-label={label + " · " + target}
                      >
                        <span className="truncate">{origin.name}</span>
                        {origin.status !== "已添加" && (
                          <span>{origin.status}</span>
                        )}
                      </button>
                    ) : (
                      <span
                        className="local-origin text-caption muted"
                        tabIndex={0}
                      >
                        <span className="truncate">{origin.name}</span>
                        <span>{origin.status}</span>
                      </span>
                    )}
                  </HoverTip>
                )}
                <IconButton
                  className={"icon " + (p.star ? "accent" : "")}
                  title={p.star ? "取消收藏" : "添加到收藏"}
                  data-row-action="star"
                  aria-label={(p.star ? "取消收藏" : "收藏") + " · " + target}
                  aria-pressed={p.star}
                  disabled={busy}
                  disabledHint="上一项操作尚未完成"
                  onClick={(event) => rememberRow(event, star(p))}
                >
                  <Star fill={p.star ? "currentColor" : "none"} />
                </IconButton>
                <IconButton
                  title={`仅用这条，替换${scope && scope !== "工作台" ? scope : "当前组"}的主提示词和附加片段`}
                  aria-label={`使用 · 仅用这条，替换${scope && scope !== "工作台" ? scope : "当前组"} · ${target}`}
                  onClick={() => usePrompt(p)}
                >
                  <FilePlus2 />
                </IconButton>
                <IconButton
                  className="icon"
                  title="复制原文，保留变量占位符"
                  aria-label={"复制原文 · " + target + "，保留变量占位符"}
                  disabled={busy}
                  disabledHint="上一项操作尚未完成"
                  onClick={() => copy(p)}
                >
                  <Copy />
                </IconButton>
                <Actions
                  promptMenu
                  name={target}
                  items={[
                    appendAction(p),
                    pinned.has(p.id)
                      ? ["移出快捷追问", ListMinus, () => toggleShortcut(p)]
                      : ["加入快捷追问", ListPlus, () => toggleShortcut(p)],
                    ["编辑", Pencil, () => edit(p)],
                    ["复制分享内容", Copy, () => share(p, false)],
                    ["导出提示词文件", Download, () => share(p, true)],
                    [
                      "创建副本",
                      FilePlus2,
                      () =>
                        edit({
                          ...p,
                          source: undefined,
                          online: undefined,
                          passive: p.online ? true : p.passive,
                          role: roleOf(p),
                          id: "",
                          name: copyName(p.name, prompts),
                          star: false,
                        }),
                    ],
                    ["删除提示词", Trash2, () => remove(p), "danger"],
                  ]}
                />
              </div>
            );
          }}
        </SortableList>
        {!found.length && (
          <div className="empty">
            {filter === "快捷追问" && !pinned.size
              ? "还没有快捷追问，可在提示词的更多操作中加入"
              : prompts.length
                ? "没有匹配的提示词"
                : "还没有提示词"}
            {prompts.length ? (
              <button
                className="btn mx-auto mt-3"
                onClick={() => {
                  setFilter("全部");
                  setQuery("");
                }}
              >
                清除筛选
              </button>
            ) : (
              <button className="btn mx-auto mt-3" onClick={create}>
                {filter === "快捷追问" ? "新建快捷追问" : "新建提示词"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 编辑时在选区插入变量，不直接解释正文。取消有改动的草稿前明确确认。 */
export function Editor({
  initial,
  initialPath,
  transient = false,
  allPrompts = [],
  organization,
  shortcut,
  references,
  inactiveReferences = [],
  previous: savedPrevious,
  close,
  save,
  busy,
}: {
  initial: Prompt;
  /** 从预览进入时仅定位一次，后续编辑和切页不能重置选区。 */
  initialPath?: string;
  /** 临时模板编辑后另存到本地，禁止把工作台临时 ID 写入提示词库。 */
  transient?: boolean;
  allPrompts?: Prompt[];
  organization?: Organization;
  shortcut: boolean;
  references: string[];
  inactiveReferences?: string[];
  previous?: Prompt;
  close: () => void;
  save: (p: Prompt, pinned: boolean, strategy?: "update" | "duplicate") => void;
  busy: boolean;
}) {
  const builtin = defaults.prompts.find((p) => p.id === initial.id);
  const [comparing, setComparing] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [customCategory, setCustomCategory] = useState(false);
  const [categoryInput, setCategoryInput] = useState("");
  const categories = localCategories(allPrompts, organization);
  if (!categories.includes(initial.category)) categories.push(initial.category);
  // 上一版的分类名称可能已被其他分类复用。用主库同一条绑定规则核对历史 ID，
  // 改名取现名、失效按组织配置回退，停用项保留既有绑定。只取解析结果，不改组织配置。
  const previous = useMemo(
    () =>
      savedPrevious && organization
        ? bindCategories([savedPrevious], organization).prompts[0]
        : savedPrevious,
    [savedPrevious, organization],
  );
  const previousCategory = organization?.categories.find(
    (c) => c.id === previous?.categoryId,
  );
  const categoryNote =
    savedPrevious && previous && previousCategory
      ? savedPrevious.categoryId &&
        savedPrevious.categoryId !== previous.categoryId
        ? "原分类已失效"
        : !previousCategory.enabled
          ? "已停用"
          : savedPrevious.category !== previous.category
            ? "原名 " + savedPrevious.category
            : ""
      : "";
  if (!customCategory && !categories.includes(draft.category))
    categories.push(draft.category);
  const category = customCategory ? categoryInput.trim() : draft.category;
  const known = organization?.categories.find(
    (c) => !c.deleted && c.name.toLowerCase() === category.toLowerCase(),
  );
  const categoryValid =
    categorySchema.safeParse(category).success &&
    !(
      customCategory &&
      (known ||
        categories.some((c) => c.toLowerCase() === category.toLowerCase()))
    );
  const edited = { ...draft, category, categoryId: known?.id };
  // 旧版正文与本次恢复的模板同样只用于展示。副本解除更新关联后仍不应自动检查其中的文件路径。
  const passive = !!(
    draft.online ||
    draft.passive ||
    initial.online ||
    initial.passive
  );
  const [pinned, setPinned] = useState(shortcut);
  const [discard, setDiscard] = useState(false);
  const [duplicateName, setDuplicateName] = useState("");
  const [saveChoice, setSaveChoice] = useState(false);
  const [trial, setTrial] = useState(false);
  const [emptyBody, setEmptyBody] = useState(false);
  const [trialValues, setTrialValues] = useState<Record<string, string>>({});
  const [showPrevious, setShowPrevious] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const pendingPath = useRef(initialPath);
  const focusAfterAdopting = useListFocus();
  // 试填只消费此刻仍可见的变量。保留试填暂存，删掉占位符后旧说明不能经工作台的
  // 自由追加规则混进预览；重新加回同名占位符时仍可继续核对。
  const template = useMemo(() => compose([draft], {}), [draft]);
  const trialResult = compose(
    [draft],
    Object.fromEntries(
      Object.entries(trialValues).filter(([key]) =>
        key === notesKey ? template.usesNotes : template.fields.includes(key),
      ),
    ),
  );
  const purposeChanged = previous && roleOf(previous) !== roleOf(draft);
  const constraintChanged =
    previous && !!previous.constraint !== !!draft.constraint;
  const differences = previous
    ? [
        previous.name !== draft.name && "名称",
        previous.category !== category && "分类",
        previous.body !== draft.body && "正文",
        purposeChanged && "模板用途",
        constraintChanged && "约束片段标记",
      ].filter(Boolean)
    : [];
  // 只比较会影响引用的实际字段。名称与入库规则一样去首尾空白，正文保留缩进；
  // 旧模板省略的默认标记、推导出的分类 ID 和字段顺序都不属于编辑。收藏和追问只改入口。
  const affectsReferences =
    initial.name.trim() !== draft.name.trim() ||
    initial.body !== draft.body ||
    initial.category !== draft.category ||
    (customCategory && !!category) ||
    roleOf(initial) !== roleOf(draft) ||
    !!initial.constraint !== !!draft.constraint;
  const changed =
    affectsReferences || pinned !== shortcut || initial.star !== draft.star;
  useUnsaved(changed || Object.values(trialValues).some(Boolean), "提示词编辑");
  const cancel = () => {
    if (busy) return;
    if (changed || Object.values(trialValues).some(Boolean)) setDiscard(true);
    else close();
  };
  const insert = (key: string) => {
    const el = area.current;
    if (!el) return;
    const insertion = insertTemplateVariable(
      draft.body,
      el.selectionStart,
      el.selectionEnd,
      key,
    );
    // 选区和受控正文必须在同一次点击内就绪，连续插入时下一次读取到的是完整的新标记。
    flushSync(() => setDraft((old) => ({ ...old, body: insertion.text })));
    el.focus();
    el.setSelectionRange(insertion.selectionStart, insertion.selectionEnd);
  };
  return (
    <Modal
      wide
      title={
        transient
          ? "编辑并另存为本地提示词"
          : initial.id
            ? "编辑提示词"
            : shortcut && pinned
              ? "新建快捷追问"
              : "新建提示词"
      }
      close={cancel}
      locked={busy}
    >
      <form
        noValidate
        className="flex min-h-0 flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            !draft.name.trim() ||
            !draft.body.trim() ||
            !categoryValid ||
            busy
          )
            return;
          if (initial.id && !transient && !changed) return;
          if (
            !transient &&
            initial.id &&
            references.length &&
            affectsReferences
          ) {
            setDuplicateName(
              draft.name.trim() === initial.name
                ? copyName(initial.name, allPrompts)
                : draft.name,
            );
            setSaveChoice(true);
          } else save(edited, pinned, "update");
        }}
      >
        {/* 在同一次实际写入内锁住整份提交，避免响应关闭后来才修改的字段。 */}
        <fieldset disabled={busy} className="contents">
          {/* 名称、正文和引用影响共用一个滚动区，保存操作始终在区域外，避免遮住校验信息。 */}
          <div className="prompt-editor-fields scroll">
            <div className="flex gap-3">
              <div className="grow min-w-0">
                <FieldLabel
                  htmlFor="prompt-name"
                  required
                  className="field-name field-label-block category-name"
                >
                  名称
                </FieldLabel>
                <input
                  id="prompt-name"
                  autoFocus
                  required
                  aria-required="true"
                  maxLength={80}
                  className="field"
                  placeholder="为提示词起个名字"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="category-editor">
                <div className="field-heading flex">
                  <FieldLabel htmlFor="prompt-category" required>
                    分类
                  </FieldLabel>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setCustomCategory(!customCategory)}
                  >
                    {customCategory ? "选择已有" : "自定义"}
                  </button>
                </div>
                {customCategory ? (
                  <input
                    autoFocus
                    id="prompt-category"
                    aria-label="自定义分类"
                    aria-required="true"
                    className="field"
                    placeholder="输入分类名称"
                    maxLength={24}
                    value={categoryInput}
                    aria-invalid={!!categoryInput && !categoryValid}
                    aria-describedby={
                      categoryInput && !categoryValid
                        ? "prompt-category-error"
                        : undefined
                    }
                    onChange={(event) => setCategoryInput(event.target.value)}
                  />
                ) : (
                  <Select
                    id="prompt-category"
                    label="分类"
                    value={draft.category}
                    onChange={(category) => setDraft({ ...draft, category })}
                    options={categories.map((c) => [c, c])}
                  />
                )}
                {customCategory && !!categoryInput && !categoryValid && (
                  <p
                    id="prompt-category-error"
                    className="danger text-caption"
                    role="alert"
                  >
                    请输入未使用的分类名称，避开系统筛选项
                  </p>
                )}
              </div>
            </div>
            <div className="field-heading flex">
              <div className="field-title">
                <FieldLabel htmlFor="body" required>
                  提示词正文
                </FieldLabel>
                <HelpTip title="如何使用模板变量">
                  {
                    "{{名称}} 必填，{{名称?}} 和 {{补充需求}}（任务说明）选填。同名变量只填一次。在已有变量内插入会替换整个变量，连续添加请将光标移到右花括号后。"
                  }
                </HelpTip>
              </div>
              <div className="field-actions">
                {builtin && builtin.body !== draft.body && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setComparing(true)}
                  >
                    查看内置版本
                  </button>
                )}

                <HoverTip content="临时填写变量，不修改工作台">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      if (!draft.body.trim()) {
                        flushSync(() => setEmptyBody(true));
                        focusFieldError(
                          area.current,
                          document.getElementById("prompt-body-error"),
                        );
                        return;
                      }
                      setTrial(true);
                    }}
                  >
                    <Eye />
                    试填预览
                  </button>
                </HoverTip>
                {previous && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowPrevious(true)}
                  >
                    <RotateCcw />
                    上一版
                  </button>
                )}
              </div>
              <div
                className="field-actions"
                role="group"
                aria-label="插入模板变量和引用"
              >
                {["任务链接", "任务说明", "自定义变量"].map((k) => (
                  <button
                    type="button"
                    className="btn"
                    key={k}
                    // 保留 textarea 的选区。按钮抢焦点会让浏览器把光标折叠到正文开头，连续插入时就会产生相邻花括号。
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insert(k === "任务说明" ? notesKey : k)}
                  >
                    <Plus />
                    {k}
                  </button>
                ))}
                <MaterialButton
                  area={area}
                  value={draft.body}
                  change={(body) => setDraft((old) => ({ ...old, body }))}
                />
              </div>
            </div>
            <textarea
              className="field editor"
              id="body"
              data-initial-focus={initialPath ? "" : undefined}
              onFocus={({ currentTarget }) => {
                const path = pendingPath.current;
                if (!path) return;
                pendingPath.current = undefined;
                // 使用文本框自身的换行格式计算选区，避免 CRLF 使长正文中的定位偏移。
                const start = currentTarget.value.indexOf(path);
                if (start < 0) return;
                showCaret(currentTarget, start);
                currentTarget.setSelectionRange(start, start + path.length);
              }}
              required
              aria-required="true"
              ref={area}
              value={draft.body}
              aria-invalid={emptyBody && !draft.body.trim()}
              aria-describedby={
                emptyBody && !draft.body.trim()
                  ? "prompt-body-error"
                  : undefined
              }
              onChange={(e) => {
                setEmptyBody(false);
                setDraft({ ...draft, body: e.target.value });
              }}
              placeholder="输入或粘贴提示词，使用 {{变量名}} 添加填写项"
            />
            {emptyBody && !draft.body.trim() && (
              <p
                className="text-caption danger"
                role="alert"
                id="prompt-body-error"
              >
                请先填写提示词正文，再试填预览。
              </p>
            )}
            {!passive && (
              <ReferenceList
                text={draft.body}
                change={(body) => setDraft((old) => ({ ...old, body }))}
              />
            )}
            {!!(references.length || inactiveReferences.length) && (
              <div className="reference-impact" role="status">
                {!!references.length && (
                  <strong>此提示词被 {references.length} 个位置引用</strong>
                )}
                <span className="muted">{references.join(" · ")}</span>
                {!!inactiveReferences.length && (
                  <span className="muted">
                    {inactiveReferences.join(" · ")}，恢复启用后使用保存版本。
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="buttons">
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
              />
              显示在快捷追问
            </label>
            <div>
              <HelpTip title="快捷追问和收藏有什么区别">
                快捷追问显示在侧栏，点击即可单独复制或填写变量。收藏用于在库中筛选。取消勾选会保留原提示词。
              </HelpTip>
            </div>
            <label className="flex items-center gap-2 cursor-pointer ml-3 mr-auto">
              <Checkbox
                checked={draft.star}
                onChange={(e) => setDraft({ ...draft, star: e.target.checked })}
              />
              收藏
            </label>
            <button type="button" className="btn" onClick={cancel}>
              取消
            </button>
            <HoverTip
              content={
                busy
                  ? "正在保存，请稍候"
                  : !draft.name.trim()
                    ? "请先填写提示词名称"
                    : !categoryValid
                      ? "请填写有效的分类名称"
                      : !draft.body.trim()
                        ? "请先填写提示词正文"
                        : initial.id && !transient && !changed
                          ? "当前内容尚未发生变化"
                          : transient
                            ? "另存本地副本并用于当前组合"
                            : ""
              }
            >
              <button
                type="submit"
                disabled={
                  busy ||
                  !categoryValid ||
                  !draft.name.trim() ||
                  !draft.body.trim() ||
                  (!!initial.id && !transient && !changed)
                }
                className="btn primary"
              >
                {transient
                  ? "另存并使用"
                  : !initial.id && shortcut && pinned
                    ? "保存快捷追问"
                    : "保存提示词"}
              </button>
            </HoverTip>
          </div>
        </fieldset>
      </form>
      {comparing && builtin && (
        <Modal wide title="内置版本" close={() => setComparing(false)}>
          <div className="scroll whitespace-pre-wrap break-words">
            {builtin.body}
          </div>
          <p className="muted my-3">
            仅替换编辑区正文，保存后才会更新提示词、快捷追问和关联组合。
          </p>
          <div className="buttons">
            <button
              type="button"
              className="btn"
              data-initial-focus
              onClick={() => setComparing(false)}
            >
              返回编辑
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                // 正文一致后对照入口会卸载，直接回到刚替换的字段核对，不改名称和保存状态。
                focusAfterAdopting(() => area.current);
                setDraft({ ...draft, body: builtin.body });
                setComparing(false);
              }}
            >
              采用内置正文
            </button>
          </div>
        </Modal>
      )}
      {trial && (
        <Modal title="试填提示词变量" wide close={() => setTrial(false)}>
          <div className="scroll trial-content">
            <PromptFields
              prefix="trial-"
              result={trialResult}
              values={trialValues}
              setField={(key, value) =>
                setTrialValues((old) => ({ ...old, [key]: value }))
              }
            />
            {trialResult.usesNotes && (
              <NoteField
                label="任务说明"
                placeholder="可选，补充本次使用的需求或说明"
                value={trialValues[notesKey] ?? ""}
                change={(value) =>
                  setTrialValues((old) => ({ ...old, [notesKey]: value }))
                }
              />
            )}
            <div className="trial-preview">
              {trialResult.text ? (
                <Preview
                  text={trialResult.text}
                  segments={trialResult.segments}
                  passive={passive}
                />
              ) : (
                <p className="muted">
                  {trialResult.missing.length
                    ? "填写必填变量后显示预览"
                    : "当前填写未生成内容"}
                </p>
              )}
            </div>
            {trialResult.missing.length > 0 && (
              <p className="muted text-caption mt-3 break-words" role="status">
                尚缺必填项 · {trialResult.missing.join("、")}
              </p>
            )}
            {!!trialResult.errors.length && (
              <p className="danger mt-3" role="alert">
                {trialResult.errors[0]}
              </p>
            )}
          </div>
          <p className="muted text-caption mt-3">
            试填仅用于检查模板，不修改正文、工作台或复制历史。
          </p>
          <div className="buttons mt-3">
            <button className="btn primary" onClick={() => setTrial(false)}>
              返回编辑
            </button>
          </div>
        </Modal>
      )}
      {showPrevious && previous && (
        <Modal
          title="查看并采用上一版"
          wide
          close={() => setShowPrevious(false)}
        >
          <div className="version-compare break-words">
            <section>
              <strong>当前编辑内容</strong>
              {draft.name !== previous.name && (
                <p>名称 · {draft.name || "未填写"}</p>
              )}
              {category !== previous.category && (
                <p>分类 · {category || "未填写"}</p>
              )}
              {purposeChanged && <p>模板用途 · {purposeLabel(draft)}</p>}
              {constraintChanged && (
                <p>约束片段 · {draft.constraint ? "是" : "否"}</p>
              )}
              <pre>{draft.body}</pre>
            </section>
            <section>
              <strong>上一版</strong>
              {draft.name !== previous.name && <p>名称 · {previous.name}</p>}
              {(category !== previous.category || categoryNote) && (
                <p>
                  分类 · {previous.category}
                  {categoryNote && "（" + categoryNote + "）"}
                </p>
              )}
              {purposeChanged && <p>模板用途 · {purposeLabel(previous)}</p>}
              {constraintChanged && (
                <p>约束片段 · {previous.constraint ? "是" : "否"}</p>
              )}
              <pre>{previous.body}</pre>
            </section>
          </div>
          <p className="muted text-caption mt-3">
            {differences.length
              ? "采用将替换编辑框中的" +
                differences.join("、") +
                "。返回保留当前填写，保存后才更新提示词库。"
              : "当前编辑内容和上一版一致。"}
          </p>
          <div className="buttons mt-3">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setShowPrevious(false)}
            >
              返回
            </button>
            <button
              className="btn primary"
              disabled={!differences.length}
              onClick={() => {
                setCustomCategory(false);
                setCategoryInput("");
                setDraft({
                  ...draft,
                  name: previous.name,
                  category: previous.category,
                  categoryId: previous.categoryId,
                  body: previous.body,
                  role: purposeChanged ? previous.role : draft.role,
                  constraint: constraintChanged
                    ? previous.constraint
                    : draft.constraint,
                  // 早期在线副本可能只有来源标记。采用正文不恢复来源关系，也不放宽路径处理。
                  passive:
                    draft.passive || previous.passive || !!previous.online,
                });
                setShowPrevious(false);
              }}
            >
              采用上一版
            </button>
          </div>
        </Modal>
      )}
      {saveChoice && (
        <Modal
          confirmation="info"
          title="提示词被引用，如何保存？"
          locked={busy}
          close={() => setSaveChoice(false)}
        >
          <p className="muted whitespace-pre-wrap mb-4 scroll max-h-[35vh] break-words">
            {references.join("\n") + "\n\n"}
            同步保存会更新所有引用。另存为会保留原提示词及这些引用，并创建独立副本。
          </p>
          <label className="block mb-4">
            副本名称（仅另存时使用）
            <input
              className="field mt-2 w-full"
              maxLength={80}
              value={duplicateName}
              disabled={busy}
              onChange={(event) => setDuplicateName(event.target.value)}
            />
          </label>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              disabled={busy}
              onClick={() => setSaveChoice(false)}
            >
              取消
            </button>
            <button
              className="btn"
              disabled={busy || !duplicateName.trim()}
              onClick={() => {
                save(
                  { ...edited, name: duplicateName.trim() },
                  pinned,
                  "duplicate",
                );
              }}
            >
              另存为新提示词
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                save(edited, pinned, "update");
              }}
            >
              保存并更新引用
            </button>
          </div>
        </Modal>
      )}
      {discard && (
        <Modal
          confirmation="danger"
          title="放弃未保存的修改？"
          close={() => setDiscard(false)}
        >
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setDiscard(false)}
            >
              继续编辑
            </button>
            <button className="btn danger" onClick={close}>
              放弃修改
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
