/**
 * 共用的对话框与行操作。焦点循环、键盘导航和关闭后的焦点恢复由 Radix 处理。
 * @author ahui
 */
import { HoverTip } from "./ui/HoverTip";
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
import type { ReactNode } from "react";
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
  const Icon = icons[category];
  return (
    <span className="glyph" data-type={category}>
      <Icon size={17} />
    </span>
  );
}

/** 标题也作为无障碍名称。仅在实际需要时挂载对话框，关闭由父级处理草稿。 */
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          // 默认聚焦首个业务输入或安全操作，避免打开确认框就触发关闭按钮的 HoverTip。
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const dialog = e.currentTarget as HTMLElement;
            const target =
              dialog.querySelector<HTMLElement>("[data-initial-focus]") ??
              dialog.querySelector<HTMLElement>(
                "input:not([type=hidden],[aria-hidden=true],:disabled),textarea:not(:disabled)",
              ) ??
              dialog.querySelector<HTMLElement>("[data-dialog-title]");
            target?.focus({ preventScroll: true });
          }}
          // Radix 在捕获阶段处理 Esc。留给正在组词或带关键字的搜索框先处理，避免整个草稿被关闭。
          onEscapeKeyDown={(event) => {
            const target = event.target;
            if (
              event.isComposing ||
              document.querySelector("[data-dragging=true]") ||
              (target instanceof HTMLInputElement &&
                target.closest(".search") &&
                target.value)
            )
              event.preventDefault();
          }}
          aria-describedby={undefined}
          className={"modal " + (wide ? "wide" : "")}
        >
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title
              data-dialog-title
              tabIndex={-1}
              className="text-section font-semibold outline-none"
            >
              {title}
            </Dialog.Title>
            <HoverTip content="关闭">
              <Dialog.Close className="icon" aria-label="关闭">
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
      {disabled ? (
        <HoverTip content={name}>
          <span className="inline-flex" tabIndex={0}>
            <button className={label ? "btn" : "icon"} disabled>
              <TriggerIcon />
              {label}
            </button>
          </span>
        </HoverTip>
      ) : (
        <HoverTip content={name}>
          <Menu.Trigger
            className={label ? "btn" : "icon"}
            aria-label={label || name + "的更多操作"}
            disabled={disabled}
          >
            <TriggerIcon />
            {label}
          </Menu.Trigger>
        </HoverTip>
      )}
      <Menu.Portal>
        <Menu.Content
          className="menu"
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
