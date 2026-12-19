/**
 * 构造恢复后的完整快照。先在内存处理引用，再由调用方一次落库，避免未完成的恢复影响用户工作台。
 * @author ahui
 */
import { defaults } from "../data/defaults";
import { z } from "zod";
import {
  librarySchema,
  snapshotSchema,
  type Library,
  type WorkspaceDraft,
} from "./prompts";
import { roleOf } from "./workflow";

/** settings 仅恢复偏好，builtins 补齐并还原内置项，只有 factory 重建全部业务数据。 */
export type ResetKind = "settings" | "builtins" | "factory";

/** 用户确认重置或双库恢复时的保护副本另存当前会话，不含账号口令或令牌。即时和定期备份不接收此对象。 */
const sessionSchema = z.object({
  currentDraft: snapshotSchema.shape.savedWorkspace,
  // 没有写入业务库的独立工作台保存点。旧会话可省略，不挤占暂存名额。
  savedWorkspace: snapshotSchema.shape.savedWorkspace,
  drafts: snapshotSchema.shape.workspaceDrafts.removeDefault(),
  sidebarCollapsed: z.boolean().optional(),
  zenView: z
    .object({
      kind: z.enum(["task", "bug"]),
      sort: z.enum(["id", "priority", "deadline"]),
    })
    .optional(),
});
export type ResetSession = z.infer<typeof sessionSchema>;

/** 只接受允许备份的会话字段。校验不通过时终止操作，错误中不包含工作台原文。 */
export function checkedSession(session: ResetSession) {
  const result = sessionSchema.safeParse(session);
  if (!result.success)
    throw Error("当前工作台或草稿无法安全备份，请先检查并保存内容。");
  return result.data;
}

// 避免保留副本与恢复项重名。截断采用与库校验一致的 UTF-16 长度，不能把表情截成半个字符。
function preserveName(name: string, reserved: Set<string>, used: Set<string>) {
  if (!reserved.has(name)) return name;
  let next = name;
  for (let i = 1; used.has(next); i++) {
    const suffix = i === 1 ? "（保留）" : "（保留 " + i + "）";
    next =
      name.slice(0, 80 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") +
      suffix;
  }
  used.add(next);
  return next;
}

/**
 * 只按稳定 ID 还原内置项，名称相同的自定义内容保留原 ID。历史版本迁出的模板也按用户内容处理。
 * @param current 当前已验证的本地库，保留原始顺序，不能传入包含临时在线模板的工作台视图。
 * @param kind 本次明确确认的恢复范围。
 * @param drafts 当前窗口暂存的草稿。恢复偏好重新开启保存时需要一并接回。
 * @param savedWorkspace 最近一次保存的工作台，默认取本机版本。恢复偏好时也接回仅本次会话的保存点。
 * @returns 完整数据、副本引用映射和暂存草稿。仅在存储成功后应用这些映射。
 * @throws 数据结构或组合依赖无效时抛出校验错误，原快照不变。
 */
export function planReset(
  current: Library,
  kind: ResetKind,
  drafts: WorkspaceDraft[],
  savedWorkspace = current.savedWorkspace,
) {
  const base = librarySchema.parse(defaults);
  const promptIds = new Map<string, string>();
  const comboIds = new Map<string, string>();
  const prompt = (id: string) => promptIds.get(id) ?? id;
  const combo = (id: string) => comboIds.get(id) ?? id;
  const remapDraft = (d: WorkspaceDraft): WorkspaceDraft => ({
    ...d,
    ids: d.ids.map(prompt),
    batch: d.batch && { ...d.batch, secondary: d.batch.secondary.map(prompt) },
  });
  const scenario = (key: string) => {
    if (key.startsWith("p:")) return "p:" + prompt(key.slice(2));
    if (key.startsWith("c:")) return "c:" + combo(key.slice(2));
    return key;
  };
  if (kind === "factory")
    return { data: base, prompt, scenario, remapDraft, drafts: [] };
  if (kind === "settings") {
    const data = librarySchema.parse({
      ...current,
      theme: base.theme,
      remember: base.remember,
      dismissStar: base.dismissStar,
      globalSearch: base.globalSearch,
      persistDrafts: base.persistDrafts,
      workspaceDrafts: drafts,
      savedWorkspace,
    });
    return { data, prompt, scenario, remapDraft, drafts };
  }

  const builtinPrompts = new Map(base.prompts.map((p) => [p.id, p]));
  const promptNames = new Set(base.prompts.map((p) => p.name));
  const usedPrompts = new Set([
    ...promptNames,
    ...current.prompts.map((p) => p.name),
  ]);
  for (const item of current.prompts) {
    const original = builtinPrompts.get(item.id);
    // 单独变更收藏不生成新内容。正文、用途、来源或安全属性不同，都不能当作原模板覆盖。
    if (
      original &&
      item.name === original.name &&
      item.category === original.category &&
      item.body === original.body &&
      roleOf(item) === roleOf(original) &&
      !item.online &&
      !item.source &&
      !item.passive
    )
      continue;
    if (original) promptIds.set(item.id, crypto.randomUUID());
    base.prompts.push({
      ...item,
      id: prompt(item.id),
      role: original ? roleOf(item) : item.role,
      name: preserveName(item.name, promptNames, usedPrompts),
    });
  }
  const builtinCombos = new Map(base.combos.map((c) => [c.id, c]));
  const comboNames = new Set(base.combos.map((c) => c.name));
  const usedCombos = new Set([
    ...comboNames,
    ...current.combos.map((c) => c.name),
  ]);
  for (const item of current.combos) {
    const original = builtinCombos.get(item.id);
    const ids = item.ids.map(prompt);
    // 组合自身未编辑但某个依赖变成保留副本时，原业务组合也必须可以继续使用。
    if (
      original &&
      !item.source &&
      !item.online &&
      item.name === original.name &&
      ids.length === original.ids.length &&
      ids.every((id, i) => id === original.ids[i])
    )
      continue;
    if (original) comboIds.set(item.id, crypto.randomUUID());
    base.combos.push({
      ...item,
      id: combo(item.id),
      ids,
      name: preserveName(item.name, comboNames, usedCombos),
    });
  }
  const data = librarySchema.parse({
    ...current,
    prompts: base.prompts,
    combos: base.combos,
    shortcutIds: [...base.shortcutIds, ...current.shortcutIds.map(prompt)],
    previousPrompts: current.previousPrompts.map((entry) =>
      promptIds.has(entry.prompt.id)
        ? {
            ...entry,
            prompt: {
              ...entry.prompt,
              id: prompt(entry.prompt.id),
              role: roleOf(entry.prompt),
            },
          }
        : entry,
    ),
    savedWorkspace:
      current.savedWorkspace && remapDraft(current.savedWorkspace),
    workspaceDrafts: current.workspaceDrafts.map(remapDraft),
    history: current.history.map((h) => ({
      ...h,
      sourceId: h.sourceId && prompt(h.sourceId),
      promptIds: h.promptIds?.map(prompt),
      draft: h.draft && { ...h.draft, ids: h.draft.ids.map(prompt) },
    })),
    integration: {
      ...current.integration,
      rules: current.integration.rules.map((r) => ({
        ...r,
        task: combo(r.task),
        bug: combo(r.bug),
      })),
    },
  });
  return { data, prompt, scenario, remapDraft, drafts: drafts.map(remapDraft) };
}
