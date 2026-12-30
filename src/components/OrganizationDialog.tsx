/**
 * 在原工作台上维护分类、流程和阶段。每次操作生成一个候选快照，落库成功才更新列表和引用。
 * @author ahui
 */
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useUnsaved } from "../hooks/useUnsaved";
import {
  available,
  categorySchema,
  itemName,
  organizationSchema,
  type ConfigItem,
  type Stage,
} from "../lib/organization";
import { type Library, type WorkspaceDraft } from "../lib/prompts";
import { Modal, FieldLabel } from "./ui";
import { Select } from "./ui/select";
import { IconButton } from "./ui/HoverTip";
import { focusFieldError } from "./ui/scroll";
import { rowLabels } from "./ui/row-labels";
import { SortableList } from "./ui/sortable-list";
import {
  ArrowLeft,
  FolderCog,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  Trash2,
} from "lucide-react";

type Mode = "categories" | "flows" | "stages";
const titles = { categories: "分类", flows: "流程", stages: "阶段" };
type Edit = {
  id?: string;
  name: string;
  promptId?: string;
  flowId?: string;
  remove?: boolean;
  target?: string;
};

/** 仅按稳定 ID 统计影响，快照里的正文和历史均不参与改写。 */
function impact(
  data: Library,
  mode: Mode,
  id: string,
  active: string[],
  drafts: WorkspaceDraft[],
  destination?: ConfigItem,
) {
  const steps = data.organization.stages.filter(
    (s) => !s.deleted && (mode === "flows" ? s.flowId === id : s.id === id),
  );
  const keys = new Set(
    mode === "categories"
      ? data.prompts.filter((p) => p.categoryId === id).map((p) => p.id)
      : steps.map((s) => s.promptId).filter((key): key is string => !!key),
  );
  const used = (ids: string[]) => ids.some((key) => keys.has(key));
  // 只统计这次直接删除实际失去的可用入口。已停用流程、已停用阶段和其他流程仍在用的模板另行保留。
  const enabledFlows = new Set(
    data.organization.flows.filter(available).map((f) => f.id),
  );
  const removed = new Set(steps.map((s) => s.id));
  const lost = new Set<string>(),
    kept = new Set<string>();
  for (const s of data.organization.stages) {
    if (s.promptId && available(s) && enabledFlows.has(s.flowId))
      (removed.has(s.id) ? lost : kept).add(s.promptId);
  }
  const orphaned = [...lost].filter((id) => !kept.has(id));
  return [
    mode === "categories"
      ? "涉及 " +
        keys.size +
        " 条提示词、" +
        data.combos.filter((c) => used(c.ids)).length +
        " 个组合、" +
        data.shortcutIds.filter((k) => keys.has(k)).length +
        " 条快捷追问。提示词移至「" +
        destination?.name +
        "」，保留原正文与引用"
      : destination
        ? (mode === "stages"
            ? "阶段本身及提示词关联会保留"
            : `将 ${steps.length} 个未删除阶段迁入目标流程，删除原流程。已停用阶段仍停用`) +
          "，草稿仍按原阶段定位"
        : "涉及 " +
          steps.length +
          " 个阶段，保留原提示词。直接删除将有 " +
          orphaned.length +
          " 条提示词失去可用阶段",
    "关联 " +
      drafts.filter((d) => used([...d.ids, ...(d.batch?.secondary ?? [])]))
        .length +
      " 份草稿" +
      (used(active) ? "，包括当前工作台引用" : ""),
    "保留工作台输入、历史与草稿正文。",
  ].join("。");
}

