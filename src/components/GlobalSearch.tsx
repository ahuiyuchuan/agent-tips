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
import { compose, matches, type Library, type Prompt } from "../lib/prompts";
import { Modal } from "./ui";
import { historyPromptIds, matchRank } from "../lib/fragmentSearch";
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

/** 将长正文截为单行摘要，全文仍由对应编辑器查看，避免搜索结果挤压按钮。 */
function excerpt(text: string) {
  return text.replace(/\s+/g, " ").trim().slice(0, 150);
}

interface Props {
  data: Library;
  open: boolean;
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
 * @param props 数据、显示状态以及与工作台隔离的复制和组合操作。
 */
export function GlobalSearch({
  data,
  open,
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
        preview: excerpt(prompt.body),
        prompt,
      }));
    const recentCombos = new Set(
      data.history.flatMap((entry) =>
        entry.draft ? [entry.draft.ids.join("\0")] : [],
      ),
    );
    const comboResults = data.combos
      .filter((combo) => {
        const text = [
          combo.name,
          ...combo.ids.flatMap((id) => {
            const prompt = prompts.get(id);
            return prompt ? [prompt.name, prompt.body] : [];
          }),
        ].join(" ");
        const words = query
          .toLocaleLowerCase()
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        return (
          words.every((word) => text.toLocaleLowerCase().includes(word)) &&
          (query.trim()
            ? true
            : combo.star || recentCombos.has(combo.ids.join("\0")))
        );
      })
      .map((combo) => ({
        kind: "组合" as const,
        key: "c:" + combo.id,
        name: combo.name,
        preview: combo.ids
          .map((id) => prompts.get(id)?.name)
          .filter(Boolean)
          .join(" → "),
        ids: combo.ids,
      }));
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
        preview: excerpt(prompt.body),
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
  // 键盘选中项超出列表时只滚动列表，不改变搜索输入焦点。
  useLayoutEffect(() => {
    if (open)
      document
        .querySelector(".search-results .active")
        ?.scrollIntoView?.({ block: "nearest" });
  }, [selected, open, query]);
  // 只有显式追加才更改当前工作台，普通 Enter 和复制仍沿用独立的快捷调用。
  const append = (item: Result) => {
    if (item.kind !== "组合" && selectedIds.includes(item.prompt.id)) return;
    close();
    if (item.kind === "组合") appendCombo(item.ids);
    else appendPrompt(item.prompt);
  };
  const activate = (index: number) => {
    const item = results[index];
    if (!item) return;
    close();
    if (item.kind === "组合") useCombo(item.ids);
    else {
      const result = compose([item.prompt], {});
      if (result.required.length) fill(item.prompt);
      else copy(item.name, result.text, item.prompt);
    }
  };
  return open ? (
    <Modal title="统一搜索" close={close} wide>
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
            if (event.shiftKey) {
              if (results[selected]) append(results[selected]);
            } else activate(selected);
          }
        }}
        onChange={(value) => {
          setQuery(value);
          setSelected(0);
        }}
      />
      <p className="muted text-caption mt-2 flex flex-wrap justify-between gap-1">
        {query.trim()
          ? "搜索名称、分类和正文 · 多个关键词同时匹配"
          : "最近使用和收藏 · 快捷追问按侧栏顺序显示"}
        <span>↑↓ 选择 · Enter 打开 · Shift+Enter 追加到{appendScope}</span>
      </p>
      <div
        className="scroll search-results"
        role="listbox"
        aria-label="搜索结果"
      >
        {results.map((item, index) => {
          const Icon = icons[item.kind];
          return (
            <div
              key={item.key}
              className={
                "search-result " + (index === selected ? "active" : "")
              }
              role="option"
              aria-selected={index === selected}
              onMouseEnter={() => setSelected(index)}
            >
              <Icon className="muted shrink-0" />
              <button
                className="search-result-text"
                onClick={() => activate(index)}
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
              {item.kind === "组合" ? (
                <>
                  <button
                    className="mini"
                    onClick={() => {
                      close();
                      useCombo(item.ids);
                    }}
                  >
                    使用
                  </button>
                  <button className="mini" onClick={() => append(item)}>
                    追加
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="mini"
                    disabled={selectedIds.includes(item.prompt.id)}
                    onClick={() => append(item)}
                  >
                    {selectedIds.includes(item.prompt.id)
                      ? "已选"
                      : selectedIds.length
                        ? "追加"
                        : "设为主提示词"}
                  </button>
                  <button
                    className="icon"
                    aria-label={"复制「" + item.name + "」"}
                    onClick={() => {
                      close();
                      const result = compose([item.prompt], {});
                      if (result.required.length) fill(item.prompt);
                      else copy(item.name, result.text, item.prompt);
                    }}
                  >
                    <Copy />
                  </button>
                  <button
                    className="icon"
                    aria-label={"填写「" + item.name + "」"}
                    onClick={() => {
                      close();
                      fill(item.prompt);
                    }}
                  >
                    <PencilLine />
                  </button>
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
          </div>
        )}
      </div>
    </Modal>
  ) : null;
}
