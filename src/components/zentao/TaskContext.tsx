/**
 * 只展示已经明确关联的工单。面板勾选、刷新和已复制历史均没有修改此草稿的权限。
 * @author ahui
 */
import { Checkbox } from "../ui/checkbox";
import { useState } from "react";
import { ChevronRight, Plus, Unlink } from "lucide-react";
import {
  type Ticket,
  names,
  removedTicket,
  snapshotTicket,
  needsTicketReview,
} from "../../lib/zentao";
import { TicketList } from "./TicketList";
import { IconButton, HoverTip } from "../ui/HoverTip";
import { HelpTip } from "../ui/HelpTip";

export interface ContextProps {
  items: Ticket[];
  restricted: boolean;
  scopeDescription: string;
  generation: number;
  active: boolean;
  refreshing: boolean;
  templateCount: number;
  canToggle: boolean;
  stale: boolean;
  change: (items: Ticket[]) => void;
  /** 与禅道面板共享分页范围和加载互斥，工作台无需先切换类型再查找。 */
  more: () => void;
  include: (value: boolean) => void;
  matches: Ticket[];
  attach: () => void;
  associate: () => void;
  open: () => void;
}
/** 不使用本阶段资料时仅折叠保留，用户可以主动将其加入当前正文。 */
export function TaskContext({
  items,
  restricted,
  scopeDescription,
  generation,
  active,
  refreshing,
  templateCount,
  canToggle,
  stale,
  change,
  more,
  include,
  matches,
  attach,
  associate,
  open,
}: ContextProps) {
  const [expanded, setExpanded] = useState(false);
  const warning = items.some(needsTicketReview);
  const snapshots = items.filter(snapshotTicket).length;
  const first = items[0];
  // 已拒绝的内容不挂载到结果行、浮层或可复制链接；解除操作只用本机会话身份，仍可主动清除。
  if (restricted)
    return (
      <div className="order mt-3 task-context">
        <div className="flex items-center gap-1">
          <button
            className="mini danger mr-auto"
            data-open-tickets
            onClick={open}
          >
            工单内容已隐藏，前往核实
          </button>
          <IconButton
            title="移除全部工单关联"
            aria-label="移除全部关联"
            onClick={() => change([])}
          >
            <Unlink />
          </IconButton>
        </div>
      </div>
    );
  return (
    <>
      {first && (
        <div className="order mt-3 task-context">
          <div className="flex items-center gap-1">
            <HoverTip
              content={
                scopeDescription +
                "。" +
                (expanded ? "收起关联工单" : "展开关联工单，调整顺序和单项说明")
              }
            >
              <button
                className="mini mr-auto"
                aria-expanded={expanded}
                aria-description={scopeDescription}
                aria-live="polite"
                aria-atomic="true"
                onClick={() => setExpanded(!expanded)}
              >
                <ChevronRight className={expanded ? "rotate-90" : ""} />
                关联工单 · {items.length}
              </button>
            </HoverTip>
            {canToggle && (
              <label className="text-caption cursor-pointer">
                <Checkbox
                  checked={active}
                  onChange={(e) => include(e.target.checked)}
                />{" "}
                {templateCount && templateCount < items.length
                  ? "引用模板工单"
                  : "本次引用"}
              </label>
            )}
            <IconButton title="添加关联工单" onClick={open}>
              <Plus />
            </IconButton>
            <IconButton
              title="移除全部工单关联"
              aria-label="移除全部关联"
              onClick={() => change([])}
            >
              <Unlink />
            </IconButton>
          </div>
          {!expanded && snapshots > 0 && (
            <p className="text-caption muted" role="status">
              {snapshots} 条已不在待办，保留上次关联内容
            </p>
          )}
          {!expanded && !snapshots && !removedTicket(first) && (
            <HoverTip content={first.title} overflowOnly>
              <p className="truncate text-caption muted">
                {names[first.kind]} #{first.id} {first.title}
              </p>
            </HoverTip>
          )}
          {expanded && (
            <>
              {templateCount > 0 && (
                <TicketList
                  more={more}
                  linked
                  items={items.slice(0, templateCount)}
                  change={(next) =>
                    change([...next, ...items.slice(templateCount)])
                  }
                  generation={generation}
                  disabled={stale}
                />
              )}
              {items.length > templateCount && (
                <>
                  <p className="text-caption muted">追加到预览末尾</p>
                  <TicketList
                    more={more}
                    unifiedOrder
                    linked
                    items={items.slice(templateCount)}
                    change={(next) =>
                      change([...items.slice(0, templateCount), ...next])
                    }
                    generation={generation}
                    disabled={stale}
                  />
                </>
              )}
            </>
          )}
          {((warning && !expanded) || (stale && !refreshing)) && (
            <button
              className="mini danger"
              onClick={() =>
                stale && !refreshing ? open() : setExpanded(true)
              }
            >
              {stale && !refreshing
                ? "列表未更新，前往核实"
                : "关联记录有变化，展开核实"}
            </button>
          )}
          {!active && (
            <div className="text-caption muted">
              {templateCount
                ? "模板工单已保留，本次不引用"
                : "仅保留关联，本次不引用"}
            </div>
          )}
        </div>
      )}
      {!!matches.length && (!stale || refreshing) && (
        <div className="order mt-3">
          {matches.map((t) => (
            <p key={t.link} className="text-caption break-words">
              {names[t.kind]} #{t.id} · {t.title}{" "}
              {[t.project, t.product, t.execution].filter(Boolean).join(" / ")}
            </p>
          ))}
          <div className="buttons flex-wrap">
            <HelpTip title="如何关联禅道工单">
              仅关联会把工单追加到预览末尾，保留当前提示词。使用推荐场景会按匹配结果选择提示词并带入工单。
            </HelpTip>
            <button
              className="mini accent"
              disabled={stale}
              onClick={associate}
            >
              仅关联 {matches.length} 条工单
            </button>
            <button className="mini" disabled={stale} onClick={attach}>
              使用推荐场景
            </button>
          </div>
        </div>
      )}
    </>
  );
}
