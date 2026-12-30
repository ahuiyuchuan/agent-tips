/**
 * 只读的在线目录。搜索、排序和组合展开全部使用当前来源的一份目录快照，
 * 关键词、筛选和滚动位置只在本次运行期间按来源保存，绝不发给来源。
 * @author ahui
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BookPlus,
  BookOpen,
  Check,
  CircleAlert,
  CloudOff,
  Copy,
  Eye,
  ExternalLink,
  Layers,
  ListPlus,
  LoaderCircle,
  MessageSquareWarning,
  RefreshCw,
  SearchX,
  type LucideIcon,
} from "lucide-react";
import { onlineCategories as categories } from "../../lib/online/catalog";
import { excerpt } from "../../lib/fragmentSearch";
import { compose, linkKey } from "../../lib/prompts";
import type { SourceView } from "../../hooks/useOnlinePrompts";
import type {
  Catalog,
  OnlineItem,
  OnlinePrompt,
  OnlineStatus,
} from "../../lib/online/catalog";
import { HelpLink } from "./HelpLink";
import { Actions, Glyph } from "../ui";
import { rowLabels } from "../ui/row-labels";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { Highlight, SearchInput } from "../ui/search-input";
import { SegmentedControl } from "../ui/segmented-control";
import { Select } from "../ui/select";
import { onlineUsage, type OnlineActions } from "./onlineActions";
import { PromptDetailDialog } from "./PromptDetailDialog";

/** 每批只挂载一屏以上的条目，滚动接近底部时续显，键盘用户也可以显式加载。 */
const batch = 40;
const initial: SourceView = {
  query: "",
  category: "全部",
  kind: "all",
  sort: "featured",
  top: 0,
  limit: batch,
};
const filters = ["全部", ...categories].map((value) => ({
  value,
  label: value,
}));
const kinds = [
  ["all", "全部类型"],
  ["prompt", "提示词"],
  ["combo", "组合"],
] as const;
const sorts = [
  ["featured", "精选推荐"],
  ["createdAt", "最近新增"],
  ["updatedAt", "最近更新"],
] as const;

/** 列表、详情与工作台使用同一顺序；组合中仅用于依赖的模板不会成为独立的搜索结果。 */
function indexCatalog(catalog: Catalog) {
  const prompts = new Map(catalog.prompts.map((p) => [p.id, p]));
  const bodies = new Map(
    catalog.prompts.map((p) => [p.id, p.body.toLowerCase()]),
  );
  const fields = new Map(
    catalog.prompts.map((p) => {
      const { fields, usesNotes, required } = compose(
        [{ ...p, star: false }],
        {},
      );
      return [
        p.id,
        {
          editable: fields.length > 0 || usesNotes,
          zen: required.includes(linkKey),
        },
      ];
    }),
  );
  // 提示词与组合在目录中各自排序。首屏先展示一个组合，随后每五条穿插一套，
  // 使用户在默认视图即可发现两种用法。分别筛选时两组仍遵循维护者给出的顺序。
  const visible: OnlineItem[] = [];
  let shown = 0;
  let nextCombo = 0;
  for (const prompt of catalog.prompts) {
    if (prompt.dependencyOnly) continue;
    visible.push(prompt);
    if (shown % 5 === 0 && nextCombo < catalog.combinations.length)
      visible.push(catalog.combinations[nextCombo++]);
    shown++;
  }
  visible.push(...catalog.combinations.slice(nextCombo));
  return visible.map((item) => {
    const combo = "ids" in item;
    // 上游已校验引用完整性。按 ID 取值，禁止根据名称或本地库内容替换缺失依赖。
    const members = combo ? item.ids.map((id) => prompts.get(id)!) : [item];
    const variables = members.some((p) => fields.get(p.id)?.editable);
    const zen = members.some((p) => fields.get(p.id)?.zen);
    const details = [item.description, ...members.map((p) => p.name)]
      .join(" ")
      .toLowerCase();
    const tags = [
      item.category,
      "@" + item.author.replace(/^@/, ""),
      ...item.tags,
    ]
      .join(" ")
      .toLowerCase();
    const name = item.name.toLowerCase();
    // 复用单条小写正文，避免为引用同一条长文的每个组合再次拼接整份正文。
    const score = (word: string) =>
      name.includes(word)
        ? 8
        : tags.includes(word)
          ? 4
          : details.includes(word)
            ? 2
            : members.some((p) => bodies.get(p.id)!.includes(word))
              ? 1
              : 0;
    return {
      item,
      members,
      variables,
      zen,
      score,
      kind: combo ? "combo" : "prompt",
    };
  });
}

