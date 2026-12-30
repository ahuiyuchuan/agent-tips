/**
 * 统一搜索提示词、组合和追问。常用内容从同一提示词库投影，快速复制始终独立于工作台草稿。
 * @author ahui
 */
import { rowLabels } from "./ui/row-labels";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import type { createAppendPlanner } from "../lib/online/import";
import { revealItem } from "./ui/scroll";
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
  | {
      kind: "组合";
      key: string;
      name: string;
      preview: string;
      hits?: string[];
      ids: string[];
    };
const icons: Record<Result["kind"], LucideIcon> = {
  提示词: Bookmark,
  组合: Layers3,
  快捷追问: MessageSquareQuote,
};

/** 仅有选填变量的模板也可能生成空正文。此时先让用户填写，避免退出搜索后复制空白。 */
function needsInput(result: ReturnType<typeof compose>) {
  return result.required.length > 0 || !result.text.trim();
}

/** 只在前往填写或新建时暂存。结果按类型和 ID 辨认，不将用户检索词保存到库中。 */
export interface SearchPosition {
  query: string;
  key?: string;
  top: number;
}

interface Props {
  resume?: SearchPosition;
  suspend?: (position: SearchPosition, target: "fill" | "create") => void;
  returnTarget?: HTMLElement;
  data: Library;
  create?: () => void;
  close: () => void;
  copy: (name: string, text: string, prompt?: Prompt) => void;
  fill: (prompt: Prompt) => void;
  useCombo: (ids: string[]) => void;
  appendCombo: (ids: string[]) => void;
  selectedIds: string[];
  appendPlan: ReturnType<typeof createAppendPlanner>;
  appendScope: string;
  appendPrompt: (prompt: Prompt) => void;
}

/**
 * 搜索结果包含收藏和有复制历史的最近提示词。没有持久最近使用字段的组合不虚构近期状态。
 * @param props 数据以及与工作台隔离的复制和组合操作。
 */
