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
import { categories, compose, type Library, type Prompt } from "../lib/prompts";
import { findFragments, type FragmentFilter } from "../lib/fragmentSearch";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { Highlight, SearchInput } from "./ui/search-input";
import { SegmentedControl } from "./ui/segmented-control";
import { Select } from "./ui/select";

interface Props {
  prompts: Prompt[];
  history: Library["history"];
  chosen: Prompt[];
  input: RefObject<HTMLInputElement>;
  add: (prompt: Prompt) => void;
  star: (prompt: Prompt) => void;
  busy: boolean;
}

const tabs = (["全部", "收藏", "最近"] as const).map((value) => ({
  value,
  label: value,
}));
const options: [string, string][] = [
  ["", "全部分类"],
  ...categories.map((c): [string, string] => [c, c]),
];

/** 悬停展示原模板摘要，不拼入本次填写值。正文匹配时优先展示命中位置附近的文字。 */
function excerpt(body: string, query: string) {
  const text = body.replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  const hit =
    query
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .map((word) => lower.indexOf(word))
      .find((index) => index >= 0) ?? 0;
  const start = Math.max(0, hit - 6);
  return (
    (start ? "…" : "") +
    text.slice(start, start + 120) +
    (text.length > start + 120 ? "…" : "")
  );
}

/** 搜索框保持挂载。已选 ID 从结果中排除，追加后保留筛选条件并让下一项就位。 */
export function FragmentPicker({
  prompts,
  history,
  chosen,
  input,
  add,
  star,
  busy,
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FragmentFilter>("全部");
  const [category, setCategory] = useState("");
  const [cursor, setCursor] = useState(0);
  const [focused, setFocused] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const primary = chosen[0];
  const ranked = useMemo(
    () => findFragments(prompts, history, primary, query, filter, category),
    [prompts, history, primary, query, filter, category],
  );
  const selected = new Set(chosen.map((p) => p.id));
  const candidates = ranked.filter((p) => !selected.has(p.id));
  const index = Math.min(cursor, candidates.length - 1);
  const active = candidates[index];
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
    const panel = list.current?.closest<HTMLElement>(".builder");
    if (!panel || !list.current || !toolbar.current) return;
    pending.current = undefined;
    const bounds = panel.getBoundingClientRect();
    if (typeof action === "object") {
      panel.scrollTop += list.current.getBoundingClientRect().top - action.top;
      if (!action.keyboard) return;
    }
    const top = list.current.getBoundingClientRect().top;
    const ceiling = bounds.top + toolbar.current.offsetHeight;
    const row = list.current.children[index]?.getBoundingClientRect();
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
      panel.scrollTop +=
        row.top < ceiling
          ? row.top - ceiling
          : Math.max(0, row.bottom - bounds.bottom);
    }
  });
  const pick = (p: Prompt, position: number, keyboard: boolean) => {
    if (selected.has(p.id)) return;
    // 保留原来指向的行，避免新增变量把候选区顶出视口。搜索后鼠标点选也可立即续输。
    if (list.current)
      pending.current = {
        top: list.current.getBoundingClientRect().top,
        keyboard,
      };
    setCursor(Math.max(0, Math.min(position, candidates.length - 2)));
    if (keyboard || query) input.current?.focus({ preventScroll: true });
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
          shortcut={focused ? "↑↓ 选择  ↵ 添加" : undefined}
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
            ? `共 ${candidates.length} 项，第 ${index + 1} 项，${active.name}，上下键选择，回车添加`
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
          const bodyTerm = query
            .trim()
            .split(/\s+/)
            .find(
              (word) =>
                ![prompt.name, prompt.category]
                  .join(" ")
                  .toLowerCase()
                  .includes(word.toLowerCase()),
            );
          const summary = bodyTerm ? excerpt(prompt.body, bodyTerm) : "";
          return (
            <div
              key={prompt.id}
              className={
                "fragment-row" + (focused && index === i ? " active" : "")
              }
            >
              <HoverTip
                side="right"
                delay={400}
                content={() => {
                  // 仅悬停时解析变量，复用实际生成规则，避免每次输入都解析整库。
                  const { fields, required } = compose([prompt], {});
                  const variables = fields
                    .map((name) => name + (required.includes(name) ? " *" : ""))
                    .join("、");
                  return (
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
                  aria-label={prompt.name + " " + prompt.category}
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
                  prompt.name +
                  "」"
                }
                aria-pressed={prompt.star}
                className={"icon " + (prompt.star ? "accent" : "muted")}
                disabled={busy}
                onClick={() => star(prompt)}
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