type Row = ReturnType<typeof indexCatalog>[number];

/**
 * 只对可见行解释标题、分类与署名之外的命中原因。使用目录原文，不能查询用户试填或本地工作台。
 * @param row 本次搜索已经命中的目录项及有序成员
 * @param query 未截短的原始查询，高亮上限不影响匹配和解释
 * @returns 原来的描述，或用于相同位置的简短提示
 */
function matchDescription({ item, members }: Row, query: string) {
  if (!query.trim()) return item.description;
  const combo = "ids" in item;
  const visible = [
    item.name,
    combo ? "" : item.category,
    "@" + item.author.replace(/^@/, ""),
  ]
    .join(" ")
    .toLowerCase();
  const words = [...new Set(query.trim().toLowerCase().split(/\s+/))].filter(
    (word) => !visible.includes(word),
  );
  const description = item.description.toLowerCase();
  if (!words.length || words.every((word) => description.includes(word)))
    return item.description;
  // 每个词至少有一处解释。名称已显示的词不重复列出，组合徽标没有显示分类，需在摘要里补上。
  const hints: string[] = [];
  const pending = new Set(words);
  const take = (text: string) => {
    const lower = text.toLowerCase();
    const matched: string[] = [];
    for (const word of pending) {
      if (!lower.includes(word)) continue;
      matched.push(word);
      pending.delete(word);
    }
    return matched;
  };
  if (combo && take(item.category).length)
    hints.push("分类 · " + item.category);
  const tags = item.tags.filter((tag) => take(tag).length);
  if (tags.length) hints.push("标签 · " + tags.join("、"));
  const inDescription = take(item.description);
  if (inDescription.length)
    hints.push(excerpt(item.description, inDescription.join(" ")));
  const names = members.filter((p) => take(p.name).length);
  if (names.length) hints.push("片段 · " + names.map((p) => p.name).join("、"));
  for (const p of members) {
    if (!pending.size) break;
    const found = take(p.body);
    if (found.length)
      hints.push(
        (combo ? p.name : "正文") + " · " + excerpt(p.body, found.join(" ")),
      );
  }
  return hints.join(" · ") || item.description;
}

/** 所有词同时命中。精选按相关度，指定日期时日期优先，同日再看相关度，同分保留目录原序。 */
function searchRows(rows: Row[], view: SourceView) {
  const words = [
    ...new Set(view.query.trim().toLowerCase().split(/\s+/).filter(Boolean)),
  ];
  const results: { row: Row; score: number }[] = [];
  for (const row of rows) {
    if (view.kind !== "all" && view.kind !== row.kind) continue;
    if (view.category !== "全部" && view.category !== row.item.category)
      continue;
    let total = 0;
    for (const word of words) {
      const score = row.score(word);
      if (!score) {
        total = -1;
        break;
      }
      total += score;
    }
    if (total >= 0) results.push({ row, score: total });
  }
  const date =
    view.sort === "createdAt" || view.sort === "updatedAt"
      ? view.sort
      : undefined;
  if (words.length || date)
    results.sort(
      (a, b) =>
        (date ? b.row.item[date].localeCompare(a.row.item[date]) : 0) ||
        b.score - a.score,
    );
  return results;
}

/** 标记已经保存的本地版本。列表中保留固定操作顺序，状态变化只替换对应的添加按钮。 */
function SaveControl({
  target,
  combo,
  status,
  save,
  busy,
}: {
  target: string;
  combo: boolean;
  status: OnlineStatus;
  save: () => void;
  busy: boolean;
}) {
  const add = status === "添加";
  const same = status === "已添加";
  const label = combo ? "添加到常用组合" : "添加到本地提示词库";
  const hint = busy
    ? "正在处理，请稍候"
    : add
      ? combo
        ? "保存整套组合及所需的提示词"
        : "保存一份可独立编辑的本地副本"
      : same
        ? "查看已保存的本地版本"
        : status === "本地已修改"
          ? "本地副本已修改，查看差异"
          : status === "存在差异"
            ? "在线和本地均有变化，查看差异"
            : "对比在线版本和本地版本";
  return (
    <HoverTip content={hint}>
      <button
        type="button"
        aria-label={(add ? label : status) + " · " + target}
        aria-description={hint}
        className={"btn online-save" + (same || add ? "" : " has-change")}
        disabled={busy}
        onClick={save}
      >
        {add ? <BookPlus /> : same && <Check />}
        {status}
      </button>
    </HoverTip>
  );
}

