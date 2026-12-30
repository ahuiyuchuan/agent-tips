/**
 * 共用的对话框与行操作。焦点循环和键盘导航由 Radix 处理，受控弹窗记录打开前的焦点。
 * @author ahui
 */
import { guardLayerEscape, guardMenuAction } from "./ui/menu-keys";
import { builderViewport, revealItem } from "./ui/scroll";
import { ModalDragStrip } from "./WindowBar";
import { HoverTip } from "./ui/HoverTip";
import { HelpTip } from "./ui/HelpTip";
import * as Dialog from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  AlertTriangle,
  Info,
  MoreHorizontal,
  X,
  FileText,
  Bug,
  ClipboardCheck,
  CodeXml,
  BookOpen,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useRef, useState, type ReactNode } from "react";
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
 * @param returnTarget 中途进入填写等独立操作后恢复检索时，沿用最初入口。默认取当前焦点。
 * @returns 交给 Dialog.Content 的关闭回调。切页或打开其他弹窗后不抢走已有焦点。
 */
export function useDialogReturnFocus(returnTarget?: HTMLElement) {
  const [origin] = useState(() => {
    if (typeof document === "undefined") return;
    const current = returnTarget ?? document.activeElement;
    if (!(current instanceof HTMLElement) || current === document.body) return;
    const owner = current.closest<HTMLElement>('[role="menu"]');
    const menu =
      owner?.getAttribute("aria-labelledby") || owner?.dataset.returnId;
    const trigger = menu ? document.getElementById(menu) : current;
    // 入口稍后可能被删除。打开时保留实际父层，只有这一层可以接收后备焦点。
    return { trigger, parent: trigger?.closest('[role="dialog"]') };
  });
  return (event: Event) => {
    event.preventDefault();
    if (document.activeElement !== document.body) return;
    // 多层 Portal 结束时，管理页和编辑页可能同时解除 aria-hidden。最后挂载且仍在前台的层才拥有回焦权。
    const parent = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="dialog"]:not([hidden],[aria-hidden="true"])',
      ),
    ).at(-1);
    // 上一窗口卸载的回调可能晚于另一组弹窗。新子层退出时焦点也会短暂落在 body，
    // 此时由新子层自己还原，不能把无关父窗口的标题当作旧入口。
    if (parent && parent !== origin?.parent) return;
    const trigger = origin?.trigger;
    const available =
      trigger?.isConnected &&
      !trigger.closest('[hidden],[inert],[aria-hidden="true"]') &&
      !trigger.matches(":disabled") &&
      (!parent || parent.contains(trigger));
    // 删掉触发记录或关闭嵌套表单后，优先回到仍在前台的安全操作，不按旧行号点亮下一项删除。
    const next = available
      ? trigger
      : (parent?.querySelector<HTMLElement>(
          "[data-dialog-return]:not(:disabled)",
        ) ??
        parent?.querySelector<HTMLElement>(
          "[data-initial-focus]:not(:disabled),.search input:not(:disabled)",
        ) ??
        parent?.querySelector<HTMLElement>("[data-dialog-title]"));
    next?.focus({ preventScroll: true });
    next?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // 短窗中输入框加上为标题预留的滚动边距可能比视口还高。优先露出可编辑区域本身，
    // 只在工作台原滚动区补足仍被裁掉的部分，避免牵动另一栏的阅读位置。
    const viewport = next && builderViewport(next);
    if (viewport && next) revealItem(viewport, next);
  };
}

