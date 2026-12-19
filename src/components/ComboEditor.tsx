/**
 * 组合和快捷追问共用有序提示词选择器。所有调整留在弹窗草稿，确认保存才更新引用。
 * @author ahui
 */
import { useUnsaved } from "../hooks/useUnsaved";
import { useLayoutEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { FieldLabel, Modal } from "./ui";
import { HoverTip, IconButton } from "./ui/HoverTip";
import { excerpt } from "../lib/fragmentSearch";
import { Highlight, SearchInput } from "./ui/search-input";
import { HelpTip } from "./ui/HelpTip";
import { matches, type Combo, type Prompt } from "../lib/prompts";
import { SortableList } from "./ui/sortable-list";
import { reorderIds } from "../lib/order";

type Props = {
  prompts: Prompt[];
  close: () => void;
  busy: boolean;
} & (
  | { kind: "combo"; initial: Combo; save: (value: Combo) => void }
  | {
      kind: "shortcuts";
      initial: { ids: string[] };
      save: (ids: string[]) => void;
    }
);

/** 组合首项为主模板且必须命名，快捷追问各项独立，允许保存空列表。 */
export function OrderedPromptEditor(props: Props) {
  const { initial, prompts, close, busy } = props;
  const shortcuts = props.kind === "shortcuts";
  const initialName = props.kind === "combo" ? props.initial.name : "";
  const [name, setName] = useState(initialName);
  const [ids, setIds] = useState(initial.ids);
  const changed =
    name !== initialName ||
    ids.length !== initial.ids.length ||
    ids.some((id, i) => id !== initial.ids[i]);
  const canSave =
    !busy && (shortcuts ? changed : !!name.trim() && ids.length > 0);
  const order = useRef<HTMLDivElement>(null);
  const reveal = useRef<number>();
  // 添加到长列表末尾或连续移动时，让刚刚操作的条目始终留在可见区域。
  useLayoutEffect(() => {
    if (reveal.current !== undefined) {
      order.current
        ?.querySelectorAll<HTMLElement>(".sort-row")
        .item(reveal.current)
        ?.scrollIntoView?.({ block: "nearest" });
      reveal.current = undefined;
    }
  }, [ids]);
  const [search, setSearch] = useState("");
  const [discard, setDiscard] = useState(false);
  useUnsaved(changed, "组合或快捷追问");
  const cancel = () => {
    if (busy) return;
    if (changed) setDiscard(true);
    else close();
  };

  const move = (from: string, to: string) => {
    const next = reorderIds(ids, from, to);
    if (next.every((id, index) => id === ids[index])) return;
    reveal.current = next.indexOf(from);
    setIds(next);
  };
  const lookup = new Map(prompts.map((p) => [p.id, p]));
  const selected = new Set(ids);
  const matched = prompts.filter((p) => matches(p, search));
  const choices = matched.filter((p) => !selected.has(p.id));
  return (
    <Modal
      title={
        props.kind === "shortcuts"
          ? "管理快捷追问"
          : props.initial.id
            ? "编辑组合"
            : initial.ids.length
              ? "保存组合"
              : "新建组合"
      }
      close={cancel}
    >
      <form
        noValidate
        className="flex flex-col min-h-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSave) return;
          if (props.kind === "shortcuts") props.save(ids);
          else props.save({ ...props.initial, name, ids });
        }}
      >
        {shortcuts ? (
          <p className="muted text-caption">
            从提示词库添加，按下方顺序在侧栏显示。移出后仍保留原提示词。
          </p>
        ) : (
          <div>
            <FieldLabel
              htmlFor="combo-name"
              required
              className="field-name field-label-block"
            >
              组合名称
            </FieldLabel>
            <input
              id="combo-name"
              required
              aria-required="true"
              autoFocus
              maxLength={80}
              className="field"
              placeholder="组合名称"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        )}
        <div className="flex gap-2 items-center">
          <strong>已选 {ids.length} 项</strong>
          {shortcuts ? (
            <HelpTip title="如何使用快捷追问">
              无变量时点击即复制，有变量时先填写并预览。追问独立使用，不带入工作台的草稿或工单。
            </HelpTip>
          ) : (
            <HelpTip title="如何保存和使用常用组合">
              第一项是主提示词，其余片段按顺序追加。保存后可从侧栏使用，组合只记录提示词和顺序，不包含工单和本次填写内容。
            </HelpTip>
          )}
        </div>
        {!!ids.length && (
          <div
            ref={order}
            className="order scroll !overflow-y-auto max-h-40 min-h-12 !mb-0 shrink-0"
            aria-label="已选提示词顺序"
          >
            <SortableList
              items={ids.map((id) => ({
                id,
                name: lookup.get(id)?.name ?? "已删除的提示词",
              }))}
              groupBy={() => "selected"}
              move={move}
            >
              {(item, index) => (
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <span className="muted text-caption w-8 shrink-0">
                    {!shortcuts && ids[0] === item.id ? "主项" : index + 1}
                  </span>
                  <HoverTip
                    content={
                      item.name +
                      "\n" +
                      (lookup.get(item.id)?.body ?? "").slice(0, 200)
                    }
                    delay={300}
                  >
                    <span className="truncate flex-1">{item.name}</span>
                  </HoverTip>
                  <IconButton
                    title={shortcuts ? "移出快捷追问" : "从组合移除这条提示词"}
                    onClick={() =>
                      setIds((current) => current.filter((v) => v !== item.id))
                    }
                  >
                    <X />
                  </IconButton>
                </div>
              )}
            </SortableList>
          </div>
        )}
        <SearchInput
          placeholder="搜索并添加提示词"
          value={search}
          onChange={setSearch}
        />
        <div className="scroll h-52">
          {choices.map((p) => (
            <HoverTip
              key={p.id}
              content={p.name + "\n" + p.body.slice(0, 200)}
              delay={300}
              side="right"
            >
              <button
                type="button"
                className="option"
                onClick={() => {
                  reveal.current = ids.length;
                  setIds([...ids, p.id]);
                }}
              >
                <Plus />
                <span className="truncate">
                  <Highlight text={p.name} query={search} />
                  {search.trim() &&
                    !p.name
                      .toLowerCase()
                      .includes(search.trim().toLowerCase()) && (
                      <span className="muted ml-2">
                        <Highlight
                          text={excerpt(p.body, search)}
                          query={search}
                        />
                      </span>
                    )}
                </span>
                <small className="ml-auto shrink-0 muted text-caption">
                  {p.category}
                </small>
              </button>
            </HoverTip>
          ))}
          {!choices.length && (
            <p className="muted py-3">
              {!prompts.length
                ? "请先在提示词库新建提示词"
                : !matched.length
                  ? "没有匹配的提示词"
                  : search.trim()
                    ? "匹配的提示词已全部添加"
                    : "已添加全部提示词"}
            </p>
          )}
        </div>
        <div className="buttons">
          <button type="button" className="btn" onClick={cancel}>
            取消
          </button>
          <HoverTip
            content={
              busy
                ? "正在保存，请稍候"
                : shortcuts
                  ? changed
                    ? "更新侧栏快捷追问"
                    : "尚未调整快捷追问"
                  : !name.trim()
                    ? "请先填写组合名称"
                    : !ids.length
                      ? "请至少选择一条提示词"
                      : "保存提示词及顺序到常用组合"
            }
          >
            <button type="submit" className="btn primary" disabled={!canSave}>
              保存
            </button>
          </HoverTip>
        </div>
      </form>
      {discard && (
        <Modal
          title={shortcuts ? "放弃快捷追问的调整？" : "放弃未保存的组合？"}
          close={() => setDiscard(false)}
        >
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setDiscard(false)}
            >
              继续编辑
            </button>
            <button className="btn danger" onClick={close}>
              放弃修改
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
