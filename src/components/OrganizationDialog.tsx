/**
 * 在原工作台上维护分类、流程和阶段。每次操作生成一个候选快照，落库成功才更新列表和引用。
 * @author ahui
 */
import { useRef, useState } from "react";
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
  const orphaned = [...keys].filter(
    (key) =>
      !data.organization.stages.some(
        (s) =>
          s.promptId === key &&
          !steps.includes(s) &&
          available(s) &&
          data.organization.flows.some(
            (f) => f.id === s.flowId && available(f),
          ),
      ),
  );
  return [
    mode === "categories"
      ? "涉及 " +
        keys.size +
        " 条提示词、" +
        data.combos.filter((c) => used(c.ids)).length +
        " 个组合、" +
        data.shortcutIds.filter((k) => keys.has(k)).length +
        " 条快捷追问"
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
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const [sortBusy, setSortBusy] = useState(false);
  const lock = useRef(false);
  const items: ConfigItem[] = config[mode].filter(
    (row) => !flow || ("flowId" in row && row.flowId === flow),
  );
  const current = items.find((row) => row.id === edit?.id);
  const fallback = mode === "categories" && config.fallbackId === edit?.id;
  const destinations = (
    mode === "categories" ? config.categories : config.flows
  ).filter((c) => available(c) && c.id !== (flow || edit?.id));
  const dirty =
    !!edit &&
    !edit.remove &&
    (edit.name !== (current?.name ?? "") ||
      edit.promptId !==
        ((current as Stage | undefined)?.promptId ?? undefined) ||
      edit.flowId !== (flow || undefined));
  useUnsaved(dirty, title + "编辑");
  const start = (next?: Edit) => {
    setEdit(next);
    setError("");
    setDiscard(false);
  };
  const cancel = () => {
    if (busy || lock.current) return;
    if (dirty) setDiscard(true);
    else if (edit) start();
    else close();
  };
  const persist = async (next: Library, message: string) => {
    if (lock.current || busy || sortBusy) return;
    const result = organizationSchema.safeParse(next.organization);
    if (!result.success) {
      setError(result.error.issues[0].message + "，请先调整名称或迁移目标");
      return;
    }
    lock.current = true;
    setSortBusy(true);
    try {
      if (await save(next)) {
        start();
        toast.success(message);
      } else setError("保存失败，原配置仍可用，请重试");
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
    (item) =>
      mode !== "categories" || item.id !== config.fallbackId || fallbackUsed,
  );
  const ordered = visibleItems.filter(
    (item) => !item.deleted && item.id !== config.fallbackId,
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
      const movableIds = new Set(ordered.map((item) => item.id));
      const slots = list
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => movableIds.has(item.id))
        .map(({ index }) => index);
      for (const [index, id] of slots.entries())
        list[id] = ordered.find((item) => item.id === movable[index])!;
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
    const rows: ConfigItem[] = next[mode];
    const original = rows.find((row) => row.id === edit.id);
    if (edit.remove && original) {
      const target = destinations.find((d) => d.id === edit.target);
      if (mode === "categories") {
        if (!target) {
          setError("请先新增或启用一个替代分类");
          return;
        }
        prompts = prompts.map((p) =>
          p.categoryId === original.id
            ? { ...p, category: target.name, categoryId: target.id }
            : p,
        );
        if (fallback) next.fallbackId = target.id;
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
        setError(
          "请输入有效的" + title + "名称，最多 24 个字符，避开系统筛选项",
        );
        return;
      }
      const row = original ?? {
        id: crypto.randomUUID(),
        enabled: true,
        name: valid.data,
      };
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
      "已更新" + title + "「" + edit.name.trim() + "」",
    );
  };
  return (
    <Modal
      title={parent ? parent.name + " · 管理阶段" : "管理" + title}
      close={cancel}
      titleHelp={{
        title: "管理" + title,
        children:
          mode === "stages"
            ? "可拖动调整阶段顺序，也可以新增、编辑、停用、恢复或删除阶段。"
            : mode === "flows"
              ? "可拖动调整流程顺序，也可以进入流程管理阶段。"
              : "可拖动调整分类顺序，也可以新增、重命名、停用、恢复或删除分类。",
      }}
    >
      <div className="organization-manager scroll min-h-0">
        {!edit && (
          <>
            <div className="field-heading flex organization-list-heading">
              <strong className="field-title">
                {parent ? (
                  <button
                    className="btn"
                    onClick={() => {
                      start();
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
              {(row) => {
                const pinned =
                  mode === "categories" && row.id === config.fallbackId;
                const step = mode === "stages" ? (row as Stage) : undefined;
                return (
                  <div
                    className="organization-row"
                    key={row.id}
                    role="group"
                    aria-label={row.name}
                  >
                    <strong>
                      {row.name}
                      {row.deleted
                        ? " · 已删除"
                        : !row.enabled
                          ? " · 已停用"
                          : ""}
                      {step && (
                        <span className="block muted text-caption">
                          {data.prompts.find((p) => p.id === step.promptId)
                            ?.name ?? "未关联提示词"}
                        </span>
                      )}
                    </strong>
                    {!row.deleted && (
                      <>
                        {mode === "flows" && (
                          <IconButton
                            title="管理阶段"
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
                          disabled={busy || sortBusy}
                          onClick={() => apply(row, { enabled: !row.enabled })}
                        >
                          <Power />
                        </IconButton>
                      </>
                    )}
                    <IconButton
                      title={
                        row.deleted ? "恢复" : step ? "编辑关联" : "重命名"
                      }
                      disabled={busy || sortBusy}
                      onClick={() =>
                        start({
                          id: row.id,
                          name: row.name,
                          flowId: flow || undefined,
                          promptId: step?.promptId ?? undefined,
                        })
                      }
                    >
                      {row.deleted ? <RotateCcw /> : <Pencil />}
                    </IconButton>
                    {!row.deleted && row.id !== config.fallbackId && (
                      <IconButton
                        title="删除"
                        className="icon danger"
                        disabled={busy || sortBusy}
                        onClick={() =>
                          start({
                            id: row.id,
                            name: row.name,
                            remove: true,
                            target:
                              mode === "categories"
                                ? pinned
                                  ? destinations.find((d) => d.id !== row.id)
                                      ?.id
                                  : config.fallbackId
                                : "",
                          })
                        }
                      >
                        <Trash2 />
                      </IconButton>
                    )}
                  </div>
                );
              }}
            </SortableList>
            {visibleItems
              .filter((item) => item.id === config.fallbackId)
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
            {visibleItems
              .filter((item) => item.deleted)
              .map((row) => (
                <div
                  className="organization-row"
                  key={row.id}
                  role="group"
                  aria-label={row.name}
                >
                  <strong>{row.name} · 已删除</strong>
                  <IconButton
                    title="恢复"
                    disabled={busy || sortBusy}
                    onClick={() => start({ id: row.id, name: row.name })}
                  >
                    <RotateCcw />
                  </IconButton>
                </div>
              ))}
          </>
        )}
        {edit && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {edit.remove && edit.id ? (
              <>
                <strong>删除「{edit.name}」？</strong>
                <p>{impact(data, mode, edit.id, active, drafts)}</p>
                <FieldLabel htmlFor="move-target">
                  {fallback
                    ? "替代分类"
                    : mode === "categories"
                      ? "迁移到分类"
                      : "迁移到其他流程"}
                </FieldLabel>
                <Select
                  id="move-target"
                  label="迁移目标"
                  value={edit.target ?? ""}
                  onChange={(target) => setEdit({ ...edit, target })}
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
                  className="field"
                  autoFocus
                  maxLength={24}
                  value={edit.name}
                  disabled={busy}
                  onChange={(event) =>
                    setEdit({ ...edit, name: event.target.value })
                  }
                />
                {flow && (
                  <>
                    <FieldLabel htmlFor="organize-flow">所属流程</FieldLabel>
                    <Select
                      id="organize-flow"
                      label="所属流程"
                      disabled={busy || sortBusy}
                      value={edit.flowId ?? flow}
                      onChange={(flowId) => setEdit({ ...edit, flowId })}
                      options={config.flows
                        .filter((f) => f.id === flow || available(f))
                        .map((f) => [f.id, f.name])}
                    />
                    <FieldLabel htmlFor="organize-prompt">
                      关联提示词
                    </FieldLabel>
                    <Select
                      id="organize-prompt"
                      label="关联提示词"
                      disabled={busy || sortBusy}
                      value={edit.promptId ?? ""}
                      onChange={(promptId) => setEdit({ ...edit, promptId })}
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
            <div className="buttons justify-end">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={cancel}
              >
                取消
              </button>
              <button
                className="btn primary"
                disabled={
                  busy ||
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
          </form>
        )}
        {error && (
          <p className="danger" role="alert">
            {error}
          </p>
        )}
        {discard && (
          <Modal title="放弃本次编辑？" close={() => setDiscard(false)}>
            <div className="buttons justify-end">
              <button className="btn" onClick={() => setDiscard(false)}>
                继续编辑
              </button>
              <button className="btn" onClick={() => start()}>
                放弃
              </button>
            </div>
          </Modal>
        )}
      </div>
    </Modal>
  );
}
