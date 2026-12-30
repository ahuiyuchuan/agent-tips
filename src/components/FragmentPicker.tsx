/**
 * 工作台片段选择器。选中顺序归工作台管理，筛选、键盘游标及滚动只影响候选区。
 * @author ahui
 */
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Plus, Star } from "lucide-react";
import {
  localCategories,
  compose,
  type Library,
  type Prompt,
} from "../lib/prompts";
import {
  excerpt,
  findFragments,
  type FragmentFilter,
} from "../lib/fragmentSearch";
import { builderViewport, revealItem } from "./ui/scroll";
import { rowLabels } from "./ui/row-labels";
import { useRowAnchor } from "../hooks/useRowAnchor";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { Highlight, SearchInput } from "./ui/search-input";
import { SegmentedControl } from "./ui/segmented-control";
import { Select } from "./ui/select";

/** 当前任务内的检索状态。只缓存选项值和稳定标识，不复制模板、填写或工单。 */
export interface FragmentView {
  query?: string;
  filter?: FragmentFilter;
  category?: string;
  cursor?: number;
  activeId?: string;
}

interface Props {
  memory?: FragmentView;
  organization?: Library["organization"];
  prompts: Prompt[];
  history: Library["history"];
  chosen: Prompt[];
  input: RefObject<HTMLInputElement>;
  add: (prompt: Prompt) => void;
  appendPlan?: (
    ids: string[],
    combo: boolean,
  ) => { blocked: string; versions?: number };
  scope?: string;
  star: (prompt: Prompt) => void | Promise<boolean>;
  busy: boolean;
}

