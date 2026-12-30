/**
 * 面板暂选与工作台关联只共用行操作，不共享可写数组。每次编辑仅通知传入的持有者。
 * @author ahui
 */
import { useListFocus } from "../../hooks/useRowAnchor";
import { NoteField } from "../References";
import { Copy, ExternalLink, X } from "lucide-react";
import { HoverTip, IconButton } from "../ui/HoverTip";
import {
  changedTicket,
  pendingTicket,
  names,
  statusLabel,
  removedTicket,
  snapshotTicket,
  needsTicketReview,
  type Ticket,
} from "../../lib/zentao";
import { useCopyTicketText, openTicket } from "./TicketRow";
import { SortableList } from "../ui/sortable-list";
import { reorderById } from "../../lib/order";

/** 每行独立跟踪工单会话，排序和其他行的编辑不打断正在进行的复制。 */
function CopyLink({
  ticket,
  generation,
  disabled,
}: {
  ticket: Ticket;
  generation: number;
  disabled: boolean;
}) {
  const copyTicketText = useCopyTicketText(ticket, generation, disabled);
  return (
    <IconButton
      title="复制工单链接"
      aria-label={"复制工单链接 · " + names[ticket.kind] + " #" + ticket.id}
      disabled={disabled}
      disabledHint={
        needsTicketReview(ticket)
          ? ticket.warning
          : "请等待列表更新或核实工单状态"
      }
      onClick={() => copyTicketText(ticket.link, "链接")}
    >
      <Copy />
    </IconButton>
  );
}

/**
 * 仅在实际移除后定位同一会话内的相邻说明，最后一条由面板或工作台提供常驻入口。
 * @param root 当前持有者的已选区域，可能因清空而卸载
 * @param before 原显示顺序，包含模板和末尾两段时仍按用户看到的顺序查找
 * @param after 本次提交留下的工单，已在业务层按站点、账号、类型和实际编号完成核对
 * @returns 下一项或上一项的输入框；不触发跳转、复制、勾选或删除
 */
export function adjacentNote(
  root: Element | null,
  before: Ticket[],
  after: Ticket[],
) {
  if (!root || !after.length || after.length >= before.length) return;
  const kept = new Set(after.map((t) => t.link));
  const removed = before.findIndex((t) => !kept.has(t.link));
  const target = after[Math.min(removed, after.length - 1)];
  return target
    ? root.querySelector<HTMLTextAreaElement>(
        '[data-ticket="' + target.kind + "-" + target.id + '"] textarea',
      )
    : null;
}

/** 位置按当前显示次序计算。本地副本只读原信息，可复制原链接和修改备注，不能作为在线详情打开。 */
export function TicketList({
  items,
  change,
  generation,
  disabled,
  more,
  unifiedOrder = false,
  linked = false,
}: {
  items: Ticket[];
  change: (next: Ticket[]) => void;
  generation: number;
  disabled: boolean;
  /** 缺页时在当前行触发同一次批量翻页，不替用户连续读完所有待办。 */
  more?: () => void;
  /** 独立尾部按用户选择顺序连续编号，模板批次仍按任务和 Bug 分开。 */
  unifiedOrder?: boolean;
  /** 解除工作台关联会同步取消交集，面板主动取消只影响面板。 */
  linked?: boolean;
}) {
  const restore = useListFocus();
  const groupOf = (ticket: Pick<Ticket, "kind">) =>
    unifiedOrder ? "references" : ticket.kind;
  const sortableItems = items.map((ticket) => ({
    ...ticket,
    id: ticket.link,
    name: names[ticket.kind] + " #" + ticket.id,
  }));
  const byLink = new Map(items.map((ticket) => [ticket.link, ticket]));
  return (
    <div className="scroll ticket-list">
      <SortableList
        items={sortableItems}
        groupBy={groupOf}
        disabled={disabled}
        move={(from, to) => {
          const source = byLink.get(from),
            target = byLink.get(to);
          if (
            disabled ||
            !source ||
            !target ||
            from === to ||
            groupOf(source) !== groupOf(target)
          )
            return;
          // 排序与显示共用分组边界，组外工单保持原位置。
          const group = groupOf(source);
          const sorted = reorderById(
            sortableItems.filter((item) => groupOf(item) === group),
            from,
            to,
          );
          let index = 0;
          change(
            items.map((item) =>
              groupOf(item) === group ? byLink.get(sorted[index++].id)! : item,
            ),
          );
        }}
      >
        {(ticket) => {
          const t = byLink.get(ticket.id);
          if (!t) return null;
          const snapshot = linked && snapshotTicket(t);
          const label = names[t.kind] + " #" + t.id;
          const patch = (changes: Partial<Ticket>) =>
            change(
              items.map((v) => (v.link === t.link ? { ...v, ...changes } : v)),
            );
          return (
            <div
              className="ticket-edit"
              data-notice-region
              data-ticket={t.kind + "-" + t.id}
            >
              <div className="flex items-center gap-1">
                {removedTicket(t) ? (
                  <span className="mr-auto text-caption">{label}</span>
                ) : (
                  <>
                    {snapshot ? (
                      <HoverTip content={label + " · " + t.title} overflowOnly>
                        <span className="truncate mr-auto text-caption">
                          {label} {t.title}
                        </span>
                      </HoverTip>
                    ) : (
                      <HoverTip
                        content={label + " · " + t.title + "\n打开禅道详情"}
                      >
                        <button
                          type="button"
                          className="mini min-w-0 mr-auto"
                          onClick={() => openTicket(t, generation)}
                        >
                          <span className="truncate">
                            {label} {t.title}
                          </span>
                          <ExternalLink />
                        </button>
                      </HoverTip>
                    )}
                    <CopyLink
                      ticket={t}
                      generation={generation}
                      disabled={disabled || needsTicketReview(t)}
                    />
                  </>
                )}
                <IconButton
                  title={
                    linked
                      ? "移除此关联工单并取消对应勾选"
                      : "从面板已选中移除工单"
                  }
                  aria-label={
                    (linked ? "移除此关联工单" : "从面板已选中移除工单") +
                    " · " +
                    label
                  }
                  onClick={() => change(items.filter((v) => v.link !== t.link))}
                >
                  <X />
                </IconButton>
              </div>
              {t.warning && (
                <div
                  className={
                    snapshot ? "muted text-caption" : "danger text-caption"
                  }
                >
                  {t.warning}
                  {!snapshot && !removedTicket(t) && " · " + statusLabel(t)}
                  {(changedTicket(t) || (more && pendingTicket(t))) && (
                    <button
                      type="button"
                      className="btn"
                      aria-description={label}
                      disabled={disabled}
                      onClick={(event) => {
                        // 按钮随核实结果消失。提交时回到同一条说明，网络完成后不再移动用户焦点。
                        const row = event.currentTarget.closest(".ticket-edit");
                        restore(() =>
                          row?.querySelector<HTMLTextAreaElement>("textarea"),
                        );
                        if (changedTicket(t)) patch({ warning: undefined });
                        else more?.();
                      }}
                    >
                      {changedTicket(t) ? "确认最新信息" : "继续加载核实"}
                    </button>
                  )}
                </div>
              )}
              <NoteField
                label="单项说明"
                placeholder="单项说明"
                accessibleName={label + " 单项说明"}
                rows={1}
                value={t.note ?? ""}
                change={(note) => patch({ note })}
              />
            </div>
          );
        }}
      </SortableList>
    </div>
  );
}