export function GlobalSearch({
  data,
  resume,
  suspend,
  returnTarget,
  create,
  close,
  copy,
  fill,
  useCombo,
  appendCombo,
  selectedIds,
  appendPlan,
  appendScope,
  appendPrompt,
}: Props) {
  const [query, setQuery] = useState(resume?.query ?? "");
  const [selected, setSelected] = useState(resume?.key);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement | null>(null);
  // Radix Portal 可能晚于外层第一次 LayoutEffect 挂载。只在结果容器真正可用时还原一次。
  const attachList = useCallback(
    (node: HTMLDivElement | null) => {
      list.current = node;
      if (!node || !resume) return;
      node.scrollTop = resume.top;
      const row = node.querySelector(".active");
      if (row) revealItem(node, row);
    },
    [resume],
  );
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
      // 依组合声明顺序解释命中的成员，不按用户输入关键词的先后改排，也不改变交集判断。
      const pending = new Set(remaining);
      const hits: Prompt[] = [];
      if (remaining.length) {
        for (const member of members) {
          const name = member.name.toLowerCase();
          let matched = false;
          for (const word of remaining) {
            if (!name.includes(word) && !searchBody(member).includes(word))
              continue;
            pending.delete(word);
            matched = true;
          }
          if (matched) hits.push(member);
        }
        if (pending.size) return [];
      }
      const names = hits.map((member) => member.name);
      return [
        {
          kind: "组合",
          key: "c:" + combo.id,
          name: combo.name,
          ids: combo.ids,
          hits: names,
          preview:
            hits.length > 1
              ? "命中片段 · " +
                names.slice(0, 2).join("、") +
                (hits.length > 2 ? ` · 另 ${hits.length - 2} 个命中片段` : "")
              : hits.length
                ? "命中片段 · " +
                  names[0] +
                  " · " +
                  excerpt(hits[0].body, remaining.join(" "))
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
  // 原结果已消失时先清除当前对象，用户明确移动或重新输入之前，Enter 不会误用下一项。
  const resultName = useMemo(() => rowLabels(results), [results]);
  const index =
    selected === undefined
      ? 0
      : results.findIndex((item) => item.key === selected);
  const active = results[index];
  const preview = useMemo(
    () =>
      active && active.kind !== "组合"
        ? compose([active.prompt], {})
        : undefined,
    [active],
  );
  const planFor = (item: Result) =>
    item.kind === "组合"
      ? appendPlan(item.ids, true)
      : appendPlan([item.prompt.id], false);
  const action =
    active?.kind === "组合"
      ? "使用整套组合"
      : preview && needsInput(preview)
        ? "填写后复制"
        : "直接复制结果";
  const initialMain = (item: Result) =>
    item.kind === "组合" && !selectedIds.length;
  const appendLabel = (item: Result, plan = planFor(item)) =>
    plan.blocked ||
    (plan.count === 0
      ? "改用本地版本"
      : item.kind === "组合"
        ? `追加 ${plan.count} 项`
        : selectedIds.length
          ? "追加"
          : "设为主提示词");

  useLayoutEffect(() => {
    const node = list.current;
    const row = node?.querySelector(".active");
    if (node && row) revealItem(node, row);
  }, [active]);
  const leave = (target: "fill" | "create", item?: Result) => {
    if (!suspend) return close();
    suspend(
      { query, key: item?.key, top: list.current?.scrollTop ?? 0 },
      target,
    );
  };
  const append = (item: Result) => {
    if (planFor(item).blocked) return;
    close();
    if (item.kind === "组合") appendCombo(item.ids);
    else appendPrompt(item.prompt);
  };
  const activate = (item: Result, edit = false) => {
    if (item.kind === "组合") {
      close();
      return useCombo(item.ids);
    }
    const result =
      item === active && preview ? preview : compose([item.prompt], {});
    if (edit || needsInput(result)) {
      leave("fill", item);
      fill(item.prompt);
    } else {
      close();
      copy(item.name, result.text, item.prompt);
    }
  };
  const change = (value: string) => {
    setQuery(value);
    setSelected(undefined);
  };
  return (
    <Modal
      title="统一搜索"
      returnTarget={returnTarget}
      close={close}
      wide
      onEscapeKeyDown={(event) => {
        if (!query) return;
        event.preventDefault();
        change("");
        input.current?.focus();
      }}
    >
      {/* 清词按钮仍按原顺序到达。仅首次从检索区向前进入结果时衔接活动行，行内及反向 Tab 不拦截。 */}
      <div
        className="shrink-0"
        onKeyDown={(event) => {
          if (
            event.key !== "Tab" ||
            event.shiftKey ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229 ||
            (query && event.target === input.current)
          )
            return;
          const target = list.current?.querySelector<HTMLButtonElement>(
            ".active .search-result-text",
          );
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <SearchInput
          inputRef={input}
          autoFocus
          placeholder="搜索提示词、组合或快捷追问，支持多个关键词"
          value={query}
          onKeyDown={(event) => {
            if (
              event.defaultPrevented ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              (event.shiftKey && event.key !== "Enter") ||
              (event.repeat && event.key === "Enter")
            )
              return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              if (results.length) {
                const next =
                  index < 0
                    ? step > 0
                      ? 0
                      : results.length - 1
                    : (index + step + results.length) % results.length;
                setSelected(results[next].key);
              }
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!active) return;
              if (event.shiftKey) append(active);
              else activate(active);
            }
          }}
          onChange={change}
        />
      </div>
      <p className="muted text-caption mt-2 flex flex-wrap justify-between gap-1">
        {query.trim()
          ? "多个关键词同时匹配"
          : "收藏、复制历史中的模板与组合、快捷追问"}
        {active && (
          <span>
            ↑↓ 选择 · Enter {action}
            {!planFor(active).blocked &&
              ` · Shift+Enter ${appendLabel(active)}${initialMain(active) ? "，首项为主提示词" : ""}`}
          </span>
        )}
      </p>
      {/* 每行有多个独立操作，使用具名分组保留原生按钮的 Tab 顺序。方向键仍以输入框为起点。 */}
      <div
        className="scroll search-results"
        ref={attachList}
        role="group"
        aria-label="搜索结果"
      >
        <span className="sr-only" role="status">
          {active
            ? `${resultName(active)}，在搜索框按 Enter ${action}${!planFor(active).blocked && initialMain(active) ? "，按 Shift+Enter 追加，首项设为主提示词" : ""}`
            : results.length
              ? "请重新选择结果"
              : "没有匹配内容"}
        </span>
        {results.map((item) => {
          const label = resultName(item);
          const Icon = icons[item.kind];
          const combo = item.kind === "组合";
          const plan = planFor(item);
          const addHint = plan.blocked
            ? plan.blocked === "已选"
              ? `已在${appendScope}中`
              : `${appendScope}没有可追加的兼容片段`
            : plan.versions
              ? `可新增 ${plan.count} 项，${plan.versions} 项需确认改用本地版本`
              : initialMain(item)
                ? `追加 ${plan.count} 项，首项设为${appendScope}主提示词，保留当前填写`
                : combo
                  ? `保留原内容，追加 ${plan.count} 项兼容片段到${appendScope}`
                  : selectedIds.length
                    ? `保留当前内容，追加到${appendScope}末尾`
                    : `设为${appendScope}主提示词`;
          return (
            <div
              key={item.key}
              className={"search-result " + (item === active ? "active" : "")}
              role="group"
              aria-label={label}
              aria-current={item === active ? "true" : undefined}
              aria-keyshortcuts={plan.blocked ? undefined : "Shift+Enter"}
              onFocusCapture={() => setSelected(item.key)}
              onMouseMove={() => {
                if (!list.current?.contains(document.activeElement))
                  setSelected(item.key);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  event.shiftKey &&
                  !event.defaultPrevented &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229 &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey
                ) {
                  event.preventDefault();
                  if (!event.repeat) append(item);
                }
              }}
            >
              <Icon aria-hidden className="muted shrink-0" />
              <HoverTip
                overflowOnly={!combo || !item.hits || item.hits.length <= 2}
                content={() =>
                  item.name +
                  "\n" +
                  (combo && item.hits?.length
                    ? "命中片段 · " + item.hits.join("、")
                    : item.preview)
                }
              >
                <button
                  className="search-result-text"
                  aria-label={label + " · " + item.kind}
                  aria-description={
                    combo
                      ? "使用整套组合，替换工作台"
                      : item === active
                        ? action + "，不修改工作台"
                        : "单独复制结果，必要时先填写"
                  }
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
              </HoverTip>
              {combo && (
                <HoverTip content="使用整套组合，替换工作台">
                  <button
                    aria-label={"使用 · " + label}
                    aria-description="使用整套组合，替换工作台"
                    className="mini"
                    onClick={() => activate(item)}
                  >
                    使用
                  </button>
                </HoverTip>
              )}
              <HoverTip content={addHint}>
                <button
                  className="mini"
                  aria-label={appendLabel(item, plan) + " · " + label}
                  aria-description={addHint}
                  disabled={!!plan.blocked}
                  onClick={() => append(item)}
                >
                  {appendLabel(item, plan)}
                </button>
              </HoverTip>
              {!combo && (
                <>
                  <IconButton
                    title={
                      item === active
                        ? action + "，不修改工作台"
                        : "复制结果，必填项未填或结果为空时先填写"
                    }
                    aria-label={"复制「" + label + "」"}
                    aria-description={
                      item === active
                        ? action + "，不修改工作台"
                        : "单独复制结果，必要时先填写"
                    }
                    onClick={() => activate(item)}
                  >
                    <Copy />
                  </IconButton>
                  <IconButton
                    title="填写后复制，不修改工作台"
                    aria-label={"填写「" + label + "」"}
                    aria-description="填写后复制，不修改工作台"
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
                  leave("create");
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