/** 标题也作为无障碍名称。仅在实际需要时挂载对话框，关闭由父级处理草稿。 */
export function Modal({
  title,
  close,
  children,
  wide = false,
  locked = false,
  compact = false,
  icon: Icon,
  description,
  confirmation,
  showClose = !confirmation,
  onCopyShortcut,
  dismissOnOutsideClick = !confirmation,
  onEscapeKeyDown,
  titleHelp,
  returnTarget,
}: {
  /** 从子流程返回后仍使用原入口，只有该控件仍然可用时才会聚焦。 */
  returnTarget?: HTMLElement;
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  /** 短摘要采用较窄的阅读列，普通表单和大编辑器仍按各自的内容宽度布局。 */
  compact?: boolean;
  icon?: LucideIcon;
  description?: string;
  /** 风险确认必须由调用处选择语义。普通查看和编辑沿用原有布局，不能从中文标题猜测是否会删除。 */
  confirmation?: "danger" | "info";
  /** 当前弹窗明确支持的复制动作，范围含标题、正文和页脚，复用按钮的业务校验。 */
  onCopyShortcut?: () => void;
  /** 页脚已有明确退出操作的通知、风险确认可省略重复的关闭叉。 */
  showClose?: boolean;
  /** 正在提交时同时锁定关闭按钮、Esc 和遮罩，防止后台仍在写入时误以为已取消。 */
  locked?: boolean;
  /** 普通查看和编辑外点走同一关闭回调，风险确认须明确选择，提交锁始终优先。 */
  dismissOnOutsideClick?: boolean;
  /** 仅最上层弹窗处理，允许列表工具栏等在退出前先取消筛选。 */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** 标题旁的业务说明。只在需要解释当前弹窗职责时提供，复用统一问号组件。 */
  titleHelp?: { title: string; children: string; side?: "right" | "bottom" };
}) {
  const restoreFocus = useDialogReturnFocus(returnTarget);
  const Mark =
    Icon ??
    (confirmation === "danger"
      ? AlertTriangle
      : confirmation === "info"
        ? Info
        : undefined);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !locked) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade">
          <ModalDragStrip />
        </Dialog.Overlay>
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
            // 长标题和说明在短窗中可能把真实焦点挤出正文滚动区。仅补足可见距离，保留标题和页脚。
            target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          }}
          onKeyDownCapture={(event) => {
            const target = event.target;
            // Portal 的事件也会沿 React 树冒泡。当前窗口只处理自己实际包含的按键，避免子菜单和二次确认穿透。
            if (
              event.defaultPrevented ||
              !(target instanceof Element) ||
              !event.currentTarget.contains(target) ||
              event.key !== "Enter"
            )
              return;
            const multiline = target.closest(
              'textarea,[contenteditable="true"]',
            );
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              event.stopPropagation();
              if (!multiline && !(target instanceof HTMLInputElement))
                event.preventDefault();
              return;
            }
            if (event.ctrlKey || event.metaKey || event.altKey) {
              // 同一组合不可用于提交单行表单。没有声明复制能力的多行编辑区保留系统编辑行为。
              if (!multiline || onCopyShortcut) event.preventDefault();
              if (
                onCopyShortcut &&
                event.ctrlKey !== event.metaKey &&
                !event.altKey &&
                !event.shiftKey &&
                !event.repeat &&
                !locked &&
                !event.currentTarget.closest('[aria-hidden="true"],[inert]') &&
                !document.querySelector(
                  '[role="menu"],[role="listbox"],[data-dragging="true"]',
                )
              ) {
                event.stopPropagation();
                onCopyShortcut();
              } else if (!multiline || onCopyShortcut) event.stopPropagation();
              return;
            }
            // 长按换行仍交给编辑区，不能把长按 Enter 转成重复提交。
            if (event.repeat && !multiline) event.preventDefault();
          }}
          // Radix 在捕获阶段处理 Esc。留给正在组词或带关键字的搜索框先处理，避免整个草稿被关闭。
          onEscapeKeyDown={(event) => {
            const target = event.target;
            if (
              locked ||
              guardLayerEscape(event) ||
              document.querySelector("[data-dragging=true]") ||
              (target instanceof HTMLInputElement &&
                target.closest(".search") &&
                target.value)
            )
              event.preventDefault();
            else onEscapeKeyDown?.(event);
          }}
          {...(description ? {} : { "aria-describedby": undefined })}
          data-confirmation={confirmation}
          className={"modal" + (wide ? " wide" : compact ? " compact" : "")}
        >
          <div className="dialog-header">
            <div className="flex items-center gap-1 min-w-0">
              <Dialog.Title
                data-dialog-title
                tabIndex={-1}
                className="flex items-center gap-2 font-semibold outline-none"
              >
                {Mark && (
                  <Mark
                    aria-hidden="true"
                    size={20}
                    className={
                      confirmation === "danger" ? "shrink-0 danger" : "shrink-0"
                    }
                  />
                )}
                {title}
              </Dialog.Title>
              {titleHelp && (
                <HelpTip title={titleHelp.title} side={titleHelp.side}>
                  {titleHelp.children}
                </HelpTip>
              )}
              {showClose && (
                <HoverTip content="关闭">
                  <Dialog.Close
                    className="icon ml-auto"
                    aria-label="关闭"
                    disabled={locked}
                  >
                    <X />
                  </Dialog.Close>
                </HoverTip>
              )}
            </div>
            {description && (
              <Dialog.Description className="muted">
                {description}
              </Dialog.Description>
            )}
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
  promptMenu = false,
  disabled = false,
}: {
  name: string;
  /** 提示词列表的长操作与说明使用统一列宽，短菜单保持按内容适配。 */
  promptMenu?: boolean;
  /** 标签、图标、动作和语义状态。禁用项直接在名称中解释原因，不保留可执行的菜单事件。 */
  items: [string, LucideIcon, () => void, ("danger" | "disabled")?][];
  icon?: LucideIcon;
  label?: string;
  disabled?: boolean;
}) {
  const TriggerIcon = icon ?? MoreHorizontal;
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Menu.Root>
      <HoverTip
        content={label ? name : disabled ? "正在处理，请稍候" : "更多操作"}
      >
        <Menu.Trigger
          ref={trigger}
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
          aria-label={name + "的操作"}
          className={"menu action-menu" + (promptMenu ? " prompt-menu" : "")}
          onCloseAutoFocus={(event) => {
            // 菜单关闭回调可能晚于下一层弹窗，甚至落在子弹窗退出、父层尚未回焦的间隙。
            // 此时 activeElement 会短暂变为 body，仍须核对触发器归属，不能聚焦被遮罩的底页。
            if (
              document.activeElement?.closest('[role="dialog"]') ||
              !trigger.current?.isConnected ||
              trigger.current.closest('[hidden],[inert],[aria-hidden="true"]')
            )
              event.preventDefault();
          }}
          onEscapeKeyDown={guardLayerEscape}
          onKeyDownCapture={guardMenuAction}
          align="end"
          sideOffset={4}
          collisionPadding={8}
        >
          {items.map(([title, Icon, act, kind], index) => (
            <Fragment key={title}>
              {index > 0 &&
                (kind === "danger") !== (items[index - 1][3] === "danger") && (
                  <Menu.Separator className="menu-separator" />
                )}
              {/* 刷新和互斥写入可在菜单展开后开始。触发器变为不可用时，已挂载的项也必须停止派发。 */}
              <Menu.Item
                aria-description={name}
                className={kind === "danger" ? kind : undefined}
                disabled={disabled || kind === "disabled"}
                onSelect={disabled || kind === "disabled" ? undefined : act}
              >
                <Icon />
                {title}
              </Menu.Item>
            </Fragment>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