/** 来源及反馈仅打开用户已配置的站点。不给团队库拼接官方仓库链接，不附带试填值或关键词。 */
function OnlineRow({
  row,
  target,
  scope,
  hasMain,
  query,
  show,
  online,
  status,
  save,
  useItems,
  copy,
  busy,
}: OnlineActions & {
  row: Row;
  target: string;
  query: string;
  show: (trial: boolean) => void;
}) {
  const { item, members, zen, variables } = row;
  const description = useMemo(() => matchDescription(row, query), [row, query]);
  const highlight = query.length <= 160 ? query : "";
  const combo = "ids" in item;
  const hint = onlineUsage(
    members.length,
    combo,
    scope,
    hasMain,
    busy ? "正在处理，请稍候" : "",
  );
  const { source } = online;
  // 列表保留用途、使用条件和署名。收录时间、更新日期和版本可在详情中查看。
  const by = item.author.startsWith("@") ? item.author : "@" + item.author;
  const menu: [string, LucideIcon, () => void][] = [
    [
      "复制原文（保留变量）",
      Copy,
      () => copy(item.name, members.map((p) => p.body).join("\n\n")),
    ],
  ];
  if (variables) menu.push(["试填预览", Eye, () => show(true)]);
  if (source?.home)
    menu.push([
      "查看来源",
      ExternalLink,
      () =>
        void online.open(
          source.id === "official" && item.path ? "file" : "home",
          item,
        ),
    ]);
  if (source?.feedback)
    menu.push([
      "反馈问题",
      MessageSquareWarning,
      () => void online.open("feedback", item),
    ]);
  return (
    <div className="record online-row">
      {combo ? (
        <span className="glyph" data-type="规范">
          <Layers />
        </span>
      ) : (
        <Glyph category={item.category} />
      )}
      <HoverTip
        overflowOnly
        delay={320}
        content={() => [item.name, description, by].join("\n")}
      >
        <button
          type="button"
          className="online-summary"
          aria-label={"查看详情 · " + target}
          aria-description={
            (combo ? "组合 · " + members.length + " 条" : item.category) +
            (zen ? " · 需任务链接" : "") +
            " · " +
            by
          }
          onClick={() => show(false)}
          aria-haspopup="dialog"
        >
          <span className="flex items-center gap-2 min-w-0">
            <strong className="truncate">
              <Highlight text={item.name} query={highlight} />
            </strong>
            <span className="badge shrink-0">
              {combo ? "组合 · " + members.length + " 条" : item.category}
            </span>
            {zen && (
              <span className="shrink-0 text-caption muted">需任务链接</span>
            )}
            <span className="online-author truncate text-caption muted">
              {by}
            </span>
          </span>
          <span className="truncate text-caption online-description">
            <Highlight text={description} query={highlight} />
          </span>
        </button>
      </HoverTip>
      <div
        className="online-actions"
        role="group"
        aria-label={target + "的操作"}
      >
        <HoverTip content={hint.use}>
          <button
            type="button"
            className="btn"
            aria-label={"使用 · " + target}
            aria-description={hint.use}
            onClick={() => useItems(members, false, undefined, { owner: item })}
            disabled={busy}
          >
            使用
          </button>
        </HoverTip>
        <IconButton
          title={hint.append}
          aria-label={"追加到组合 · " + target}
          aria-description={hint.append}
          onClick={() => useItems(members, true, undefined, { owner: item })}
          disabled={busy}
        >
          <ListPlus />
        </IconButton>
        <SaveControl
          target={target}
          combo={combo}
          status={status(item)}
          save={() => save(item)}
          busy={busy}
        />
        <Actions promptMenu name={target} items={menu} disabled={busy} />
      </div>
    </div>
  );
}

interface Detail {
  item: OnlineItem;
  members: OnlinePrompt[];
  trial: boolean;
}

