/**
 * 桌面侧栏收起后保留 72px 图标导航。主页面与设置共享展开状态和键盘可访问的操作提示。
 * @author ahui
 */
import {
  ChevronsLeft,
  ChevronsRight,
  Check,
  Plus,
  ListOrdered,
  TextCursorInput,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { guardLayerEscape, guardMenuAction } from "../ui/menu-keys";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { HoverTip } from "../ui/HoverTip";
import { useSidebarCollapsed } from "../../hooks/useSidebarCollapsed";
import logo from "../../../src-tauri/icons/icon.png";

interface Action {
  label: string;
  icon: LucideIcon;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
  dot?: boolean;
  count?: number;
}
interface SidebarProps {
  actions: Action[];
  back?: Action;
  children?: ReactNode;
  rail?: ReactNode;
  footer?: ReactNode;
  railFooter?: ReactNode;
}

/** 导航状态仅影响侧栏，切换时不重新挂载工作台和设置表单。顶栏按钮复用同一个节点，键盘操作不会丢失焦点。 */
export function Sidebar({
  actions,
  back,
  children,
  rail,
  footer,
  railFooter,
}: SidebarProps) {
  const { collapsed, toggle } = useSidebarCollapsed();
  const title = collapsed ? "展开侧栏" : "收起侧栏";
  const ToggleIcon = collapsed ? ChevronsRight : ChevronsLeft;
  return (
    <aside
      className={collapsed ? "rail" : undefined}
      aria-label={back ? "设置目录" : "主目录"}
    >
      <div className="sidebar-edge" aria-hidden="true" />
      <div className="brand" data-tauri-drag-region>
        {!collapsed && (
          <>
            <img src={logo} alt="" draggable={false} width={22} height={22} />
            <span data-tauri-drag-region className="truncate">
              Agent Tips
            </span>
          </>
        )}
        <HoverTip side={collapsed ? "right" : "left"} content={title}>
          <button
            className="icon"
            type="button"
            aria-expanded={!collapsed}
            aria-label={title}
            onClick={toggle}
          >
            <ToggleIcon />
          </button>
        </HoverTip>
      </div>
      {back && <NavItem {...back} collapsed={collapsed} />}
      {back && !collapsed && <div className="settings-caption">设置</div>}
      <nav>
        {actions.map((a) => (
          <NavItem key={a.label} {...a} collapsed={collapsed} />
        ))}
      </nav>
      {collapsed ? rail : children}
      {collapsed
        ? railFooter && <div className="rail-foot">{railFooter}</div>
        : footer}
    </aside>
  );
}

/** 名称、选中态与更新标记在两种宽度下保持一致。仅图标模式使用右侧说明浮层。 */
export function NavItem({
  label,
  icon: Icon,
  active,
  onClick,
  disabled,
  dot,
  count,
  collapsed = true,
}: Action & { collapsed?: boolean }) {
  const hint = dot ? label + "，有新版本可下载" : label;
  const button = (
    <button
      type="button"
      className={"nav " + (active ? "selected" : "")}
      aria-label={hint}
      aria-current={active ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon />
      {!collapsed && label}
      {dot && <i className="new-dot" />}
      {!collapsed && count !== undefined && (
        <span className="ml-auto muted text-badge">{count}</span>
      )}
    </button>
  );
  return collapsed || dot ? (
    <HoverTip side="right" content={hint}>
      {button}
    </HoverTip>
  ) : (
    button
  );
}
/** 名称各异的组合和追问放在独立菜单中，避免一列重复的书签图标无法区分。 */
export function RailMenu({
  label,
  hint,
  icon: Icon,
  items,
  add,
  manage,
}: {
  label: string;
  /** 菜单说明由发起方提供，避免用显示名称判断业务类型。 */
  hint?: string;
  icon: LucideIcon;
  items: {
    name: string;
    id: string;
    run: () => void;
    /** 与展开列表共用动作说明与等待状态。图标只作视觉补充。 */
    description: string;
    disabled?: boolean;
    active?: boolean;
    fill?: boolean;
  }[];
  add: () => void;
  manage?: () => void;
}) {
  return (
    <Menu.Root>
      <HoverTip content={hint ?? label} side="right">
        <Menu.Trigger className="nav" aria-label={label}>
          <Icon />
        </Menu.Trigger>
      </HoverTip>
      <Menu.Portal>
        <Menu.Content
          className="menu rail-menu"
          onEscapeKeyDown={guardLayerEscape}
          onKeyDownCapture={guardMenuAction}
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
        >
          <Menu.Label className="muted text-caption px-2 py-1">
            {label}
          </Menu.Label>
          {items.map((item) => (
            <Menu.Item
              key={item.id}
              onSelect={item.run}
              disabled={item.disabled}
              aria-label={item.name}
              aria-description={item.description}
            >
              <span className="min-w-0 grow whitespace-normal [overflow-wrap:anywhere]">
                {item.name}
              </span>
              {item.fill && <TextCursorInput aria-hidden />}
              {item.active && <Check />}
            </Menu.Item>
          ))}
          {items.length > 0 && <Menu.Separator className="menu-separator" />}
          {manage && (
            <Menu.Item onSelect={manage}>
              <ListOrdered />
              管理{label}
            </Menu.Item>
          )}
          <Menu.Item onSelect={add}>
            <Plus />
            新建{label}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
