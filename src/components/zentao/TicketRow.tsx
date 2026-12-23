/**
 * 两个禅道入口的列表行。网页详情交由后端重建 URL，复制仍使用列表返回的原始地址。
 * @author ahui
 */
import { writeClipboardText } from "../../lib/clipboard";
import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { Checkbox } from "../ui/checkbox";
import type { TicketAction } from "./TicketPrompt";
import * as Menu from "@radix-ui/react-context-menu";
import {
  CheckSquare,
  ExternalLink,
  Square,
  ClipboardCopy,
  Hash,
  Text,
  Layers3,
  MessageSquarePlus,
  ListFilter,
  Link2,
} from "lucide-react";
import { toast } from "sonner";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { desktop } from "../../hooks/useZentao";
import { names, statusLabel, type Ticket } from "../../lib/zentao";

interface Props {
  ticket: Ticket;
  generation: number;
  checked: boolean;
  disabled: boolean;
  run: (action: TicketAction) => void;
  /** 延迟到需要显示提示时才解析当前工单的场景。 */
  hint: () => string;
  toggle: (checked: boolean) => void;
}

const opening = new Set<string>();
/** 仅传递已授权的代次、类型与编号给 Rust，连续激活同一工单不重复唤起浏览器。 */
export async function openTicket(t: Ticket, generation: number) {
  if (opening.has(t.link)) return;
  opening.add(t.link);
  try {
    await desktop("open_link", { target: t.kind, id: t.id, generation });
  } catch {
    toast.error("无法打开详情，请检查默认浏览器和登录状态，或复制链接");
  } finally {
    opening.delete(t.link);
  }
}
/**
 * 待办和已选列表只允许复制当前会话中仍可见的工单信息，不计入提示词历史。
 * @param ticket 此行正在显示的工单。排序和编辑备注不会改变要复制的链接、编号和标题。
 * @param generation 登录会话代次。即使换账号后有同一条链接，也不沿用上次的操作。
 * @returns 点击处理器，原生写入失败时仅当前记录允许兼容重试，移除后不再提示。
 */
export function useCopyTicketText(ticket: Ticket, generation: number) {
  const epoch = useRef(0);
  useLayoutEffect(
    () => () => {
      epoch.current++;
    },
    [
      generation,
      ticket.kind,
      ticket.id,
      ticket.link,
      ticket.title,
      ticket.warning,
    ],
  );
  return async (value: string, label: string) => {
    const request = epoch.current;
    const valid = () => epoch.current === request;
    try {
      await writeClipboardText(value, valid);
      if (valid()) toast.success("已复制" + label);
    } catch {
      if (valid()) toast.error("复制失败，请检查剪贴板权限");
    }
  };
}