/** 按来源 ID 隔离筛选状态，组件随来源切换重建，异步刷新仅替换目录数据。 */
function SourceList({
  catalog,
  manage,
  sourceId,
  ...actions
}: OnlineActions & {
  catalog: Catalog;
  manage: (id?: string) => void;
  sourceId: string;
}) {
  const { online } = actions;
  const { views } = online;
  const [view, setView] = useState(() => views.get(sourceId) ?? { ...initial });
  const [detail, setDetail] = useState<Detail>();
  const scroll = useRef<HTMLDivElement>(null);
  const indexed = useMemo(() => indexCatalog(catalog), [catalog]);
  const matches = useMemo(() => searchRows(indexed, view), [indexed, view]);
  // 后台更新不能替换已试填的正文，也不应因无关条目更新而阻止本次操作。
  // 直接比较当前条目和有序依赖，即使自建来源误用了旧修订标识也不会混用两个版本。
  const latest =
    detail &&
    indexed.find(
      (row) =>
        row.item.id === detail.item.id &&
        "ids" in row.item === "ids" in detail.item,
    );
  const stale = useMemo(
    () =>
      !!detail &&
      (!latest ||
        JSON.stringify([detail.item, detail.members]) !==
          JSON.stringify([latest.item, latest.members])),
    [detail, latest],
  );
  const shown = useMemo(
    () => matches.slice(0, view.limit),
    [matches, view.limit],
  );
  const name = useMemo(
    () => rowLabels(shown.map(({ row }) => row.item)),
    [shown],
  );
  const filtered =
    !!view.query.trim() || view.kind !== "all" || view.category !== "全部";
  const update = (next: Partial<SourceView>) => {
    setView((last) => ({ ...last, top: 0, limit: batch, ...next }));
  };
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = view.top;
    views.set(sourceId, view);
  }, [view, views, sourceId]);
  const more = () =>
    setView((last) => ({
      ...last,
      top: scroll.current?.scrollTop ?? 0,
      limit: last.limit + batch,
    }));
  const checked = online.checkedAt
    ? new Date(online.checkedAt).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "";
  // 已有数据时，忙碌由页头刷新按钮和列表的 aria-busy 表示。统计、上次检查时间不切换布局。
  const state = online.preview
    ? "预览目录"
    : checked
      ? "上次检查 " + checked
      : "";
  return (
    <div className="page online-list">
      <div className="search-toolbar">
        <SearchInput
          placeholder="搜索提示词、组合、标签或贡献者"
          value={view.query}
          onChange={(query) => update({ query })}
        />
        <Select
          label="内容类型"
          value={view.kind}
          options={kinds}
          onChange={(kind) => update({ kind })}
        />
        <Select
          label="排序方式"
          value={view.sort}
          options={sorts}
          onChange={(sort) => update({ sort })}
        />
      </div>
      <div className="online-filter">
        <SegmentedControl
          label="在线提示词分类"
          className="filters"
          value={view.category}
          items={filters}
          onValueChange={(category) => update({ category })}
        />
        <span className="muted text-caption" role="status">
          {filtered ? "匹配 " + matches.length + " 项，" : ""}共{" "}
          {indexed.length} 项
          {state &&
            (checked && !online.preview ? (
              <span className="checked-time">{" · " + state}</span>
            ) : (
              " · " + state
            ))}
        </span>
      </div>
      {catalog.unsupported?.length ? (
        <div className="online-note text-caption" role="status">
          <CircleAlert />
          <span>
            当前版本暂不支持 {catalog.unsupported.length} 项的模板用途，已隐藏「
            {catalog.unsupported.slice(0, 2).join("」「")}」
            {catalog.unsupported.length > 2 ? "等" : ""}。请更新软件后查看。
          </span>
          {actions.onCheckUpdate && !online.error && (
            <button
              className="btn shrink-0"
              type="button"
              onClick={actions.onCheckUpdate}
            >
              检查更新
            </button>
          )}
        </div>
      ) : null}
      {online.error && (
        <div className="online-note text-caption" role="status">
          <CircleAlert />
          <span>
            {online.error} 正在显示
            {online.preview ? "预览目录" : "上次成功获取的内容"}。
          </span>
          <Recovery {...actions} manage={manage} />
        </div>
      )}
      {!detail && actions.copyFeedback}
      <div
        className="scroll grow library-records online-records"
        aria-busy={online.refreshing}
        ref={scroll}
        onScroll={({ currentTarget: box }) => {
          views.set(sourceId, { ...view, top: box.scrollTop });
          if (
            view.limit < matches.length &&
            box.scrollHeight - box.scrollTop - box.clientHeight < 240
          )
            more();
        }}
      >
        {shown.map(({ row }) => (
          <OnlineRow
            key={row.item.id}
            {...actions}
            row={row}
            target={name(row.item)}
            query={view.query}
            show={(trial) =>
              setDetail({
                item: row.item,
                members: row.members,
                trial,
              })
            }
          />
        ))}
        {view.limit < matches.length && (
          <button type="button" className="btn ghost mx-auto" onClick={more}>
            显示更多
          </button>
        )}
        {!matches.length &&
          (indexed.length > 0 || !catalog.unsupported?.length) && (
            <div className="empty online-empty">
              <SearchX />
              {indexed.length ? "没有匹配的内容" : "当前来源暂无内容"}
              {indexed.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => update({ ...initial, sort: view.sort })}
                >
                  清除筛选
                </button>
              )}
            </div>
          )}
      </div>
      {detail && (
        <PromptDetailDialog
          {...actions}
          item={detail.item}
          members={detail.members}
          trial={detail.trial}
          stale={stale}
          latest={latest}
          replace={(item, members) => setDetail({ ...detail, item, members })}
          close={() => setDetail(undefined)}
        />
      )}
    </div>
  );
}

