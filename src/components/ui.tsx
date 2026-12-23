/**
 * 共用的对话框与行操作。焦点循环和键盘导航由 Radix 处理，受控弹窗记录打开前的焦点。
 * @author ahui
 */
import { HoverTip } from "./ui/HoverTip";
import { HelpTip } from "./ui/HelpTip";
import * as Dialog from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  MoreHorizontal,
  X,
  FileText,
  Bug,
  ClipboardCheck,
  CodeXml,
  BookOpen,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Prompt } from "../lib/prompts";
const icons = {
  需求: CodeXml,
  Bug: Bug,
  复核: ClipboardCheck,
  规范: BookOpen,
  文档: FileText,
};

/**
 * 表单共用字段标签。必填星号是辅助视觉标记，实际校验和 aria-required 仍由输入控件定义。
 * @param htmlFor 输入控件的 DOM ID。
 * @param required 仅在字段业务上必填时显示星号。
 * @param className 可覆盖布局类名，默认与设置行标签一致。
 * @param children 字段名称，不包含必填状态文案。
 */
export function FieldLabel({
  htmlFor,
  required = false,
  className = "field-name",
  children,
}: {
  htmlFor: string;
  required?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label htmlFor={htmlFor} className={className}>
      <span>
        {children}
        {required && <span className="required-mark" aria-hidden="true" />}
      </span>
    </label>
  );
}

/** 按业务分类显示统一图标，文字标题独立呈现，避免只通过颜色传递信息。 */
export function Glyph({ category }: { category: Prompt["category"] }) {
  const Icon = Object.hasOwn(icons, category)
    ? icons[category as keyof typeof icons]
    : FileText;
  return (
    <span className="glyph" data-type={category}>
      <Icon size={17} />
    </span>
  );
}

/**
 * 受控弹窗按需挂载，没有 Radix Trigger。保存打开前的焦点，菜单项卸载时回到对应菜单按钮。
 * @returns 交给 Dialog.Content 的关闭回调。切页或打开其他弹窗后不抢走已有焦点。
 */
export function useDialogReturnFocus() {
  const [trigger] = useState(() => {
    if (typeof document === "undefined") return;
    const current = document.activeElement;
    if (!(current instanceof HTMLElement) || current === document.body) return;
    const menu = current
      .closest('[role="menu"]')
      ?.getAttribute("aria-labelledby");
    return menu ? document.getElementById(menu) : current;
  });
  return (event: Event) => {
    event.preventDefault();
    if (
      document.activeElement !== document.body ||
      !trigger?.isConnected ||
      trigger.closest('[hidden],[inert],[aria-hidden="true"]') ||
      trigger.matches(":disabled")
    )
      return;
    trigger.focus({ preventScroll: true });
  };
}