/** 删除保留可恢复记录。迁移流程时移动阶段本身，阶段 ID 与草稿绑定一起保留。 */
export function OrganizationDialog({
  data,
  initial,
  close,
  save,
  active,
  drafts,
  busy,
}: {
  data: Library;
  initial: "categories" | "flows";
  close: () => void;
  save: (next: Library) => Promise<boolean>;
  active: string[];
  drafts: WorkspaceDraft[];
  busy: boolean;
}) {
  const config = data.organization;
  const [flow, setFlow] = useState("");
  const mode: Mode = flow ? "stages" : initial;
  const title = titles[mode];
  const parent = config.flows.find((f) => f.id === flow);
  const [edit, setEdit] = useState<Edit>();
  const [error, setError] = useState<{
    message: string;
    field?: "organize-name" | "move-target";
  }>();
  const panel = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ id?: string }>();
  const [discard, setDiscard] = useState(false);
  const [sortBusy, setSortBusy] = useState(false);
  const lock = useRef(false);
  const items: ConfigItem[] = config[mode].filter(
    (row) => !flow || ("flowId" in row && row.flowId === flow),
  );
  const current = items.find((row) => row.id === edit?.id);
  // 三种配置只在各自的列表内要求 ID 唯一。未分类的只读规则不能影响同 ID 的流程或阶段。
  const passiveId = mode === "categories" ? config.fallbackId : undefined;
  const destinations = (
    mode === "categories" ? config.categories : config.flows
  ).filter((c) => available(c) && c.id !== (flow || edit?.id));
  const step =
    mode === "stages"
      ? config.stages.find((s) => s.id === edit?.id)
      : undefined;
  const destination = destinations.find((row) => row.id === edit?.target);
  const migrating = !!edit?.remove && mode === "stages" && !!destination;
  const destructive = !!edit?.remove && !migrating;
  // 编辑和恢复必须取同一份本地 ID 快照。缺失、从未关联和用户明确清空都不能靠同名条目补位。
  const fields = (row: ConfigItem): Edit => {
    const source =
      mode === "stages"
        ? config.stages.find((s) => s.id === row.id)
        : undefined;
    return {
      id: row.id,
      name: row.name,
      flowId: source?.flowId,
      promptId:
        source?.promptId && data.prompts.some((p) => p.id === source.promptId)
          ? source.promptId
          : undefined,
    };
  };
  const original = current
    ? fields(current)
    : { name: "", flowId: flow || undefined, promptId: undefined };
  const dirty =
    !!edit &&
    !edit.remove &&
    (edit.name.trim() !== original.name ||
      (edit.promptId || undefined) !== original.promptId ||
      edit.flowId !== original.flowId);
  const headline = !edit
    ? parent
      ? parent.name + " · 管理阶段"
      : "管理" + title
    : edit.remove
      ? migrating
        ? `迁移阶段「${edit.name}」到「${destination?.name}」`
        : destination
          ? `迁移到「${destination.name}」并删除${title}「${edit.name}」？`
          : `删除${title}「${edit.name}」？`
      : current?.deleted
        ? `恢复${title}「${current.name}」`
        : (current ? "编辑" : "新增") + title;
  useUnsaved(dirty, title + "编辑");
  const start = (next?: Edit, backId = edit?.id) => {
    pendingFocus.current = next ? {} : { id: backId };
    setEdit(next);
    setError(undefined);
    setDiscard(false);
  };
  const update = (change: Partial<Edit>) => {
    if (!edit || busy || lock.current) return;
    setEdit({ ...edit, ...change });
    setError(undefined);
  };
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root || busy || sortBusy) return;
    if (error) {
      // 字段错误要回到可修改的控件。写入错误仅在原处保留原因，不把名称误报为无效。
      focusFieldError(
        error.field ? document.getElementById(error.field) : null,
        root.querySelector("#organization-error"),
      );
      return;
    }
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = undefined;
    const row = Array.from(
      root.querySelectorAll<HTMLElement>("[data-config-id]"),
    ).find((el) => el.dataset.configId === pending.id);
    const target = edit
      ? root
          .closest(".modal")
          ?.querySelector<HTMLElement>(
            edit.remove ? "[data-cancel]" : "#organize-name",
          )
      : (row?.querySelector<HTMLElement>("button:not(:disabled,.danger)") ??
        root.querySelector<HTMLElement>("[data-create]"));
    if (target) {
      if (edit) root.scrollTop = 0;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [edit, flow, error, sortBusy, busy]);
  const cancel = () => {
    if (busy || lock.current) return;
    if (dirty) setDiscard(true);
    else if (edit) start();
    else close();
  };
  const persist = async (next: Library, message: string, backId?: string) => {
    if (lock.current || busy || sortBusy) return;
    const result = organizationSchema.safeParse(next.organization);
    if (!result.success) {
      const { message: reason, path } = result.error.issues[0];
      setError({
        message: reason + (edit?.remove ? "，请更换迁移目标" : "，请检查配置"),
        field: edit?.remove
          ? "move-target"
          : edit && path.at(-1) === "name"
            ? "organize-name"
            : undefined,
      });
      return;
    }
    lock.current = true;
    setError(undefined);
    setSortBusy(true);
    try {
      if (await save(next)) {
        if (edit) start(undefined, backId);
        toast.success(message);
      } else setError({ message: "保存失败，原配置仍可用，请重试" });
    } catch {
      setError({ message: "保存失败，输入已保留，请重试" });
    } finally {
      lock.current = false;
      setSortBusy(false);
    }
  };
  const fallbackUsed = data.prompts.some(
    (prompt) => prompt.categoryId === config.fallbackId,
  );
  // 未分类只在确有归属内容时出现，且始终作为被动状态，不参与管理和排序。
  const visibleItems = items.filter(
    (item) => item.id !== passiveId || fallbackUsed,
  );
  // 已删除的同名旧版本仍可分别恢复。只按本组实际可见序号辨认，恢复目标始终取 row.id。
  const archived = visibleItems.filter((item) => item.deleted);
  const archivedName = rowLabels(archived);
  const ordered = visibleItems.filter(
    (item) => !item.deleted && item.id !== passiveId,
  );
  const apply = (
    row: ConfigItem,
    change: Partial<ConfigItem> | { to: string },
  ) => {
    const list = [...config[mode]];
    if ("to" in change) {
      const from = ordered.findIndex((item) => item.id === row.id);
      const to = ordered.findIndex((item) => item.id === change.to);
      if (from < 0 || to < 0 || to >= ordered.length) return;
      const movable = ordered.map((item) => item.id);
      const [moved] = movable.splice(from, 1);
      movable.splice(to, 0, moved);
      const byId = new Map(ordered.map((item) => [item.id, item]));
      const slots = list
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => byId.has(item.id))
        .map(({ index }) => index);
      for (const [index, id] of slots.entries())
        list[id] = byId.get(movable[index])!;
    } else {
      const index = list.findIndex((item) => item.id === row.id);
      if (index < 0) return;
      list[index] = { ...row, ...change };
    }
    void persist(
      { ...data, organization: { ...config, [mode]: list } },
      "已更新" + title + "「" + row.name + "」",
    );
  };
  const submit = () => {
    if (!edit || busy || lock.current) return;
    const next = structuredClone(config);
    let prompts = data.prompts;
    let backId = edit.id;
    const rows: ConfigItem[] = next[mode];
    const original = rows.find((row) => row.id === edit.id);
    if (edit.remove && original) {
      const target = destinations.find((d) => d.id === edit.target);
      if (mode === "categories") {
        if (!target) {
          setError({
            message: "请先新增或启用一个替代分类",
            field: "move-target",
          });
          return;
        }
        prompts = prompts.map((p) =>
          p.categoryId === original.id
            ? { ...p, category: target.name, categoryId: target.id }
            : p,
        );
      } else if (target) {
        // 迁移后保留阶段。删除流程时仅将其下有效记录移动到目标，已删除记录留待恢复。
        for (const s of next.stages)
          if (
            !s.deleted &&
            (mode === "flows" ? s.flowId === original.id : s.id === original.id)
          )
            s.flowId = target.id;
      }
      if (mode !== "stages" || !target) original.deleted = true;
    } else {
      const valid = (
        mode === "categories" ? categorySchema : itemName
      ).safeParse(edit.name);
      if (!valid.success) {
        setError({
          message:
            "请输入有效的" +
            title +
            "名称，最多 24 个字符" +
            (mode === "categories" ? "，避开系统筛选项" : ""),
          field: "organize-name",
        });
        return;
      }
      const row = original ?? {
        id: crypto.randomUUID(),
        enabled: true,
        name: valid.data,
      };
      backId = row.id;
      row.name = valid.data;
      if (row.deleted) {
        delete row.deleted;
        row.enabled = true;
      }
      if (mode === "stages") {
        const step = row as Stage;
        step.flowId = edit.flowId || flow;
        if (step.promptId !== (edit.promptId || null)) delete step.role;
        step.promptId = edit.promptId || null;
      }
      if (!original) rows.push(row);
    }
    void persist(
      { ...data, prompts, organization: next },
      (migrating
        ? "已迁移"
        : destructive
          ? destination
            ? "已迁移并删除"
            : "已删除"
          : current?.deleted
            ? "已恢复"
            : "已更新") +
        title +
        "「" +
        edit.name.trim() +
        "」",
      backId,
    );
  };
  return (
    <Modal
      title={headline}
      locked={busy || sortBusy}
      confirmation={destructive ? "danger" : undefined}
      close={cancel}
      titleHelp={
        edit
          ? undefined
          : {
              title: "管理" + title,
              children:
                mode === "stages"
                  ? "可拖动调整阶段顺序，也可以新增、编辑、停用、恢复或删除阶段。"
                  : mode === "flows"
                    ? "可拖动调整流程顺序，也可以进入流程管理阶段。"
                    : "可拖动调整分类顺序，也可以新增、重命名、停用、恢复或删除分类。",
            }
      }
    >
      <div ref={panel} className="organization-manager scroll min-h-0">
        {!edit && (
          <>
            <div className="field-heading flex organization-list-heading">
              <strong className="field-title">
                {parent ? (
                  <button
                    className="btn"
                    onClick={() => {
                      start(undefined, flow);
                      setFlow("");
                    }}
                  >
                    <ArrowLeft />
                    返回流程
                  </button>
                ) : (
                  title + "顺序"
                )}
              </strong>
              <button
                className="btn"
                disabled={busy || sortBusy}
                data-create
                onClick={() => start({ name: "", flowId: flow || undefined })}
              >
                <Plus />
                新增{title}
              </button>
            </div>
            {!visibleItems.length && <p className="muted">暂无{title}</p>}
            <SortableList
              items={ordered}
              disabled={busy || sortBusy}
              groupBy={() => mode + (flow || "")}
              move={(from, to) => {
                const source = ordered.find((item) => item.id === from);
                if (!source || !ordered.some((item) => item.id === to)) return;
                void apply(source, { to });
              }}
            >
              {(row, _, label) => {
                const editAction = mode === "stages" ? "编辑关联" : "重命名";
                const step = mode === "stages" ? (row as Stage) : undefined;
                return (
                  <div
                    className="organization-row"
                    data-config-id={row.id}
                    key={row.id}
                    role="group"
                    aria-label={label}
                  >
                    <strong>
                      {row.name}
                      {!row.enabled && " · 已停用"}
                      {step && (
                        <span className="block muted text-caption">
                          {data.prompts.find((p) => p.id === step.promptId)
                            ?.name ?? "未关联提示词"}
                        </span>
                      )}
                    </strong>
                    {mode === "flows" && (
                      <IconButton
                        title="管理阶段"
                        aria-label={"管理阶段 · " + label}
                        disabled={busy || sortBusy}
                        onClick={() => {
                          start();
                          setFlow(row.id);
                        }}
                      >
                        <FolderCog />
                      </IconButton>
                    )}
                    <IconButton
                      title={row.enabled ? "停用" : "启用"}
                      aria-label={
                        (row.enabled ? "停用" : "启用") + " · " + label
                      }
                      disabled={busy || sortBusy}
                      onClick={() => apply(row, { enabled: !row.enabled })}
                    >
                      <Power />
                    </IconButton>
                    <IconButton
                      title={editAction}
                      aria-label={editAction + " · " + label}
                      disabled={busy || sortBusy}
                      onClick={() => start(fields(row))}
                    >
                      <Pencil />
                    </IconButton>
                    <IconButton
                      title="删除"
                      aria-label={"删除 · " + label}
                      className="icon danger"
                      disabled={busy || sortBusy}
                      onClick={() =>
                        start({
                          id: row.id,
                          name: row.name,
                          remove: true,
                          target:
                            mode === "categories" ? config.fallbackId : "",
                        })
                      }
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                );
              }}
            </SortableList>
            {visibleItems
              .filter((item) => item.id === passiveId)
              .map((row) => (
                <div
                  className="organization-row organization-passive"
                  key={row.id}
                  role="group"
                  aria-label={row.name}
                >
                  <strong>{row.name}</strong>
                </div>
              ))}
            {archived.map((row) => (
              <div
                className="organization-row"
                data-config-id={row.id}
                key={row.id}
                role="group"
                aria-label={archivedName(row)}
              >
                <strong>{row.name} · 已删除</strong>
                <IconButton
                  title="恢复"
                  aria-label={"恢复 · " + archivedName(row)}
                  disabled={busy || sortBusy}
                  onClick={() => start(fields(row))}
                >
                  <RotateCcw />
                </IconButton>
              </div>
            ))}
          </>
        )}
        {edit && (
          <form
            id="organization-edit"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {edit.remove && edit.id ? (
              <>
                <p>
                  {impact(data, mode, edit.id, active, drafts, destination)}
                </p>
                <FieldLabel htmlFor="move-target">
                  {mode === "categories" ? "迁移到分类" : "迁移到其他流程"}
                </FieldLabel>
                <Select
                  id="move-target"
                  label="迁移目标"
                  value={edit.target ?? ""}
                  disabled={busy || sortBusy}
                  aria-invalid={error?.field === "move-target"}
                  aria-describedby={
                    error?.field === "move-target"
                      ? "organization-error"
                      : undefined
                  }
                  onChange={(target) => update({ target })}
                  options={[
                    ...(mode === "categories"
                      ? []
                      : [["", "直接删除，保留未关联内容"] as const]),
                    ...destinations.map((c) => [c.id, c.name] as const),
                  ]}
                />
                {mode === "categories" && !destinations.length && (
                  <p role="alert">请先新增或启用一个替代分类</p>
                )}
              </>
            ) : (
              <>
                <FieldLabel htmlFor="organize-name" required>
                  {title}名称
                </FieldLabel>
                <input
                  id="organize-name"
                  aria-required="true"
                  className="field"
                  autoFocus
                  maxLength={24}
                  value={edit.name}
                  disabled={busy || sortBusy}
                  aria-invalid={error?.field === "organize-name"}
                  aria-describedby={
                    error?.field === "organize-name"
                      ? "organization-error"
                      : undefined
                  }
                  onChange={(event) => update({ name: event.target.value })}
                />
                {flow && (
                  <>
                    <FieldLabel htmlFor="organize-flow">所属流程</FieldLabel>
                    <Select
                      id="organize-flow"
                      label="所属流程"
                      disabled={busy || sortBusy}
                      value={edit.flowId ?? flow}
                      onChange={(flowId) => update({ flowId })}
                      options={config.flows
                        .filter((f) => f.id === flow || available(f))
                        .map((f) => [f.id, f.name])}
                    />
                    {current?.deleted && !original.promptId && (
                      <p className="muted text-caption">
                        {step?.promptId || step?.role
                          ? "原提示词已不可用。"
                          : "未关联提示词。"}
                        可另选提示词，或保留空关联。
                      </p>
                    )}
                    {parent &&
                      !available(parent) &&
                      edit.flowId === parent.id && (
                        <p className="muted text-caption">
                          所属流程仍停用，保存不会自动启用流程。
                        </p>
                      )}
                    <FieldLabel htmlFor="organize-prompt">
                      关联提示词
                    </FieldLabel>
                    <Select
                      id="organize-prompt"
                      label="关联提示词"
                      disabled={busy || sortBusy}
                      value={edit.promptId ?? ""}
                      onChange={(promptId) =>
                        update({ promptId: promptId || undefined })
                      }
                      options={[
                        ["", "未关联提示词"],
                        ...data.prompts.map(
                          (p) => [p.id, p.name + " · " + p.category] as const,
                        ),
                      ]}
                    />
                  </>
                )}
              </>
            )}
          </form>
        )}
        {error && (
          <p className="danger" id="organization-error" role="alert">
            {error.message}
          </p>
        )}
        {discard && (
          <Modal
            confirmation="danger"
            title="放弃本次编辑？"
            close={() => setDiscard(false)}
          >
            <div className="buttons justify-end">
              <button
                data-initial-focus
                className="btn"
                onClick={() => setDiscard(false)}
              >
                继续编辑
              </button>
              <button className="btn danger" onClick={() => start()}>
                放弃
              </button>
            </div>
          </Modal>
        )}
      </div>
      {edit && (
        <div className="buttons justify-end">
          <button
            type="button"
            data-cancel
            className="btn"
            disabled={busy || sortBusy}
            onClick={cancel}
          >
            取消
          </button>
          <button
            form="organization-edit"
            type="submit"
            className={destructive ? "btn danger" : "btn primary"}
            disabled={
              busy ||
              sortBusy ||
              !!(edit.remove && mode === "categories" && !edit.target)
            }
          >
            {edit.remove
              ? edit.target
                ? mode === "stages"
                  ? "迁移阶段"
                  : "迁移并删除"
                : "确认删除"
              : current?.deleted
                ? "确认恢复"
                : "保存"}
          </button>
        </div>
      )}
    </Modal>
  );
}
