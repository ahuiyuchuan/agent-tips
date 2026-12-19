/**
 * 统一搜索提示词、组合和追问。常用内容从同一提示词库投影，快速复制始终独立于工作台草稿。
 * @author ahui
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  Copy,
  Layers3,
  MessageSquareQuote,
  PencilLine,
  Search,
  type LucideIcon,
} from "lucide-react";
import {
  compose,
  matches,
  searchBody,
  type Library,
  type Prompt,
} from "../lib/prompts";
import { Modal } from "./ui";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { excerpt, historyPromptIds, matchRank } from "../lib/fragmentSearch";
import { Highlight, SearchInput } from "./ui/search-input";

type Result =
  | {
      kind: "提示词" | "快捷追问";
      key: string;
      name: string;
      preview: string;
      prompt: Prompt;
    }
  | { kind: "组合"; key: string; name: string; preview: string; ids: string[] };
const icons: Record<Result["kind"], LucideIcon> = {
  提示词: Bookmark,
  组合: Layers3,
  快捷追问: MessageSquareQuote,
};

/** 仅有选填变量的模板也可能生成空正文。此时先让用户填写，避免退出搜索后复制空白。 */
function needsInput(result: ReturnType<typeof compose>) {
  return result.required.length > 0 || !result.text.trim();
}

interface Props {
  data: Library;
  create?: () => void;
  close: () => void;
  copy: (name: string, text: string, prompt?: Prompt) => void;
  fill: (prompt: Prompt) => void;
  useCombo: (ids: string[]) => void;
  appendCombo: (ids: string[]) => void;
  selectedIds: string[];
  appendScope: string;
  appendPrompt: (prompt: Prompt) => void;
}

/**
 * 搜索结果包含收藏和有复制历史的最近提示词。没有持久最近使用字段的组合不虚构近期状态。
 * @param props 数据以及与工作台隔离的复制和组合操作。
 */
