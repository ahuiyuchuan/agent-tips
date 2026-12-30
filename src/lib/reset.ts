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
import type { ConfigItem } from "./organization";

/** settings 仅恢复偏好，builtins 仅补齐缺失的内置项，只有 factory 重建全部业务数据。 */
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

/**
 * 补缺前按 ID 比对，在同一作用域避开重名。所有后缀只加在本次补入的内容上。
 * @param current 已验证的原库快照，使用保存顺序，不能是按收藏、搜索或工作台临时项排序的视图
 * @returns 预览与提交共用的计划。没有实际新增、恢复及阶段回绑时沿用原快照，不触发重置
 * @throws 补齐结果包含不合法引用时终止，原快照保持不变
 */
export function fillMissing(current: Library) {
  const additions: string[] = [],
    conflicts: string[] = [];
  function merge<
    T extends Pick<ConfigItem, "id" | "name"> & {
      deleted?: boolean;
      flowId?: string;
    },
  >(list: T[], seeds: T[], limit: number, kind: string) {
    const rows = [...list];
    for (const seed of seeds) {
      const index = rows.findIndex((r) => r.id === seed.id);
      const old = rows[index];
      if (old && !old.deleted) continue;
      const item = { ...(old ?? seed) };
      delete item.deleted;
      if (old && "enabled" in item) item.enabled = true;
      const name = item.name;
      for (
        let i = 1;
        rows.some(
          (r) =>
            !r.deleted &&
            r.flowId === item.flowId &&
            r.name.toLowerCase() === item.name.toLowerCase(),
        );
        i++
      ) {
        const suffix = i === 1 ? "（内置）" : "（内置 " + i + "）";
        item.name =
          name.slice(0, limit - suffix.length).replace(/[\uD800-\uDBFF]$/, "") +
          suffix;
      }
      if (name !== item.name)
        conflicts.push(
          kind + "「" + name + "」同名，补入为「" + item.name + "」",
        );
      additions.push(kind + " · " + item.name);
      if (old) rows[index] = item;
      else rows.push(item);
    }
    return rows;
  }
  const prompts = merge(current.prompts, defaults.prompts, 80, "提示词");
  const combos = merge(current.combos, defaults.combos, 80, "组合");
  const original = current.organization,
    seed = defaults.organization;
  const categories = merge(original.categories, seed.categories, 24, "分类");
  const flows = merge(original.flows, seed.flows, 24, "流程");
  const stages = merge(original.stages, seed.stages, 24, "阶段").map((s) => {
    // 仅在原种子模板刚被补齐且用户没有主动改绑时恢复关联。
    if (
      !s.promptId &&
      s.role &&
      !current.prompts.some((p) => p.id === s.role) &&
      prompts.some((p) => p.id === s.role)
    ) {
      const parent = flows.find((f) => f.id === s.flowId);
      additions.push(
        "阶段关联 · " + (parent ? parent.name + " → " : "") + s.name,
      );
      return { ...s, promptId: s.role };
    }
    return s;
  });
  const shortcuts = defaults.shortcutIds.filter(
    (id) => !current.shortcutIds.includes(id),
  );
  additions.push(
    ...shortcuts.map(
      (id) => "快捷追问 · " + prompts.find((p) => p.id === id)!.name,
    ),
  );
  // 所有可能改变内容的操作都已加入计划，包括有原 ID 但被逻辑删除的项与阶段回绑。
  // 没有缺项时不要为序列化顺序或历史默认字段创建一次无效写入。
  if (!additions.length)
    return {
      source: current,
      data: current,
      additions,
      conflicts,
      changed: false,
    };
  const data = librarySchema.parse({
    ...current,
    prompts,
    combos,
    shortcutIds: [...current.shortcutIds, ...shortcuts],
    organization: { ...original, categories, flows, stages },
  });
  return { source: current, data, additions, conflicts, changed: true };
}
export type BuiltinsPlan = ReturnType<typeof fillMissing>;

/**
 * 只按稳定 ID 还原内置项，名称相同的自定义内容保留原 ID。历史版本迁出的模板也按用户内容处理。
 * @param current 当前已验证的本地库，保留原始顺序，不能传入包含临时在线模板的工作台视图。
 * @param kind 本次明确确认的恢复范围。
 * @param drafts 当前窗口暂存的草稿。恢复偏好重新开启保存时需要一并接回。
 * @param savedWorkspace 最近一次保存的工作台，默认取本机版本。恢复偏好时也接回仅本次会话的保存点。
 * @param preview 恢复内置内容时传回已展示的同一份计划，版本改变须重新确认
 * @returns 完整数据与暂存草稿。已有 ID 和引用不需要重写。
 * @throws 数据结构或组合依赖无效时抛出校验错误，原快照不变。
 */
export function planReset(
  current: Library,
  kind: ResetKind,
  drafts: WorkspaceDraft[],
  savedWorkspace = current.savedWorkspace,
  preview?: BuiltinsPlan,
) {
  if (kind === "builtins") {
    const plan = preview ?? fillMissing(current);
    if (plan.source !== current)
      throw Error("提示词库已变化，请重新查看要补齐的内容。");
    return { data: plan.data, drafts };
  }
  const base = librarySchema.parse(defaults);
  if (kind === "factory") return { data: base, drafts: [] };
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
  return { data, drafts };
}
