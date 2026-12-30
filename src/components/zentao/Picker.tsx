/**
 * 两个入口共享同一选择区。列表只查询服务端指定的下一页，筛选与排序限定在已加载记录。
 * @author ahui
 */
import { NoteField } from "../References";
import { Checkbox } from "../ui/checkbox";
import { isPassivePreview } from "../Composer";
import { BatchPreview } from "./BatchPreview";
import { Modal } from "../ui";
import { SegmentedControl } from "../ui/segmented-control";
import { TicketRow } from "./TicketRow";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { HelpTip } from "../ui/HelpTip";
import { revealItem } from "../ui/scroll";
import { SearchInput } from "../ui/search-input";
import {
  useMemo,
  useDeferredValue,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { resolveScenario, promptsById } from "../../lib/scenarios";
import { useListFocus } from "../../hooks/useRowAnchor";
import { adjacentNote, TicketList } from "./TicketList";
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
  ticketField,
  matchesTicket,
  ticketKey,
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
  /** 面板与独立预览只显示一处补记动作，不能透过弹层操作底层。 */
  copyFeedback?: React.ReactNode;
  copy: TicketCopy;
  apply: Apply;
  associate: (items: Ticket[], done?: () => void, omitted?: string[]) => void;
}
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
  copyFeedback,
  copy,
}: Props) {
  const { kind, setKind, selected, setSelected, session, data: list } = z;
  const { query, filter } = z.views[kind];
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
  // 预览填写属于打开时明确选中的场景。刷新可更新已选工单及其授权，不能因推荐变化
  // 换掉正在填写的模板。只保留 ID 和已核实范围，正文仍从当前可用库中解析。
  const [preview, setPreview] = useState<{
    groups: string[][];
    signature: string;
  }>();
  const searchInput = useRef<HTMLInputElement>(null);
  const returnTo = useListFocus();
  const [pending, setPending] = useState<{
    links: string[];
    fromSelection: boolean;
  }>();
  const commitSelection = (next: Ticket[], fromSelection: boolean) => {
    // 从待办行取消勾选时仍可操作原行。只有卸载中的已选区需要另找入口。
    if (fromSelection && next.length < selected.length) {
      const original = selected.find((t) => t.kind === kind);
      returnTo(() => {
        const rows = viewport.current;
        const visible =
          original &&
          rows?.querySelector<HTMLElement>(
            '[data-issue="' + original.id + '"]',
          );
        return (
          adjacentNote(details.current, selected, next) ??
          visible ??
          rows?.querySelector<HTMLElement>("[data-issue]") ??
          searchInput.current
        );
      });
    }
    setSelected(next);
  };
  // 部分取消选择只移除目标，不将待确认前的旧快照写回新列表。
  const change = (next: Ticket[], fromSelection = true) => {
    const keep = new Set(next.map((t) => t.link));
    if (
      (!next.length && z.supplement.trim()) ||
      selected.some((t) => t.note?.trim() && !keep.has(t.link))
    )
      setPending({ links: [...keep], fromSelection });
    else {
      const target =
        next.length > selected.length
          ? next.find((t) => !selected.includes(t))
          : selected.find((t) => !keep.has(t.link));
      if (
        target &&
        Math.abs(next.length - selected.length) === 1 &&
        target.kind === kind
      )
        pendingRow.current =
          viewport.current?.querySelector<HTMLElement>(
            '[data-issue="' + target.id + '"]',
          ) ?? null;
      commitSelection(next, fromSelection);
    }
  };
  const [single, setSingle] = useState<{
    ticket: Ticket;
    action: "scene" | "note" | "add" | "copy";
  }>();
  const stale = !!z.error || z.expired || z.busy || !list;
  // 仅在当前类型主动搜索、筛选或调整排序后显露精确编号。列表顺序、选择和输入焦点不变，
  // 后台刷新、从浮层展开或切回原类型时按各自的滚动记录恢复，不反复把用户拉回命中项。
  const previousView = useRef({ kind, term, filter, sort });
  useLayoutEffect(() => {
    const prior = previousView.current;
    previousView.current = { kind, term, filter, sort };
    const root = viewport.current;
    if (!root) return;
    root.scrollTop = z.scrolls.current[kind];
    if (
      prior.kind === kind &&
      (prior.term !== term || prior.filter !== filter || prior.sort !== sort) &&
      /^#?\d+$/.test(term)
    ) {
      const exact = root
        .querySelector<HTMLElement>(".ticket mark")
        ?.closest<HTMLElement>(".ticket");
      if (exact) revealItem(root, exact);
    }
  }, [kind, term, filter, sort]);
  const rows: Ticket[] = useMemo(
    () =>
      (kind === "task" ? list?.tasks : list?.bugs)?.map((t) => ({
        ...t,
        kind,
      })) ?? [],
    [list, kind],
  );
  const total = kind === "task" ? list?.task_total : list?.bug_total;
  const found = rows
    .filter((t) => matchesTicket(t, term, filter))
    .sort((a, b) =>
      sort === "priority"
        ? Number(a.priority || 99) - Number(b.priority || 99)
        : sort === "deadline"
          ? (a.deadline || "~").localeCompare(b.deadline || "~")
          : b.id - a.id,
    );
  // 列表行本身不携带选择区的说明和待核实标记。所有单条入口先按同一身份找回本条，
  // 不借用其他工单、本批说明或工作台变量。
  const selectedByKey = new Map(
    session ? selected.map((t) => [ticketKey(session, t), t]) : [],
  );
  const rowTicket = (ticket: Ticket) =>
    (session && selectedByKey.get(ticketKey(session, ticket))) ?? ticket;
  const eligible = found.filter((t) => !rowTicket(t).warning);
  const checked = new Set(selected.map((t) => t.link));
  const all = eligible.length > 0 && eligible.every((t) => checked.has(t.link));
  // 新增已选区或混合分组会缩小结果区。只在本次操作提交后补滚被裁的那一行，
  // 不监听之后的滚动和筛选，避免用户主动离开后又被拉回。
  const pendingRow = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const row = pendingRow.current,
      root = viewport.current;
    pendingRow.current = null;
    if (
      !root ||
      !row ||
      !root.contains(row) ||
      (document.activeElement !== document.body &&
        !row.contains(document.activeElement))
    )
      return;
    const bounds = root.getBoundingClientRect();
    const position = row.getBoundingClientRect();
    if (position.top < bounds.top || position.bottom > bounds.bottom)
      row.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected, kind, show]);
  const toggle = (items: Ticket[], on: boolean) => {
    const links = new Set(items.map((t) => t.link));
    change(
      on
        ? mergeTickets(
            selected,
            items.filter((item) => !checked.has(item.link)),
          )
        : selected.filter((t) => !links.has(t.link)),
      false,
    );
  };
  const match = recommend(selected, data.integration.rules);
  const groups = kinds
    .filter((k) => selected.some((t) => t.kind === k))
    .map((k) => ({
      k,
      ...resolveScenario(data, k, selected, z.choices[k], chosen),
    }));
  const scenarioIds = groups.map((g) => g.option?.ids ?? []);
  const signature = JSON.stringify(
    selected.map((t) => [t.link, t.project, t.product, t.execution, t.title]),
  );
  const needsApproval =
    match.cross ||
    match.choices.length > 1 ||
    (match.unmatched && match.choices.length > 0);
  // 刷新可能改变已批准的范围。独立预览和面板共用一份确认及同一个范围签名。
  const approval = needsApproval && (
    <label className="accent">
      <Checkbox
        checked={signature === approved}
        disabled={busy || stale || selected.some((t) => t.warning)}
        onChange={(e) => setApproved(e.target.checked ? signature : "")}
      />{" "}
      跨项目或多项匹配，确认合并处理
    </label>
  );
  // 跨项目的范围确认对两种路径都有效；单纯追加不依赖推荐场景或模板必填项。
  const warnings = selected.filter((t) => t.warning);
  // 总数来自两类已选，当前可见只取当前类型已加载且通过筛选的交集。
  const selectionSummary =
    "面板已选 " +
    selected.length +
    " 条，当前可见 " +
    found.filter((t) => checked.has(t.link)).length +
    "，需核实 " +
    (z.error || z.expired ? selected.length : warnings.length);
  const associationReason = busy
    ? "正在处理上一项操作"
    : z.busy
      ? "正在核实工单，请稍候"
      : z.error ||
        (z.expired || !list
          ? "请先刷新核实列表"
          : warnings.length
            ? warnings[0].warning
            : match.cross && signature !== approved
              ? "请确认跨项目合并范围"
              : "");
  const scenarioReason =
    associationReason ||
    (groups.some((g) => !g.option)
      ? "请先选择适用的场景"
      : needsApproval && signature !== approved
        ? "请确认多项匹配的合并范围"
        : "");
  const cannotAssociate = !!associationReason;
  const blocked = !!scenarioReason;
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
  const singlePreview = (row: Ticket) => {
    const ticket = rowTicket(row);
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
    ticket = rowTicket(ticket);
    if (stale || busy || ticket.warning) return;
    if (action === "associate") {
      associate([ticket]);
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
        undefined,
        { segments: output.segments },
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
        {copyFeedback}
        <button className="btn primary mx-auto mt-4" onClick={settings}>
          前往任务来源
        </button>
      </div>
    );
  return (
    <div className="zen-panel">
      {pending && (
        <Modal
          confirmation="danger"
          title="移除已填写的选择？"
          close={() => setPending(undefined)}
        >
          <p className="muted mb-4">
            所移除工单的本条补充说明将一同清除。取消全部时也会清除本批补充说明，工作台不受影响。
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
                commitSelection(
                  selected.filter((t) => pending.links.includes(t.link)),
                  pending.fromSelection,
                );
                setPending(undefined);
              }}
            >
              确认移除
            </button>
          </div>
        </Modal>
      )}
      {preview && (
        <BatchPreview
          batch={{
            items: selected,
            secondary: preview.groups[1] ?? [],
          }}
          primary={promptsById(data.prompts, preview.groups[0])}
          recommendationChanged={
            JSON.stringify(preview.groups) !== JSON.stringify(scenarioIds)
          }
          scopeReview={
            approval &&
            (signature !== preview.signature || signature !== approved)
              ? { confirmed: signature === approved, control: approval }
              : undefined
          }
          library={data.prompts}
          zen={z}
          busy={busy}
          copyFeedback={copyFeedback}
          copy={copy}
          close={() => setPreview(undefined)}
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
          copyFeedback={copyFeedback}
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
          Bug 可分组预览。右键工单或按 Shift + F10 可操作单条。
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
            aria-busy={z.busy}
            onClick={() => z.load("refresh")}
          >
            <RefreshCw className={z.busy ? "animate-spin" : ""} />
            刷新
          </button>
        </HoverTip>
      </div>
      <div className="zen-filters">
        <SearchInput
          inputRef={searchInput}
          placeholder="搜索编号或标题"
          value={query}
          onChange={(query) => updateView({ query })}
        />
        {fields.map((k) => (
          <Select
            key={k}
            label={labels[k]}
            value={z.restricted ? "" : filter[k]}
            disabled={z.restricted}
            onChange={(v) => updateView({ filter: { ...filter, [k]: v } })}
            options={[
              ["", "全部" + labels[k]],
              ...[
                ...new Set(
                  [
                    ...rows.map((t) => ticketField(t, k)),
                    z.restricted ? "" : filter[k],
                  ].filter(Boolean),
                ),
              ].map((v) => [v, k === "priority" ? "P" + v : v] as const),
            ]}
          />
        ))}
        <Select
          label="排序"
          value={sort}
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
      {z.error && (
        <div className="danger" role="status">
          {z.error}
        </div>
      )}
      {!preview && !single && copyFeedback}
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
          仅筛选已加载 {rows.length} / {total ?? "—"} 条
        </span>
        {(query || Object.values(filter).some(Boolean)) && (
          <button
            className="btn"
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
            disabled={
              busy || stale || !!rowTicket(t).warning || term !== search
            }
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
            ticket={rowTicket(t)}
            exact={term === "#" + t.id || term === String(t.id)}
            generation={session.generation}
            checked={checked.has(t.link)}
            toggle={(on) => toggle([t], on)}
          />
        ))}
        {!found.length && (
          <div className="empty">
            {z.busy && !list
              ? "正在加载…"
              : z.error
                ? "暂时无法读取列表"
                : total === 0
                  ? "暂无待处理" + names[kind]
                  : "已加载范围内没有匹配项"}
          </div>
        )}
        {list && rows.length < (total ?? 0) && (
          <button
            disabled={stale}
            className="btn mx-auto my-2"
            onClick={() => z.load("more")}
          >
            加载下一页
          </button>
        )}
      </div>
      {z.restricted && (
        <button className="btn self-start" disabled={z.busy} onClick={settings}>
          前往任务来源重新认证
        </button>
      )}
      {!!selected.length && !z.restricted && (
        <div className="zen-actions">
          <div className="flex flex-wrap items-center gap-3">
            <HoverTip
              content={
                selectionSummary +
                "。" +
                (show ? "收起已选工单" : "展开已选工单，调整顺序和单项说明")
              }
            >
              <button
                className="btn"
                aria-expanded={show}
                aria-description={selectionSummary}
                onClick={() => setShow(!show)}
              >
                已选 {selected.length} · 排序与单项说明{" "}
                {warnings.length > 0 && (
                  <span className="danger">需核实 {warnings.length}</span>
                )}
                {show ? <ChevronUp /> : <ChevronDown />}
              </button>
            </HoverTip>
            <button
              className="btn"
              onClick={() => {
                change([]);
              }}
            >
              清空选择
            </button>
          </div>
          <div ref={details} className="scroll zen-details">
            {show && (
              <TicketList
                items={selected}
                change={change}
                more={() => void z.load("more")}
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
              {approval}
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
              <NoteField
                label="本批补充说明"
                placeholder="本批补充说明（选填）"
                value={z.supplement}
                change={z.setSupplement}
              />
            )}
          </div>
          <div className="buttons">
            {!show && !z.supplement && (
              <button
                className="btn mr-auto"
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
                本批补充说明
              </button>
            )}
            <HoverTip
              content={
                associationReason ||
                "保留工作台内容，在预览末尾追加编号、标题、链接和单项说明" +
                  (z.supplement.trim()
                    ? "。本批补充说明只留在面板，套用场景可一并带入。"
                    : "")
              }
            >
              <button
                className="btn"
                disabled={cannotAssociate}
                onClick={() => associate(selected)}
              >
                <Link2 />
                仅关联工单
              </button>
            </HoverTip>
            <HoverTip
              content={scenarioReason || "预览并复制已选工单，不修改工作台"}
            >
              <button
                disabled={blocked}
                className="btn"
                onClick={() => setPreview({ groups: scenarioIds, signature })}
              >
                独立预览
              </button>
            </HoverTip>
            {!previewOnly && (
              <HoverTip
                content={
                  scenarioReason || "将已选工单、场景和本批补充说明带入工作台"
                }
              >
                <button
                  disabled={blocked}
                  className="btn"
                  onClick={() => send(false)}
                >
                  套用场景
                </button>
              </HoverTip>
            )}
            <HoverTip
              content={
                scenarioReason ||
                (previewOnly
                  ? "将所选场景和说明带入工作台预览"
                  : "复制已选工单及说明，不修改工作台")
              }
            >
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
            </HoverTip>
          </div>
        </div>
      )}
    </div>
  );
}