export function GlobalSearch({
  data,
  create,
  close,
  copy,
  fill,
  useCombo,
  appendCombo,
  selectedIds,
  appendScope,
  appendPrompt,
}: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const results = useMemo(() => {
    const prompts = new Map(data.prompts.map((prompt) => [prompt.id, prompt]));
    const recent = new Set(
      data.history.flatMap((entry) => [...historyPromptIds(entry)]),
    );
    const promptResults: Result[] = data.prompts
      .filter(
        (prompt) =>
          matches(prompt, query) &&
          (query.trim() ? true : prompt.star || recent.has(prompt.id)),
      )
      .map((prompt) => ({
        kind: data.shortcutIds.includes(prompt.id) ? "快捷追问" : "提示词",
        key: "p:" + prompt.id,
        name: prompt.name,
        preview: excerpt(prompt.body, query),
        prompt,
      }));
    const recentCombos = new Set(
      data.history.flatMap((entry) =>
        entry.draft ? [entry.draft.ids.join("\0")] : [],
      ),
    );
    const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const comboResults = data.combos.flatMap<Result>((combo) => {
      if (
        !words.length &&
        !combo.star &&
        !recentCombos.has(combo.ids.join("\0"))
      )
        return [];
      const members = combo.ids.flatMap((id) => prompts.get(id) ?? []);
      const remaining = words.filter(
        (word) => !combo.name.toLowerCase().includes(word),
      );
      let hit: Prompt | undefined;
      if (
        !remaining.every((word) =>
          members.some((p) => {
            if (
              !p.name.toLowerCase().includes(word) &&
              !searchBody(p).includes(word)
            )
              return false;
            hit ??= p;
            return true;
          }),
        )
      )
        return [];
      return [
        {
          kind: "组合",
          key: "c:" + combo.id,
          name: combo.name,
          ids: combo.ids,
          preview: hit
            ? "命中片段 · " +
              hit.name +
              " · " +
              excerpt(hit.body, remaining.join(" "))
            : members.map((p) => p.name).join(" → "),
        },
      ];
    });
    const shortcuts = data.shortcutIds
      .map((id) => prompts.get(id))
      .filter((prompt): prompt is Prompt => !!prompt)
      .filter(
        (prompt) => !query.trim() && !prompt.star && !recent.has(prompt.id),
      )
      .map((prompt) => ({
        kind: "快捷追问" as const,
        key: "p:" + prompt.id,
        name: prompt.name,
        preview: excerpt(prompt.body, query),
        prompt,
      }));
    const combined = [
      ...promptResults.filter((item) => item.kind === "提示词"),
      ...comboResults,
      ...promptResults.filter((item) => item.kind === "快捷追问"),
      ...shortcuts,
    ];
    // 组合与单条结果一起按名称相关度排序，避免正文偶然命中挤掉精确名称。
    const unique = [
      ...new Map(combined.map((item) => [item.key, item])).values(),
    ];
    const rank = (item: Result) =>
      matchRank(
        item.name,
        query,
        item.kind === "组合" ? "" : item.prompt.category,
      );
    return query.trim() ? unique.sort((a, b) => rank(a) - rank(b)) : unique;
  }, [data.combos, data.history, data.prompts, data.shortcutIds, query]);
  // 只为当前结果解析完整模板，避免按方向键时反复拼接整库。名称点击、复制按钮和 Enter 同源。
  const active = results[selected] ?? results[0];
  const preview = useMemo(
    () =>
      active && active.kind !== "组合"
        ? compose([active.prompt], {})
        : undefined,
    [active],
  );
  const isSelected = (item: Result) =>
    item.kind !== "组合" && selectedIds.includes(item.prompt.id);
  const action =
    active?.kind === "组合"
      ? "使用组合"
      : preview && needsInput(preview)
        ? "填写"
        : "复制";
  const appendLabel = (item: Result) =>
    isSelected(item)
      ? "已选"
      : item.kind === "组合" || selectedIds.length
        ? "追加"
        : "设为主提示词";

  useLayoutEffect(() => {
    list.current
      ?.querySelector(".active")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  const append = (item: Result) => {
    if (isSelected(item)) return;
    close();
    if (item.kind === "组合") appendCombo(item.ids);
    else appendPrompt(item.prompt);
  };
  const activate = (item: Result, edit = false) => {
    close();
    if (item.kind === "组合") return useCombo(item.ids);
    const result =
      item === active && preview ? preview : compose([item.prompt], {});
    if (edit || needsInput(result)) fill(item.prompt);
    else copy(item.name, result.text, item.prompt);
  };
  const change = (value: string) => {
    setQuery(value);
    setSelected(0);
  };
  return (
    <Modal
      title="统一搜索"
      close={close}
      wide
      onEscapeKeyDown={(event) => {
        if (!query) return;
        event.preventDefault();
        change("");
        input.current?.focus();
      }}
    >
      <SearchInput
        inputRef={input}
        autoFocus
        placeholder="搜索提示词、组合或快捷追问，支持多个关键词"
        value={query}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            (event.repeat && event.key === "Enter")
          )
            return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setSelected((index) =>
              results.length
                ? (index +
                    (event.key === "ArrowDown" ? 1 : -1) +
                    results.length) %
                  results.length
                : 0,
            );
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (!active) return;
            if (event.shiftKey) append(active);
            else activate(active);
          }
        }}
        onChange={change}
      />
      <p className="muted text-caption mt-2 flex flex-wrap justify-between gap-1">
        {query.trim() ? "多个关键词同时匹配" : "最近使用、收藏和快捷追问"}
        {active && (
          <span>
            搜索框内 ↑↓ 选择 · Enter {action}
            {!isSelected(active) && ` · Shift+Enter ${appendLabel(active)}`}
          </span>
        )}
      </p>
      {/* 每行有多个独立操作，使用具名分组保留原生按钮的 Tab 顺序。方向键仍以输入框为起点。 */}
      <div
        className="scroll search-results"
        ref={list}
        role="group"
        aria-label="搜索结果"
      >
        <span className="sr-only" role="status">
          {active
            ? `${active.name}，在搜索框按 Enter ${action}`
            : "没有匹配内容"}
        </span>
        {results.map((item, index) => {
          const Icon = icons[item.kind];
          const combo = item.kind === "组合";
          const included = isSelected(item);
          const addHint = included
            ? `已在${appendScope}中`
            : combo
              ? `将组合中的新片段追加到${appendScope}`
              : selectedIds.length
                ? `保留当前内容，追加到${appendScope}末尾`
                : `设为${appendScope}主提示词`;
          return (
            <div
              key={item.key}
              className={"search-result " + (item === active ? "active" : "")}
              role="group"
              aria-label={item.name}
              aria-current={item === active ? "true" : undefined}
              onFocusCapture={() => setSelected(index)}
              onMouseMove={() => {
                if (!list.current?.contains(document.activeElement))
                  setSelected(index);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  if (!event.repeat) append(item);
                }
              }}
            >
              <Icon aria-hidden className="muted shrink-0" />
              <button
                className="search-result-text"
                onClick={() => activate(item)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <strong className="truncate">
                    <Highlight text={item.name} query={query} />
                  </strong>
                  <small className="badge">{item.kind}</small>
                </span>
                <span className="muted truncate text-caption">
                  <Highlight text={item.preview} query={query} />
                </span>
              </button>
              {combo && (
                <HoverTip content="使用整套组合">
                  <button className="mini" onClick={() => activate(item)}>
                    使用
                  </button>
                </HoverTip>
              )}
              <HoverTip content={addHint}>
                <button
                  className="mini"
                  disabled={included}
                  onClick={() => append(item)}
                >
                  {appendLabel(item)}
                </button>
              </HoverTip>
              {!combo && (
                <>
                  <IconButton
                    title="复制，有必填变量时先填写"
                    aria-label={"复制「" + item.name + "」"}
                    onClick={() => activate(item)}
                  >
                    <Copy />
                  </IconButton>
                  <IconButton
                    title="填写后复制，不修改工作台"
                    aria-label={"填写「" + item.name + "」"}
                    onClick={() => activate(item, true)}
                  >
                    <PencilLine />
                  </IconButton>
                </>
              )}
            </div>
          );
        })}
        {!results.length && (
          <div className="empty">
            <Search className="mx-auto mb-2" />
            {query.trim()
              ? "没有匹配内容，可在提示词库新建"
              : "暂无收藏或最近使用内容"}
            {create && (
              <button
                className="btn mx-auto mt-3"
                onClick={() => {
                  close();
                  create();
                }}
              >
                新建提示词
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