/** 标题、状态、项目均作为纯文本展示。窄窗口仅压缩标题列，其他列按内容保留可辨认的宽度。 */
export function TicketRow({
  ticket: t,
  generation,
  checked,
  toggle,
  disabled,
  run,
  hint,
}: Props) {
  const scope = [
    ...new Set([t.project, t.product, t.execution].filter(Boolean)),
  ].join(" / ");
  const status = statusLabel(t);
  const details = [
    names[t.kind] + " #" + t.id + " · " + t.title,
    scope,
    [t.priority && "P" + t.priority, status, t.deadline]
      .filter(Boolean)
      .join(" · "),
    "点击在默认浏览器打开",
  ]
    .filter(Boolean)
    .join("\n");
  const open = () => openTicket(t, generation);
  const copyTicketText = useCopyTicketText(t, generation);
  const copy = () => copyTicketText(t.link, "链接");
  /** 标题专门负责打开详情，其余非操作区域只切换当前工单的选择状态。 */
  const selectRow = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("button, input, a, [role='button']")
    )
      return;
    if (disabled && !checked) return;
    toggle(!checked);
  };
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <div
          className="ticket"
          data-checked={checked}
          onClick={selectRow}
          role="row"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            // 子控件自行处理 Enter 和空格，避免键盘激活时额外切换整行。
            if (event.target !== event.currentTarget) return;
            if (disabled && !checked) return;
            event.preventDefault();
            toggle(!checked);
          }}
        >
          <Checkbox
            aria-label={"选择 #" + t.id}
            checked={checked}
            disabled={!checked && disabled}
            onChange={(event) => toggle(event.target.checked)}
          />
          <div className="ticket-title-cell min-w-0">
            {/* 编号、图标和空白属于行选择区域。只有标题按钮可以收缩和打开网页。 */}
            <strong className="flex items-center gap-2">
              <span className="accent shrink-0">#{t.id}</span>
              <HoverTip content={details} delay={320}>
                <button
                  type="button"
                  className="ticket-link min-w-0 truncate"
                  onClick={open}
                  aria-label={
                    "在浏览器打开" + names[t.kind] + " #" + t.id + " " + t.title
                  }
                >
                  {t.title}
                </button>
              </HoverTip>
              <ExternalLink aria-hidden="true" />
            </strong>
            <span className="block truncate muted text-caption">
              {t.warning ? (
                <span className="danger">{t.warning} · </span>
              ) : null}
              {scope || "—"}
            </span>
          </div>
          <span className="accent text-caption">
            {t.priority ? "P" + t.priority : "—"}
          </span>
          <HoverTip content={status} overflowOnly>
            <span className="truncate muted">{status}</span>
          </HoverTip>
          <small className="muted">{t.deadline || "—"}</small>
          <IconButton title="复制工单链接" onClick={copy}>
            <Link2 />
          </IconButton>
          <HoverTip
            side="left"
            content={disabled ? "请等待列表更新或核实工单状态" : hint}
          >
            <button
              type="button"
              className="icon ticket-copy"
              disabled={disabled}
              aria-label={"复制" + names[t.kind] + " #" + t.id + " 提示词"}
              onClick={() => run("copy")}
            >
              <ClipboardCopy />
            </button>
          </HoverTip>
          <IconButton
            title="选择使用场景"
            disabled={disabled}
            disabledHint="请等待列表更新或核实工单状态"
            onClick={() => run("scene")}
          >
            <ListFilter />
          </IconButton>
        </div>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="menu ticket-menu"
          aria-label={"工单 #" + t.id}
          collisionPadding={8}
        >
          <Menu.Label className="ticket-caption muted text-caption">
            {names[t.kind]} #{t.id} · {t.title}
            {scope && <span className="block mt-1">{scope}</span>}
          </Menu.Label>
          <Menu.Separator className="menu-separator" />
          <Menu.Item
            disabled={!checked && disabled}
            onSelect={() => toggle(!checked)}
          >
            {checked ? <CheckSquare /> : <Square />}
            {checked ? "取消选择" : "选择此项"}
          </Menu.Item>
          <Menu.Item disabled={disabled} onSelect={() => run("copy")}>
            <ClipboardCopy />
            使用默认场景复制提示词
          </Menu.Item>
          <Menu.Item disabled={disabled} onSelect={() => run("scene")}>
            <ListFilter />
            选择其他使用场景
          </Menu.Item>
          <Menu.Item disabled={disabled} onSelect={() => run("add")}>
            <Layers3 />
            套用场景到工作台
          </Menu.Item>
          <Menu.Item disabled={disabled} onSelect={() => run("associate")}>
            <Link2 />
            仅关联到工作台预览
          </Menu.Item>
          <Menu.Item disabled={disabled} onSelect={() => run("note")}>
            <MessageSquarePlus />
            填写单项说明
          </Menu.Item>
          <Menu.Separator className="menu-separator" />
          <Menu.Item onSelect={open}>
            <ExternalLink />
            在默认浏览器打开
          </Menu.Item>
          <Menu.Item onSelect={copy}>
            <Link2 />
            复制链接
          </Menu.Item>
          <Menu.Item onSelect={() => copyTicketText(String(t.id), "编号")}>
            <Hash />
            复制编号
          </Menu.Item>
          <Menu.Item
            onSelect={() =>
              copyTicketText("#" + t.id + " " + t.title, "编号及标题")
            }
          >
            <Text />
            复制编号及标题
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