/** 标题也作为无障碍名称。仅在实际需要时挂载对话框，关闭由父级处理草稿。 */
export function Modal({
  title,
  close,
  children,
  wide = false,
  locked = false,
  dismissOnOutsideClick = true,
  onEscapeKeyDown,
  titleHelp,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  /** 正在提交时同时锁定关闭按钮、Esc 和遮罩，防止后台仍在写入时误以为已取消。 */
  locked?: boolean;
  /** 带输入的详情等需要明确关闭，避免误点遮罩丢失内容。 */
  dismissOnOutsideClick?: boolean;
  /** 仅最上层弹窗处理，允许列表工具栏等在退出前先取消筛选。 */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** 标题旁的业务说明。只在需要解释当前弹窗职责时提供，复用统一问号组件。 */
  titleHelp?: { title: string; children: string; side?: "right" | "bottom" };
}) {
  const restoreFocus = useDialogReturnFocus();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !locked) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          onCloseAutoFocus={restoreFocus}
          onInteractOutside={(event) => {
            if (locked || !dismissOnOutsideClick) event.preventDefault();
          }}
          // 默认聚焦首个业务输入或安全操作，避免打开确认框就触发关闭按钮的 HoverTip。
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const dialog = e.currentTarget as HTMLElement;
            // 指定填写区时跳过前面的可选列表。要等 Portal 挂载后再定位，确保首个变量和标题都可见。
            const form = dialog.querySelector<HTMLElement>(
              "[data-initial-field-group]",
            );
            // 导入页的文件按钮会配一枚隐藏的 input；它不能成为首个可编辑字段。
            const editable =
              ":is(input,textarea):not([hidden],[type=hidden],[type=file],[aria-hidden=true],:disabled,[readonly],[hidden] *)";
            const target =
              dialog.querySelector<HTMLElement>(
                "[data-initial-focus]:not(:disabled,[hidden])",
              ) ??
              (form ?? dialog).querySelector<HTMLElement>(editable) ??
              dialog.querySelector<HTMLElement>("[data-dialog-title]");
            target?.focus({ preventScroll: true });
            form?.scrollIntoView?.({ block: "start" });
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter") return;
            // 选字交给输入法，避免触发下层「回车执行」。文本域可正常长按换行，
            // 按住按钮或单行输入框的回车则不能跨过二次确认或重复提交。
            if (event.nativeEvent.isComposing || event.keyCode === 229)
              event.stopPropagation();
            else if (
              event.repeat &&
              !(event.target instanceof HTMLTextAreaElement)
            )
              event.preventDefault();
          }}
          // Radix 在捕获阶段处理 Esc。留给正在组词或带关键字的搜索框先处理，避免整个草稿被关闭。
          onEscapeKeyDown={(event) => {
            const target = event.target;
            if (
              locked ||
              event.isComposing ||
              event.keyCode === 229 ||
              document.querySelector("[data-dragging=true]") ||
              (target instanceof HTMLInputElement &&
                target.closest(".search") &&
                target.value)
            )
              event.preventDefault();
            else onEscapeKeyDown?.(event);
          }}
          aria-describedby={undefined}
          className={"modal " + (wide ? "wide" : "")}
        >
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-1 min-w-0">
              <Dialog.Title
                data-dialog-title
                tabIndex={-1}
                className="text-section font-semibold outline-none"
              >
                {title}
              </Dialog.Title>
              {titleHelp && (
                <HelpTip title={titleHelp.title} side={titleHelp.side}>
                  {titleHelp.children}
                </HelpTip>
              )}
            </div>
            <HoverTip content="关闭">
              <Dialog.Close
                className="icon"
                aria-label="关闭"
                disabled={locked}
              >
                <X />
              </Dialog.Close>
            </HoverTip>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 标题与图标描述同一操作，菜单选择后交给调用方确认破坏性动作。 */
export function Actions({
  name,
  items,
  icon,
  label,
  disabled = false,
}: {
  name: string;
  items: [string, LucideIcon, () => void][];
  icon?: LucideIcon;
  label?: string;
  disabled?: boolean;
}) {
  const TriggerIcon = icon ?? MoreHorizontal;
  return (
    <Menu.Root>
      <HoverTip
        content={label ? name : disabled ? "正在处理，请稍候" : "更多操作"}
      >
        <Menu.Trigger
          className={label ? "btn" : "icon"}
          aria-label={label || name + "的更多操作"}
          disabled={disabled}
          onKeyDown={(event) => {
            if (
              event.repeat ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              event.preventDefault();
          }}
        >
          <TriggerIcon />
          {label}
        </Menu.Trigger>
      </HoverTip>
      <Menu.Portal>
        <Menu.Content
          className="menu"
          onCloseAutoFocus={(event) => {
            // 菜单动作可能已经打开下一层弹窗。此时不能把焦点拉回被遮罩的按钮或再次弹出提示。
            if (document.activeElement?.closest('[role="dialog"]'))
              event.preventDefault();
          }}
          align="end"
          sideOffset={4}
          collisionPadding={8}
        >
          {items.map(([title, Icon, act]) => (
            <Menu.Item
              key={title}
              className={title.startsWith("删除") ? "danger" : ""}
              onSelect={act}
            >
              <Icon />
              {title}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
