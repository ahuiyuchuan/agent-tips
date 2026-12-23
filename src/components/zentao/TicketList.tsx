/**
 * 面板暂选与工作台关联只共用行操作，不共享可写数组。每次编辑仅通知传入的持有者。
 * @author ahui
 */
import { NoteField } from "../References";
import { Copy, ExternalLink, X } from "lucide-react";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { names, statusLabel, type Ticket } from "../../lib/zentao";
import { useCopyTicketText, openTicket } from "./TicketRow";
import { SortableList } from "../ui/sortable-list";
import { reorderById } from "../../lib/order";

/** 每行独立跟踪工单会话，排序和其他行的编辑不打断正在进行的复制。 */
function CopyLink({
  ticket,
  generation,
}: {
  ticket: Ticket;
  generation: number;
}) {
  const copyTicketText = useCopyTicketText(ticket, generation);
  return (
    <IconButton
      title="复制工单链接"
      onClick={() => copyTicketText(ticket.link, "链接")}
    >
      <Copy />
    </IconButton>
  );
}

/** 位置按当前显示次序计算。重新核实只能认可变化记录，已移出或尚未加载的工单必须移除或刷新。 */
export function TicketList({
  items,
  change,
  generation,
  disabled,
  unifiedOrder = false,
  linked = false,
}: {
  items: Ticket[];
  change: (next: Ticket[]) => void;
  generation: number;
  disabled: boolean;
  /** 独立尾部按用户选择顺序连续编号，模板批次仍按任务和 Bug 分开。 */
  unifiedOrder?: boolean;
  /** 取消面板选择和移除工作台关联不会互相同步，提示需说明操作对象。 */
  linked?: boolean;
}) {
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
          const label = names[t.kind] + " #" + t.id;
          const patch = (changes: Partial<Ticket>) =>
            change(
              items.map((v) => (v.link === t.link ? { ...v, ...changes } : v)),
            );
          return (
            <div className="ticket-edit">
              <div className="flex items-center gap-1">
                <HoverTip content={label + " · " + t.title + "\n打开禅道详情"}>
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
                <CopyLink ticket={t} generation={generation} />
                <IconButton
                  title={linked ? "移除此关联工单" : "从面板已选中移除工单"}
                  onClick={() => change(items.filter((v) => v.link !== t.link))}
                >
                  <X />
                </IconButton>
              </div>
              {t.warning && (
                <div className="danger text-caption">
                  {t.warning} · {statusLabel(t)}
                  {t.warning.startsWith("信息变化") && (
                    <button
                      className="btn"
                      disabled={disabled}
                      onClick={() => patch({ warning: undefined })}
                    >
                      确认最新信息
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
                disabled={disabled}
                change={(note) => patch({ note })}
              />
            </div>
          );
        }}
      </SortableList>
    </div>
  );
}
