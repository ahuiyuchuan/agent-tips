/**
 * 提示词管理与编辑。编辑器使用独立草稿，只有显式保存才更新引用它的组合和快捷追问。
 * @author ahui
 */
import { useUnsaved } from "../hooks/useUnsaved";
import { Checkbox } from "./ui/checkbox";
import { roleOf } from "../lib/workflow";
import { SortableList } from "./ui/sortable-list";
import { defaults } from "../data/defaults";
import { MaterialButton, ReferenceList, NoteField } from "./References";
import { HelpTip } from "./ui/HelpTip";
import { SegmentedControl } from "./ui/segmented-control";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { excerpt } from "../lib/fragmentSearch";
import { Highlight, SearchInput } from "./ui/search-input";
import { useLayoutEffect, useRef, useState } from "react";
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

import type { Organization } from "../lib/organization";
interface LibraryProps {
  organization?: Organization;
  manage?: () => void;
  /** 工作台输入时保留检索和位置，不渲染不可见的拖拽列表。 */
  visible?: boolean;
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
  usePrompt: (p: Prompt, append: boolean) => void;
  /** 与标题栏共用新建逻辑，空库也要尊重已改名、停用或删除的分类。 */
  create: () => void;
  edit: (p: Prompt) => void;
  remove: (p: Prompt) => void;
  move: (ids: string[], from: string, to: string) => void;
  star: (p: Prompt) => void;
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
  organization,
  manage,
  memory,
  prompts,
  filter,
  setFilter,
  shortcutIds,
  toggleShortcut,
  usePrompt,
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
          disabled={filter === "快捷追问"}
          move={(from, to) =>
            move(
              found.map((i) => i.id),
              from,
              to,
            )
          }
        >
          {(p) => {
            const origin = onlineState?.(p);
            const label = origin ? origin.name + " · " + origin.status : "";
            return (
              <div className="record" key={p.id}>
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
                        aria-label={label}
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
                  aria-label={p.star ? "取消收藏" : "收藏"}
                  aria-pressed={p.star}
                  onClick={() => star(p)}
                >
                  <Star fill={p.star ? "currentColor" : "none"} />
                </IconButton>
                <IconButton
                  title="仅使用这条提示词，替换当前组合"
                  aria-label="使用"
                  onClick={() => usePrompt(p, false)}
                >
                  <FilePlus2 />
                </IconButton>
                <IconButton
                  className="icon"
                  title="复制原文，保留变量占位符"
                  onClick={() => copy(p)}
                >
                  <Copy />
                </IconButton>
                <Actions
                  name={p.name}
                  items={[
                    ["追加到组合", Plus, () => usePrompt(p, true)],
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
                    ["删除提示词", Trash2, () => remove(p)],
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
  transient = false,
  allPrompts = [],
  organization,
  shortcut,
  references,
  previous,
  close,
  save,
  busy,
}: {
  initial: Prompt;
  /** 临时模板编辑后另存到本地，禁止把工作台临时 ID 写入提示词库。 */
  transient?: boolean;
  allPrompts?: Prompt[];
  organization?: Organization;
  shortcut: boolean;
  references: string[];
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
  const [trialValues, setTrialValues] = useState<Record<string, string>>({});
  const [showPrevious, setShowPrevious] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const trialResult = compose([draft], trialValues);
  // 新建和旧模板可能只有分类名。保存时推导出的分类 ID 不能让空表单误报未保存，
  // 自定义名称则保存在独立输入框中，需要与正文修改一起保护。
  const changed =
    pinned !== shortcut ||
    (customCategory && !!category) ||
    JSON.stringify(initial) !== JSON.stringify(draft);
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
            (initial.body !== draft.body ||
              initial.role !== draft.role ||
              initial.name !== draft.name)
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
              <p className="danger text-caption" role="alert">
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
          required
          aria-required="true"
          ref={area}
          value={draft.body}
          onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          placeholder="输入或粘贴提示词，使用 {{变量名}} 添加填写项"
        />
        {!passive && (
          <ReferenceList
            text={draft.body}
            change={(body) => setDraft((old) => ({ ...old, body }))}
          />
        )}
        {!!references.length && (
          <div
            className="reference-impact scroll max-h-24 break-words"
            role="status"
          >
            <strong>此提示词被 {references.length} 个位置引用</strong>
            <span className="muted">{references.join(" · ")}</span>
          </div>
        )}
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
                <p className="muted">填写变量后显示预览</p>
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
          <div className="version-compare">
            <section>
              <strong>当前版本</strong>
              <pre>{draft.body}</pre>
            </section>
            <section>
              <strong>上一版</strong>
              <pre>{previous.body}</pre>
            </section>
          </div>
          <p className="muted text-caption mt-3">
            当前编辑内容保留。采用上一版后仍需保存，保存时会提示引用影响。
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
              onClick={() => {
                setDraft({
                  ...previous,
                  star: draft.star,
                  source: initial.source,
                  online: initial.online,
                  passive: initial.passive || previous.passive,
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
          title="提示词被引用，如何保存？"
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
              onChange={(event) => setDuplicateName(event.target.value)}
            />
          </label>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setSaveChoice(false)}
            >
              取消
            </button>
            <button
              className="btn"
              disabled={busy || !duplicateName.trim()}
              onClick={() => {
                setSaveChoice(false);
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
                setSaveChoice(false);
                save(edited, pinned, "update");
              }}
            >
              保存并更新引用
            </button>
          </div>
        </Modal>
      )}
      {discard && (
        <Modal title="放弃未保存的修改？" close={() => setDiscard(false)}>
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
