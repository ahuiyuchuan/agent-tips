/**
 * 库与组合共用的分组排序。独立手柄避免点击正文、收藏或更多操作时触发拖拽。
 * @author ahui
 */
import {
  DndContext,
  type CollisionDetection,
  type Modifier,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensors,
  useSensor,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { useId, type ReactNode } from "react";
import { HoverTip } from "./HoverTip";

type Item = { id: string; name: string; star?: boolean };
/**
 * 自动滚动期间拖拽位移包含滚动补偿。使用实时指针和分组视口坐标判断放置边界，
 * 避免长列表滚动后误判。键盘传感器不提供指针，其可达目标由分组上下文限制。
 */
const withinGroup: CollisionDetection = (args) => {
  const pointer = args.pointerCoordinates;
  if (pointer) {
    const id = args.active.data.current?.sortable?.containerId;
    const container =
      typeof id === "string" ? document.getElementById(id) : null;
    if (!container) return [];
    // 已选工单在快捷面板内由外层统一滚动，内层列表可以是 overflow:visible。
    // 逐层核实可见边界，避免在被页脚遮住的列表部分松手仍改变顺序。
    for (
      let element: HTMLElement | null = container;
      element;
      element = element.parentElement?.closest<HTMLElement>(".scroll") ?? null
    ) {
      if (
        element !== container &&
        getComputedStyle(element).overflowY === "visible"
      )
        continue;
      const rect = element.getBoundingClientRect();
      if (
        pointer.x < rect.left ||
        pointer.x > rect.right ||
        pointer.y < rect.top ||
        pointer.y > rect.bottom
      )
        return [];
    }
  }
  return closestCenter(args);
};
/** 组织配置、提示词库和工单列表均为垂直排序，拖动时禁止横向位移以避免容器出现横向滚动条。 */
const restrictToVerticalAxis: Modifier = ({ transform }) => ({
  ...transform,
  x: 0,
});
/** 分组各自拥有碰撞范围。拖出分组时取消移动，键盘上下键也只能到达本组条目。 */
export function SortableList<T extends Item>({
  items,
  move,
  children,
  disabled = false,
  groupBy,
}: {
  items: T[];
  move: (from: string, to: string) => void;
  children: (item: T, index: number) => ReactNode;
  disabled?: boolean;
  /** 默认把收藏和未收藏分组；指定后按业务键隔离拖拽范围。 */
  groupBy?: (item: T) => string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  // 只读库筛选按原始可见顺序展示。业务分组暂停排序时保留同一行，避免异步刷新卸载输入框。
  if (disabled && !groupBy)
    return (
      <>
        {items.map((i, index) => (
          <div key={i.id}>{children(i, index)}</div>
        ))}
      </>
    );
  const groups = groupBy
    ? Array.from(
        items.reduce((map, item) => {
          const key = groupBy(item);
          const group = map.get(key);
          if (group) group.push(item);
          else map.set(key, [item]);
          return map;
        }, new Map<string, T[]>()),
      )
    : ([
        ["starred", items.filter((item) => !!item.star)],
        ["regular", items.filter((item) => !item.star)],
      ] as [string, T[]][]);
  return (
    <>
      {groups.map(([key, group]) => {
        if (!group.length) return null;
        return (
          <DndContext
            key={key}
            sensors={sensors}
            collisionDetection={withinGroup}
            modifiers={[restrictToVerticalAxis]}
            accessibility={{
              // 工单以原链接作为稳定 ID，读屏应使用与手柄相同的短名称，不朗读内部地址。
              announcements: {
                onDragStart: ({ active }) => {
                  const item = group.find((entry) => entry.id === active.id);
                  return (
                    item &&
                    "已拾取" + item.name + "，上下键移动，空格放下，Esc 取消。"
                  );
                },
                onDragOver: ({ over }) => {
                  const index = group.findIndex(
                    (entry) => entry.id === over?.id,
                  );
                  return index < 0
                    ? "已移出分组，松开将取消排序。"
                    : "目标为组内第 " +
                        (index + 1) +
                        " 项，共 " +
                        group.length +
                        " 项。";
                },
                onDragEnd: ({ active, over }) => {
                  const item = group.find((entry) => entry.id === active.id);
                  const index = group.findIndex(
                    (entry) => entry.id === over?.id,
                  );
                  if (!item || disabled || index < 0) return "已取消排序。";
                  return item.name + "已放在组内第 " + (index + 1) + " 项。";
                },
                onDragCancel: () => "已取消排序。",
              },
              screenReaderInstructions: {
                draggable:
                  "按空格开始排序，上下箭头移动，再按空格放下，Esc 取消。",
              },
            }}
            onDragEnd={({ active, over }) => {
              if (
                disabled ||
                !over ||
                active.id === over.id ||
                group.length < 2 ||
                !group.some((item) => item.id === active.id) ||
                !group.some((item) => item.id === over.id)
              )
                return;
              move(String(active.id), String(over.id));
            }}
          >
            <Group items={group} disabled={disabled}>
              {children}
            </Group>
          </DndContext>
        );
      })}
    </>
  );
}

/** 独立分组边界同时用于指针释放检测。 */
function Group<T extends Item>({
  disabled,
  items,
  children,
}: {
  disabled: boolean;
  items: T[];
  children: (item: T, index: number) => ReactNode;
}) {
  const id = useId();
  return (
    <div id={id}>
      <SortableContext
        id={id}
        items={items}
        strategy={verticalListSortingStrategy}
      >
        {items.map((i, index) => (
          <Row key={i.id} item={i} disabled={disabled || items.length < 2}>
            {children(i, index)}
          </Row>
        ))}
      </SortableContext>
    </div>
  );
}
function Row({
  item,
  disabled,
  children,
}: {
  item: Item;
  disabled: boolean;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled });
  return (
    <div
      className="sort-row"
      ref={setNodeRef}
      data-dragging={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <HoverTip content={disabled ? "当前分组暂不可排序" : "拖动调整组内顺序"}>
        <button
          type="button"
          className="icon sort-handle"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={"排序 " + item.name}
          disabled={disabled}
        >
          <GripVertical />
        </button>
      </HoverTip>
      {children}
    </div>
  );
}