/** 每次都从当前来源推导可用操作，官方配置只读，认证错误也不把企业信息带到公共站点。 */
function Recovery({
  online,
  manage,
  onCheckUpdate,
}: OnlineActions & { manage: (id?: string) => void }) {
  const { source, errorKind: kind } = online;
  const custom = source && source.id !== "official";
  const edit = custom && (
    <button
      type="button"
      disabled={online.busy}
      className="btn"
      onClick={() => manage(source.id)}
    >
      编辑来源
    </button>
  );
  const retry = (
    <button
      type="button"
      disabled={online.refreshing || online.busy}
      className="btn"
      onClick={online.refresh}
    >
      <RefreshCw />
      重新获取
    </button>
  );
  const auth = source?.auth;
  return (
    <div className="online-recovery">
      {kind === "VERSION" && onCheckUpdate ? (
        <button type="button" className="btn" onClick={onCheckUpdate}>
          检查更新
        </button>
      ) : kind === "HTTP" ? (
        <>
          {edit}
          <HelpLink target="http">了解接入要求</HelpLink>
        </>
      ) : kind === "FORMAT" || kind === "SIZE" ? (
        <>
          <HelpLink target="format">格式说明</HelpLink>
          {edit || retry}
        </>
      ) : custom &&
        auth &&
        auth !== "none" &&
        (kind === "AUTH" || kind === "DENIED" || kind === "TOKEN") ? (
        <>
          {edit}
          <HelpLink target={auth}>如何申请令牌</HelpLink>
        </>
      ) : (
        <>
          {retry}
          {edit}
        </>
      )}
    </div>
  );
}

/**
 * 已有目录时刷新不卸载列表，错误保留在页内。停用或身份失效时不展示受限内容。
 * @param props 在线库状态、当前页签可见性、管理入口及工作台动作。
 * @returns 当前来源的结果列表或可恢复状态。
 */
export function OnlinePromptList({
  active,
  manage,
  ...actions
}: OnlineActions & { active: boolean; manage: (id?: string) => void }) {
  const { online } = actions;
  const { source, settings, catalog, loading, refreshing, error } = online;
  if (!active) return null;
  if (settings?.enabled && source && catalog)
    return (
      <SourceList
        key={source.id}
        sourceId={source.id}
        catalog={catalog}
        manage={manage}
        {...actions}
      />
    );
  const disabled = settings?.enabled === false;
  const pending = !disabled && (loading || refreshing || (!settings && !error));
  return (
    <div className="empty online-empty" role="status">
      {actions.copyFeedback}
      {pending ? (
        <LoaderCircle className="animate-spin" />
      ) : disabled ? (
        <CloudOff />
      ) : error ? (
        <CircleAlert />
      ) : (
        <BookOpen />
      )}
      <strong>
        {pending
          ? "正在获取在线提示词…"
          : disabled
            ? "在线提示词库已关闭"
            : error
              ? "暂时无法获取目录"
              : "尚未获取在线目录"}
      </strong>
      {!disabled && !pending && error && <p>{error}</p>}
      {!pending && !disabled && error && (
        <Recovery {...actions} manage={manage} />
      )}
      {disabled && <p>可在右上角的「管理来源」中启用。</p>}
      {!pending && !disabled && !error && (
        <p>点击右上角的刷新按钮获取当前目录。</p>
      )}
    </div>
  );
}
