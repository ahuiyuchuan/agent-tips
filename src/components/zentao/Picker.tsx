/**
 * 两个入口共享同一选择区。列表只查询服务端指定的下一页，筛选与排序限定在已加载记录。
 * @author ahui
 */
import { Checkbox } from "../ui/checkbox";
import { isPassivePreview } from "../Composer";
import { BatchPreview } from "./BatchPreview";
import { Modal } from "../ui";
import { SegmentedControl } from "../ui/segmented-control";
import { TicketRow } from "./TicketRow";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { HelpTip } from "../ui/HelpTip";
import { SearchInput } from "../ui/search-input";
import {
  useMemo,
  useDeferredValue,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { resolveScenario, promptsById } from "../../lib/scenarios";
import { TicketList } from "./TicketList";
import { TicketPrompt, type Apply, type TicketCopy } from "./TicketPrompt";
import { type Sort } from "../../hooks/useZentao";
import {
  Maximize2,
  MessageSquarePlus,
  Link2,
  Copy,
  RefreshCw,
  ChevronDown,
  ChevronUp,
} from "lucide-react";

import { compose, linkKey, type Library, type Prompt } from "../../lib/prompts";
import {
  kinds,
  names,
  statusLabel,
  recommend,
  mergeTickets,
  renderBatch,
  type Ticket,
} from "../../lib/zentao";
import { Select } from "../ui/select";
import { type Zen } from "../../hooks/useZentao";
interface Props {
  zen: Zen;
  data: Library;
  chosen: Prompt[];
  settings: () => void;

  busy: boolean;
  reviewFirst: boolean;
  quick?: boolean;
  expand?: () => void;
  copy: TicketCopy;
  apply: Apply;
  associate: (items: Ticket[], done?: () => void) => void;
}
const project = (t: Ticket) => t.project || t.product || t.execution || "";
const labels = { project: "项目", status: "状态", priority: "优先级" };
const fields = Object.keys(labels) as (keyof typeof labels)[];
const empty = { project: "", status: "", priority: "" };

/** 页面与弹层只改变容器大小，选择、规则推荐和导入行为完全相同。 */
export function Picker({
  zen: z,
  data,
  chosen,
  settings,
  apply,
  associate,
  busy,
  reviewFirst,
  quick,
  expand,
  copy,
}: Props) {
  const { kind, setKind, selected, setSelected, session, data: list } = z;
  const { query, filter, recentOnly } = z.views[kind];
  const {
    sort,
    showSelected: show,
    setShowSelected: setShow,
    approved,
    setApproved,
    updateView,
  } = z;
  const search = query.trim().toLowerCase();
  const deferred = useDeferredValue(kind + ":" + search);
  const term = deferred.startsWith(kind + ":")
    ? deferred.slice(kind.length + 1)
    : search;
  const details = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState(false);
  const [pending, setPending] = useState<string[]>();
  // 部分取消选择只移除目标，不将待确认前的旧快照写回新列表。
  const change = (next: Ticket[]) => {
    const keep = new Set(next.map((t) => t.link));
    if (
      (!next.length && z.supplement.trim()) ||
      selected.some((t) => t.note?.trim() && !keep.has(t.link))
    )
      setPending([...keep]);
    else setSelected(next);
  };
  const [single, setSingle] = useState<{
    ticket: Ticket;
    action: "scene" | "note" | "add" | "copy";
  }>();
  const stale = !!z.error || z.expired || z.busy || !list;
  // 切换类型或从浮层展开后按各自的滚动位置复原。搜索和筛选从首条结果开始。
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = z.scrolls.current[kind];
  }, [kind, term, filter, recentOnly, sort]);
  const rows: Ticket[] = useMemo(
    () =>
      (kind === "task" ? list?.tasks : list?.bugs)?.map((t) => ({
        ...t,
        kind,
      })) ?? [],
    [list, kind],
  );
  const total = kind === "task" ? list?.task_total : list?.bug_total;
  const value = (t: Ticket, k: keyof typeof labels) =>
    k === "project" ? project(t) : k === "status" ? statusLabel(t) : t[k];
  const recent = z.recent.filter((t) => t.kind === kind);
  const found = (recentOnly ? recent : rows)
    .filter(
      (t) =>
        ("#" + t.id + " " + t.title).toLowerCase().includes(term) &&
        fields.every((k) => !filter[k] || filter[k] === value(t, k)),
    )
    .sort((a, b) =>
      recentOnly
        ? 0
        : sort === "priority"
          ? Number(a.priority || 99) - Number(b.priority || 99)
          : sort === "deadline"
            ? (a.deadline || "~").localeCompare(b.deadline || "~")
            : b.id - a.id,
    );
  const eligible = found.filter((t) => !t.warning);
  const checked = new Set(selected.map((t) => t.link));
  const all = eligible.length > 0 && eligible.every((t) => checked.has(t.link));
  const toggle = (items: Ticket[], on: boolean) => {
    const links = new Set(items.map((t) => t.link));
    change(
      on
        ? mergeTickets(
            selected,
            items.filter((item) => !checked.has(item.link)),
          )
        : selected.filter((t) => !links.has(t.link)),
    );
  };
  const match = recommend(selected, data.integration.rules);
  const groups = kinds
    .filter((k) => selected.some((t) => t.kind === k))
    .map((k) => ({
      k,
      ...resolveScenario(data, k, selected, z.choices[k], chosen),
    }));
  const signature = JSON.stringify(
    selected.map((t) => [t.link, t.project, t.product, t.execution, t.title]),
  );
  const needsApproval =
    match.cross ||
    match.choices.length > 1 ||
    (match.unmatched && match.choices.length > 0);
  // 跨项目的范围确认对两种路径都有效；单纯追加不依赖推荐场景或模板必填项。
  const cannotAssociate =
    busy ||
    stale ||
    selected.some((t) => t.warning) ||
    (match.cross && signature !== approved);
  const blocked =
    cannotAssociate ||
    groups.some((g) => !g.option) ||
    (needsApproval && signature !== approved);
  // 带有未填写变量或旧草稿时先进入工作台，避免按钮承诺了尚不可执行的复制。
  const previewOnly =
    reviewFirst ||
    groups.length > 1 ||
    groups.some((g) => {
      const ids = g.option?.ids ?? [];
      const result = compose(promptsById(data.prompts, ids), {});
      return result.conflict || result.missing.some((key) => key !== linkKey);
    });
  // 悬停和实际复制按同一组输入判断是否需要先填写，不为整页预先构建所有场景和正文。
  const singlePreview = (ticket: Ticket) => {
    const { option, uncertain } = resolveScenario(
      data,
      ticket.kind,
      [ticket],
      "",
    );
    const prompts = promptsById(data.prompts, option?.ids ?? []);
    const one = { items: [ticket], secondary: [] };
    const output = renderBatch(prompts, {}, one, data.prompts, "all");
    const ready =
      !uncertain &&
      !output.errors.length &&
      !output.missing.length &&
      !output.conflict;
    return { option, uncertain, prompts, one, output, ready };
  };
  const runSingle = (
    ticket: Ticket,
    action: "scene" | "note" | "add" | "copy" | "associate",
  ) => {
    if (stale || busy || ticket.warning) return;
    if (action === "associate") {
      associate([selected.find((t) => t.link === ticket.link) ?? ticket]);
      return;
    }
    const { option, uncertain, prompts, one, output, ready } =
      singlePreview(ticket);
    if (action === "copy" && option && ready) {
      // 快捷复制跳过单条预览，仍须沿用同一条只读来源判断。
      copy(
        option.name,
        output.text,
        [ticket],
        undefined,
        isPassivePreview(output.segments, prompts),
      );
    } else if (action === "add" && option && !uncertain)
      apply(one, option.ids, false);
    else setSingle({ ticket, action });
  };
  const send = (quick: boolean) => {
    if (!blocked && groups.length)
      apply(
        {
          items: selected,
          secondary: groups[1]?.option?.ids ?? [],
        },
        groups[0].option!.ids,
        quick,
        z.supplement,
      );
  };
  if (!session)
    return (
      <div className="empty">
        <p>
          {z.connecting
            ? "正在认证，请稍候…"
            : z.error || "连接禅道后，可选择指派给你的任务和 Bug。"}
        </p>
        <button className="btn primary mx-auto mt-4" onClick={settings}>
          前往禅道连接
        </button>
      </div>
    );
  return (
    <div className="zen-panel">
      {pending && (
        <Modal title="移除已填写的选择？" close={() => setPending(undefined)}>
          <p className="muted mb-4">
            所移除工单的单项说明将一同清除。取消全部时也会清除本批说明，工作台不受影响。
          </p>
          <div className="buttons">
            <button
              data-initial-focus
              className="btn"
              onClick={() => setPending(undefined)}
            >
              取消
            </button>
            <button
              className="btn danger"
              onClick={() => {
                setSelected(selected.filter((t) => pending.includes(t.link)));
                setPending(undefined);
              }}
            >
              确认移除
            </button>
          </div>
        </Modal>
      )}
      {preview && groups[0]?.option && (
        <BatchPreview
          batch={{
            items: selected,
            secondary: groups[1]?.option?.ids ?? [],
          }}
          primary={promptsById(data.prompts, groups[0].option.ids)}
          library={data.prompts}
          zen={z}
          busy={busy}
          copy={copy}
          close={() => setPreview(false)}
        />
      )}
      {single && (
        <TicketPrompt
          key={single.ticket.link}
          {...single}
          data={data}
          busy={busy}
          zen={z}
          close={() => setSingle(undefined)}
          copy={copy}
          apply={apply}
          associate={associate}
        />
      )}
      <div className="flex items-center gap-2">
        <SegmentedControl
          label="待办类型"
          className="stage-list"
          value={kind}
          items={kinds.map((k) => ({
            value: k,
            label:
              names[k] +
              " · " +
              ((k === "task" ? list?.task_total : list?.bug_total) ?? "—"),
          }))}
          onValueChange={setKind}
        />
        <HelpTip title="多个工单如何组合使用">
          勾选后可调整同类工单顺序并填写单项说明。仅关联会追加到预览末尾，套用场景会带入对应提示词。任务和
          Bug 可分组预览。
        </HelpTip>
        <span className="muted truncate ml-auto">
          指派给我 · {session.name} ({session.account})
        </span>
        {quick && (
          <IconButton title="展开至我的禅道" onClick={expand}>
            <Maximize2 />
          </IconButton>
        )}
        <HoverTip content={z.busy ? "正在刷新任务和 Bug" : "刷新任务和 Bug"}>
          <button
            className="btn"
            disabled={z.busy}
            onClick={() => z.load("refresh")}
          >
            <RefreshCw className={z.busy ? "animate-spin" : ""} />
            刷新
          </button>
        </HoverTip>
      </div>
      <div className="zen-filters">
        <SearchInput
          placeholder="搜索编号或标题"
          value={query}
          onChange={(query) => updateView({ query })}
        />
        {fields.map((k) => (
          <Select
            key={k}
            label={labels[k]}
            value={filter[k]}
            onChange={(v) => updateView({ filter: { ...filter, [k]: v } })}
            options={[
              ["", "全部" + labels[k]],
              ...[
                ...new Set(
                  [...rows.map((t) => value(t, k)), filter[k]].filter(Boolean),
                ),
              ].map((v) => [v, k === "priority" ? "P" + v : v] as const),
            ]}
          />
        ))}
        <Select
          label="排序"
          value={sort}
          disabled={recentOnly}
          onChange={(v) => {
            z.setSort(v as Sort);
            z.scrolls.current[kind] = 0;
          }}
          options={[
            ["id", "编号倒序"],
            ["priority", "优先级"],
            ["deadline", "截止时间"],
          ]}
        />
      </div>
      {(z.error || (z.expired && z.busy)) && (
        <div
          className={z.error ? "danger" : "muted text-caption"}
          role="status"
        >
          {z.error || "正在自动更新工单列表，暂时显示上次结果…"}
        </div>
      )}
      <div className="flex items-center gap-2 muted text-caption">
        <label>
          <Checkbox
            checked={all}
            mixed={!all && found.some((t) => checked.has(t.link))}
            disabled={
              !eligible.length || stale || query.trim().toLowerCase() !== term
            }
            onChange={() => toggle(eligible, !all)}
          />{" "}
          {all ? "取消全选当前显示" : "全选当前显示"} ({eligible.length})
        </label>
        <span>
          {recentOnly
            ? "最近使用 " + recent.length + " 条"
            : "仅筛选已加载 " + rows.length + " / " + (total ?? "—") + " 条"}
        </span>
        {(!!recent.length || recentOnly) && (
          <button
            className="mini accent"
            aria-pressed={recentOnly}
            onClick={() => updateView({ recentOnly: !recentOnly })}
          >
            {recentOnly ? "返回全部" : "最近使用"}
          </button>
        )}
        {(query || Object.values(filter).some(Boolean)) && (
          <button
            className="mini"
            onClick={() => updateView({ query: "", filter: empty })}
          >
            重置筛选
          </button>
        )}
        {list && (
          <span className="ml-auto">
            更新于 {new Date(list.time).toLocaleTimeString()}
          </span>
        )}
      </div>
      <div
        ref={viewport}
        className="scroll grow"
        onScroll={(e) => {
          z.scrolls.current[kind] = e.currentTarget.scrollTop;
        }}
      >
        {found.map((t) => (
          <TicketRow
            disabled={busy || stale || !!t.warning || term !== search}
            run={(action) => runSingle(t, action)}
            hint={() => {
              const { option, uncertain, ready } = singlePreview(t);
              if (!option || uncertain) return "先选择场景，再复制本条提示词";
              return (
                (ready ? "复制本条提示词 · " : "先核对内容，再复制 · ") +
                option.name
              );
            }}
            key={t.link}
            ticket={t}
            generation={session.generation}
            checked={checked.has(t.link)}
            toggle={(on) => toggle([t], on)}
          />
        ))}
        {!found.length && (
          <div className="empty">
            {z.busy
              ? "正在加载…"
              : z.error
                ? "暂时无法读取列表"
                : total === 0
                  ? "暂无待处理" + names[kind]
                  : "已加载范围内没有匹配项"}
          </div>
        )}
        {!recentOnly && list && rows.length < (total ?? 0) && (
          <button
            disabled={stale}
            className="btn mx-auto my-2"
            onClick={() => z.load("more")}
          >
            加载下一页
          </button>
        )}
      </div>
      {!!selected.length && (
        <div className="zen-actions">
          <div className="flex items-center gap-3">
            <HoverTip
              content={
                show ? "收起已选工单" : "展开已选工单，调整顺序和单项说明"
              }
            >
              <button
                className="mini"
                aria-expanded={show}
                onClick={() => setShow(!show)}
              >
                已选 {selected.length} · 排序与单项说明{" "}
                {show ? <ChevronUp /> : <ChevronDown />}
              </button>
            </HoverTip>
            <button
              className="mini"
              onClick={() => {
                change([]);
              }}
            >
              清空选择
            </button>
          </div>
          <div ref={details} className="scroll zen-details">
            {(show || selected.some((t) => t.warning)) && (
              <TicketList
                items={selected}
                change={change}
                generation={session.generation}
                disabled={stale}
              />
            )}
            <div className="muted text-caption break-words">
              {match.choices.length
                ? "建议核实 " + match.choices.map((r) => r.name).join(" / ")
                : "未匹配项目，请自行选用组合"}
              {match.unmatched && match.choices.length > 0
                ? " · 部分未匹配"
                : ""}{" "}
              {needsApproval && (
                <label className="accent">
                  <Checkbox
                    checked={signature === approved}
                    onChange={(e) =>
                      setApproved(e.target.checked ? signature : "")
                    }
                  />{" "}
                  跨项目或多项匹配，确认合并处理
                </label>
              )}
            </div>
            {groups.map(({ k, options, option }) => (
              <div key={k} className="flex gap-2 items-center">
                <strong className="shrink-0">{names[k]}</strong>
                <Select
                  className="!w-2/5"
                  label={names[k] + "使用场景"}
                  value={option?.key ?? ""}
                  onChange={(v) => z.setChoices({ ...z.choices, [k]: v })}
                  placeholder="请选择场景"
                  options={options.map((o) => [o.key, o.name])}
                />
                {!option ? (
                  <span className="text-caption danger flex-1">
                    {options.length
                      ? "没有适用的默认场景，请手动选择"
                      : "请先在提示词库创建可用提示词"}
                  </span>
                ) : (
                  (option.ids.length > 1 || option.key.startsWith("c:")) && (
                    <span className="text-caption muted flex-1 break-words">
                      {option.ids
                        .map(
                          (id) => data.prompts.find((p) => p.id === id)?.name,
                        )
                        .join(" + ")}
                    </span>
                  )
                )}
              </div>
            ))}
            {(show || z.supplement) && (
              <textarea
                className="field"
                rows={2}
                placeholder="本批补充说明（选填）"
                value={z.supplement}
                onChange={(e) => z.setSupplement(e.target.value)}
              />
            )}
          </div>
          <div className="buttons">
            {!show && !z.supplement && (
              <button
                className="mini mr-auto"
                onClick={() => {
                  setShow(true);
                  requestAnimationFrame(() =>
                    details.current
                      ?.querySelector<HTMLTextAreaElement>(":scope > textarea")
                      ?.focus(),
                  );
                }}
              >
                <MessageSquarePlus />
                补充说明
              </button>
            )}
            <HoverTip content="保留工作台内容，在预览末尾追加编号、标题、链接和单项说明">
              <button
                className="btn"
                disabled={cannotAssociate}
                onClick={() => associate(selected)}
              >
                <Link2 />
                仅关联工单
              </button>
            </HoverTip>
            <HoverTip content="预览并复制已选工单，不修改工作台">
              <button
                disabled={blocked}
                className="btn"
                onClick={() => setPreview(true)}
              >
                独立预览
              </button>
            </HoverTip>
            {!previewOnly && (
              <button
                disabled={blocked}
                className="btn"
                onClick={() => send(false)}
              >
                套用场景
              </button>
            )}
            <button
              disabled={blocked}
              className="btn primary"
              onClick={() => send(!previewOnly)}
            >
              {!previewOnly && <Copy />}
              {groups.length > 1
                ? "套用场景并分组预览"
                : previewOnly
                  ? "套用场景并预览"
                  : "直接复制"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