/**
 * 已打开的填写窗口不应为了核实远端变化而丢弃本地变量。只列出同一身份重新取得的新信息，
 * 待加载的工单由用户主动翻页，已移出待办的条目不借此恢复。调用方负责当前的授权和错误状态。
 * @param props.items 当前范围的核实结果，禁止传入其他账号的上次缓存。
 * @param props.accept 仅清除已展示的变化标记，保存说明或修改工作台仍由原动作完成。
 * @param props.more 继续读取下一页，不自动连续请求。
 * @param props.disabled 重验过程中保留原按钮占位，禁止提前采用和重复翻页。
 * @param props.label 独立填写可明确说明手工链接会保留。
 */
export function TicketReview({
  items,
  accept,
  more,
  label,
  disabled,
}: {
  items: Ticket[];
  accept: (next: Ticket[]) => void;
  more: () => void;
  disabled: boolean;
  label?: string;
}) {
  const restore = useListFocus();
  if (items.some(pendingTicket))
    return (
      <button type="button" className="btn" disabled={disabled} onClick={more}>
        继续加载核实
      </button>
    );
  const changes = items.filter(changedTicket);
  if (!changes.length || items.some(removedTicket)) return null;
  return (
    <div className="muted text-caption break-words">
      {changes.map((ticket) => (
        <p key={ticket.link}>
          {[
            names[ticket.kind] + " #" + ticket.id,
            ticket.title,
            statusLabel(ticket),
            [
              ticket.project,
              ticket.product,
              ticket.execution,
              ticket.priority && "优先级 " + ticket.priority,
              ticket.deadline,
            ]
              .filter(Boolean)
              .join(" / "),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ))}
      <button
        className="btn"
        disabled={disabled}
        type="button"
        onClick={(event) => {
          // 确认后入口会消失。优先让用户继续核对原变量或尚待确认的合并范围，不将回车交给提交按钮。
          const dialog = event.currentTarget.closest('[role="dialog"]');
          restore(
            () =>
              dialog?.querySelector<HTMLElement>(
                '.shortcut-content :is(input,textarea,[role="checkbox"]):not(:disabled,[readonly],[type=hidden])',
              ) ?? dialog?.querySelector<HTMLElement>("[data-dialog-title]"),
          );
          accept(
            items.map((item) =>
              changedTicket(item) ? { ...item, warning: undefined } : item,
            ),
          );
        }}
      >
        {label ??
          (changes.length === 1
            ? "确认最新信息"
            : "确认这 " + changes.length + " 条最新信息")}
      </button>
    </div>
  );
}