const tabs = (["全部", "收藏", "最近"] as const).map((value) => ({
  value,
  label: value,
  hint:
    value === "最近"
      ? "来自复制历史的可用片段，同等相关度下收藏优先，组内按最近复制时间排列"
      : undefined,
}));
/** 搜索框保持挂载。已选 ID 从结果中排除，追加后保留筛选条件并让下一项就位。 */
export function FragmentPicker({
  memory,
  prompts,
  organization,
  history,
  chosen,
  input,
  add,
  appendPlan,
  scope,
  star,
  busy,
}: Props) {
  const [query, setQuery] = useState(memory?.query ?? "");
  const rememberRow = useRowAnchor(prompts, busy);
  const [filter, setFilter] = useState<FragmentFilter>(
    memory?.filter ?? "全部",
  );
  const [selectedCategory, setCategory] = useState(memory?.category ?? "");
  const categories = useMemo(
    () => localCategories(prompts, organization),
    [prompts, organization],
  );
  const category = categories.includes(selectedCategory)
    ? selectedCategory
    : "";
  const options: [string, string][] = [
    ["", "全部分类"],
    ...categories.map((c): [string, string] => [c, c]),
  ];
  const [focused, setFocused] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const primary = chosen[0];
  const ranked = useMemo(
    () => findFragments(prompts, history, primary, query, filter, category),
    [prompts, history, primary, query, filter, category],
  );
  // 等价快照不能重复添加。换成本地修订版只在原位置替换，鼠标提示和回车说明必须说清这个区别。
  const { candidates, versions } = useMemo(() => {
    const selected = new Set(chosen.map((p) => p.id));
    const versions = new Set<string>();
    const candidates = ranked.filter((p) => {
      if (selected.has(p.id)) return false;
      const plan = appendPlan?.([p.id], false);
      if (plan?.versions) versions.add(p.id);
      return !plan?.blocked;
    });
    return { candidates, versions };
  }, [ranked, appendPlan, chosen]);
  const candidateName = useMemo(() => rowLabels(candidates), [candidates]);
  const verb = (item?: Prompt) =>
    item && versions.has(item.id)
      ? "改用本地版本"
      : primary
        ? "添加片段"
        : "设为主提示词";
  const [cursor, setCursor] = useState(() => {
    const restored = candidates.findIndex((p) => p.id === memory?.activeId);
    return restored >= 0 ? restored : (memory?.cursor ?? 0);
  });
  const index = Math.min(cursor, candidates.length - 1);
  const active = candidates[index];
  useLayoutEffect(() => {
    if (memory)
      Object.assign(memory, {
        query,
        filter,
        category,
        cursor: Math.max(index, 0),
        activeId: active?.id,
      });
    if (category !== selectedCategory) setCategory(category);
  }, [memory, query, filter, category, selectedCategory, index, active?.id]);
  const pending = useRef<
    "reset" | "cursor" | { top: number; keyboard: boolean }
  >();
  const reset = () => {
    pending.current = "reset";
    setCursor(0);
  };
  // 左栏只使用一个主滚动容器。筛选时回到候选首项，键盘操作避开吸顶工具栏；
  // 鼠标添加时抵消上方已选区高度的变化，避免每选一条就要重新找下一行。
  useLayoutEffect(() => {
    const action = pending.current;
    if (action === undefined) return;
    const panel = list.current && builderViewport(list.current);
    if (!panel || !list.current || !toolbar.current) return;
    pending.current = undefined;
    const bounds = panel.getBoundingClientRect();
    if (typeof action === "object") {
      panel.scrollTop += list.current.getBoundingClientRect().top - action.top;
      if (!action.keyboard) return;
    }
    const top = list.current.getBoundingClientRect().top;
    const inset =
      getComputedStyle(toolbar.current).position === "sticky"
        ? toolbar.current.offsetHeight
        : 0;
    const ceiling = bounds.top + inset;
    const row = list.current.children[index];
    if (action === "reset") {
      // 足够看清首批结果时不强制把输入区顶出视野。
      const last = list.current.children[Math.min(2, candidates.length - 1)];
      const bottom =
        last?.getBoundingClientRect().bottom ??
        list.current.getBoundingClientRect().bottom;
      panel.scrollTop +=
        top < ceiling
          ? top - ceiling
          : Math.max(0, Math.min(top - ceiling, bottom - bounds.bottom));
    } else if (row) {
      revealItem(panel, row, inset);
    }
  });
  const pick = (p: Prompt, position: number, keyboard: boolean) => {
    if (chosen.some((item) => item.id === p.id)) return;
    // 保留原来指向的行，避免新增变量把候选区顶出视口。搜索后鼠标点选也可立即续输。
    if (list.current)
      pending.current = {
        top: list.current.getBoundingClientRect().top,
        keyboard,
      };
    setCursor(Math.max(0, Math.min(position, candidates.length - 2)));
    input.current?.focus({ preventScroll: true });
    add(p);
  };
  const empty = ranked.length
    ? "匹配的片段都已选中"
    : query.trim()
      ? "没有匹配片段，试试其他关键词或清空搜索"
      : filter === "最近"
        ? "没有可添加的最近使用记录"
        : filter === "收藏"
          ? "没有可添加的收藏，点击片段右侧的星标即可收藏"
          : "没有可选片段";
  return (
    <div className="fragment-picker">
      <div
        className="fragment-toolbar"
        ref={toolbar}
        onFocus={(event) => setFocused(event.target === input.current)}
        onBlur={() => setFocused(false)}
      >
        <SearchInput
          inputRef={input}
          shortcut={focused ? "↑↓ 选择  ↵ " + verb(active) : undefined}
          placeholder="搜索片段名称、分类或正文"
          value={query}
          onChange={(value) => {
            reset();
            setQuery(value);
          }}
          onKeyDown={(event) => {
            if (
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              event.shiftKey ||
              event.keyCode === 229
            )
              return;
            if (
              event.key === "Escape" &&
              !query &&
              (category || filter !== "全部")
            ) {
              event.preventDefault();
              reset();
              setCategory("");
              setFilter("全部");
            }
            if (!active) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              // 单条结果时游标不会变化，React 可以跳过布局副作用，仍需让该行回到眼前。
              if (candidates.length === 1 && list.current && toolbar.current) {
                const panel = builderViewport(list.current);
                const row = list.current.firstElementChild;
                if (panel && row)
                  revealItem(
                    panel,
                    row,
                    getComputedStyle(toolbar.current).position === "sticky"
                      ? toolbar.current.offsetHeight
                      : 0,
                  );
                return;
              }
              pending.current = "cursor";
              setCursor(
                (index +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  candidates.length) %
                  candidates.length,
              );
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) pick(active, index, true);
            }
          }}
        />
        <div className="fragment-filters">
          <SegmentedControl
            label="片段范围"
            value={filter}
            items={tabs}
            onValueChange={(value) => {
              reset();
              setFilter(value);
            }}
          />
          <Select
            label="片段分类"
            value={category}
            options={options}
            onChange={(value) => {
              reset();
              setCategory(value);
            }}
          />
        </div>
        <span className="sr-only" role="status">
          {focused && active
            ? `共 ${candidates.length} 项，第 ${index + 1} 项，${candidateName(active)}，上下键选择，回车${verb(active)}`
            : ""}
        </span>
      </div>
      <div
        className="options fragment-results"
        ref={list}
        role="group"
        aria-label="待选片段"
      >
        {candidates.map((prompt, i) => {
          const known = (prompt.name + " " + prompt.category).toLowerCase();
          const bodyTerms = query
            .trim()
            .split(/\s+/)
            .filter((word) => !known.includes(word.toLowerCase()))
            .join(" ");
          const summary = bodyTerms ? excerpt(prompt.body, bodyTerms) : "";
          return (
            <div
              key={prompt.id}
              data-row-id={prompt.id}
              className={
                "fragment-row" + (focused && index === i ? " active" : "")
              }
            >
              <HoverTip
                side="right"
                delay={400}
                content={() => {
                  // 按悬停、键盘聚焦或禁用说明的实际需要解析变量，避免每次输入都扫描整库。
                  const { fields, required } = compose([prompt], {});
                  const variables = fields
                    .map((name) => name + (required.includes(name) ? " *" : ""))
                    .join("、");
                  return (
                    verb(prompt) +
                    " · " +
                    (scope ?? "工作台") +
                    "\n" +
                    prompt.name +
                    " · " +
                    prompt.category +
                    (variables ? "\n变量：" + variables : "") +
                    "\n" +
                    (summary || excerpt(prompt.body, ""))
                  );
                }}
              >
                <button
                  type="button"
                  className="option"
                  data-row-action="open"
                  aria-label={candidateName(prompt) + " " + prompt.category}
                  aria-description={verb(prompt) + " · " + (scope ?? "工作台")}
                  onClick={(event) => pick(prompt, i, event.detail === 0)}
                >
                  <Plus className="muted shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">
                      <Highlight text={prompt.name} query={query} />
                    </span>
                    {summary && (
                      <span className="block truncate muted text-caption">
                        <Highlight text={summary} query={query} />
                      </span>
                    )}
                  </span>
                  <span className="muted text-caption shrink-0">
                    <Highlight text={prompt.category} query={query} />
                  </span>
                </button>
              </HoverTip>
              <IconButton
                title={
                  (prompt.star ? "取消收藏" : "收藏") +
                  "「" +
                  candidateName(prompt) +
                  "」"
                }
                aria-pressed={prompt.star}
                className={"icon " + (prompt.star ? "accent" : "muted")}
                disabled={busy}
                disabledHint="上一项操作尚未完成"
                data-row-action="star"
                onClick={(event) => rememberRow(event, star(prompt))}
              >
                <Star fill={prompt.star ? "currentColor" : "none"} />
              </IconButton>
            </div>
          );
        })}
        {!candidates.length && (
          <p className="empty" role="status">
            {empty}
          </p>
        )}
      </div>
    </div>
  );
}
