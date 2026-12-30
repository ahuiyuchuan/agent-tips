/**
 * 本机组织配置随主库一次提交。名称只用于显示和旧格式的首次匹配，数组位置即持久排序。
 * @author ahui
 */
import { z } from "zod";
import { flows, roles } from "./workflow";
import type { Prompt } from "./prompts";

export const builtinCategories = [
  "需求",
  "Bug",
  "文档",
  "复核",
  "规范",
] as const;
export const itemName = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .refine((name) => !/[\p{Cc}]/u.test(name));
export const categorySchema = itemName.refine(
  (name) => !["全部", "全部分类", "收藏", "快捷追问", "最近"].includes(name),
);
const id = z.string().min(1).max(120);
const common = z
  .object({
    id,
    name: itemName,
    enabled: z.boolean(),
    deleted: z.boolean().optional(),
  })
  .strict();
const category = common.extend({ name: categorySchema });
const stage = common.extend({
  flowId: id,
  promptId: z.string().min(1).nullable(),
  // 用途只供缺失种子恢复使用，手动改绑后清除，避免同用途副本抢占原关联。
  role: z.enum(roles).optional(),
});
const distinct = (values: string[]) => new Set(values).size === values.length;
export const organizationSchema = z
  .object({
    categories: z.array(category),
    fallbackId: id,
    flows: z.array(common),
    stages: z.array(stage),
  })
  .strict()
  .superRefine((config, ctx) => {
    for (const key of ["categories", "flows", "stages"] as const) {
      const rows = config[key];
      if (!distinct(rows.map((row) => row.id)))
        ctx.addIssue({ code: "custom", message: "配置 ID 重复" });
      const names = rows
        .filter((row) => !row.deleted)
        .map((row) =>
          JSON.stringify([
            "flowId" in row ? row.flowId : "",
            row.name.toLowerCase(),
          ]),
        );
      if (!distinct(names))
        // 表单按字段路径决定回焦，避免错误提示改字后丢失定位。不同流程允许重名。
        ctx.addIssue({
          code: "custom",
          path: [key, "name"],
          message: "同一范围内的名称重复",
        });
    }
    if (
      !config.categories.some((c) => c.id === config.fallbackId && available(c))
    )
      ctx.addIssue({ code: "custom", message: "至少保留一个可用分类" });
    const ids = new Set(config.flows.map((f) => f.id));
    if (config.stages.some((s) => !ids.has(s.flowId)))
      ctx.addIssue({ code: "custom", message: "阶段找不到所属流程" });
  });
export type Organization = z.infer<typeof organizationSchema>;
export type Stage = Organization["stages"][number];
export type ConfigItem = Organization["categories"][number];
/** 停用或已删除的项保留原序，只从新选择中移除。 */
export function available(item: ConfigItem) {
  return item.enabled && !item.deleted;
}

/** 旧库与新库共享固定种子。阶段 ID 包含所属流程，多个收尾阶段可以引用同一提示词。 */
export function seedOrganization(): Organization {
  const names: Record<string, string> = {
    通用: "通用",
    需求: "需求",
    Bug: "Bug",
    文档: "说明文档",
  };
  return {
    fallbackId: "unassigned",
    categories: [
      ...builtinCategories.map((name) => ({
        id: "category:" + name,
        name,
        enabled: true,
      })),
      { id: "unassigned", name: "未分类", enabled: true },
    ],
    flows: Object.keys(flows).map((id) => ({
      id,
      name: names[id],
      enabled: true,
    })),
    stages: Object.entries(flows).flatMap(([flowId, steps]) =>
      steps.map(([role, name]) => ({
        id: flowId + ":" + role,
        flowId,
        role,
        name,
        promptId: role,
        enabled: true,
      })),
    ),
  };
}

/**
 * 为模板解析分类，不检查流程阶段。编辑器预览单份旧版本时也使用这套规则，
 * 避免用不完整的提示词集合推算整份组织的阶段关联。
 * @param prompts 本地模板或待比对的旧版本，不修改输入。
 * @param saved 已校验的本机组织配置；首次迁移未提供时才从旧分类提取默认用途。
 * @returns 解析后的模板及分类副本。已绑定的 ID 失效时退到兜底，不按同名认领。
 */
export function bindCategories(prompts: Prompt[], saved?: Organization) {
  const config = saved ?? seedOrganization();
  const categories = [...config.categories];
  const byId = new Map(
    categories.filter((c) => !c.deleted).map((c) => [c.id, c]),
  );
  const byName = new Map(
    [...byId.values()].map((c) => [c.name.toLowerCase(), c]),
  );
  const fallback = byId.get(config.fallbackId)!;
  const mapped: Prompt[] = prompts.map((p) => {
    let target =
      saved && p.categoryId
        ? (byId.get(p.categoryId) ?? fallback)
        : byName.get(p.category.toLowerCase());
    if (!target) {
      const base = "local:" + p.category;
      let id = base;
      for (let n = 2; categories.some((c) => c.id === id); n++)
        id = base + "-" + n;
      target = { id, name: p.category, enabled: true };
      categories.push(target);
      byName.set(p.category.toLowerCase(), target);
      byId.set(id, target);
    }
    return {
      ...p,
      category: target.name,
      categoryId: target.id,
      constraint: p.constraint ?? (!saved && p.category === "规范"),
    };
  });
  return { organization: { ...config, categories }, prompts: mapped };
}

/**
 * 主库读取时按完整模板集合校正组织配置，旧分类确定性分配 ID，重读或重试不会增殖。
 * @param prompts 本地库完整模板，不包含历史副本或临时在线试填。
 * @param saved 已解析配置，旧版本没有此字段。
 * @returns 不修改输入的组织配置与模板快照，失效的阶段关联置空。
 */
export function organize(prompts: Prompt[], saved?: Organization) {
  const { organization: config, prompts: mapped } = bindCategories(
    prompts,
    saved,
  );
  const present = new Set(prompts.map((p) => p.id));
  const stages = config.stages.map((s) =>
    s.promptId && !present.has(s.promptId) ? { ...s, promptId: null } : s,
  );
  return { organization: { ...config, stages }, prompts: mapped };
}

/** 已删除的模板保留空关联，等待显式重新关联或补齐原种子。 */
export function stageTarget(step: Stage, prompts: Prompt[]) {
  return prompts.find((p) => p.id === step.promptId);
}

/** 在多流程共用模板时才使用上次显式选择，任意无关联模板都没有高亮阶段。 */
export function activeStage(
  config: Organization,
  prompt: Prompt | undefined,
  previous: string,
  stageId?: string,
) {
  if (!prompt) return;
  const matches = config.stages.filter((s) => s.promptId === prompt.id);
  const chosen = matches.find((s) => s.id === stageId);
  if (chosen) return chosen;
  if (stageId) return undefined;
  const visible = matches.filter(
    (s) =>
      available(s) &&
      config.flows.some((f) => f.id === s.flowId && available(f)),
  );
  return visible.find((s) => s.flowId === previous) ?? visible[0] ?? matches[0];
}
