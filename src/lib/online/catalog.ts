/**
 * 在线协议只允许文本、分类和有序引用。正式目录和私有目录共用解析器，
 * 验证完整份数据后才允许桌面服务替换缓存，绝不信任服务器指定的操作或跳转地址。
 * @author ahui
 */
import { z } from "zod";
/** 在线协议独立于每台设备的分类名称和启用状态。 */
export const onlineCategories = [
  "需求",
  "Bug",
  "文档",
  "复核",
  "规范",
] as const;
import { roles } from "../workflow";

const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !/[\u0000-\u001f\u007f]/u.test(s));
const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
const date = z.string().date();
const common = z.object({
  id: uuid,
  version: z.number().int().positive().safe(),
  name: label(80),
  category: z.enum(onlineCategories),
  description: label(300),
  tags: z.array(label(32)).max(12).default([]),
  author: label(80),
  createdAt: date,
  updatedAt: date,
  license: label(100).optional(),
  pr: z.number().int().positive().safe().optional(),
  path: z
    .string()
    .max(240)
    .regex(/^prompts\/(?:templates|combinations)\/[\w-]+\.(?:md|json)$/)
    .optional(),
});
/** 只允许工作台实际支持的变量，防止畸形占位符和对象内置属性被当作填写字段。 */
function validVariables(text: string) {
  if (text.includes("{{{") || text.includes("}}}")) return false;
  let count = 0;
  for (const [, raw] of text.matchAll(/\{\{([^{}\r\n]+)\}\}/gu)) {
    const name = raw.trim().replace(/\?$/, "").trim();
    if (
      ++count > 256 ||
      !name ||
      name.length > 80 ||
      name.includes("?") ||
      Object.hasOwn(Object.prototype, name) ||
      name === "prototype"
    )
      return false;
  }
  return !/\{\{|\}\}/u.test(text.replace(/\{\{[^{}\r\n]+\}\}/gu, ""));
}
const prompt = common
  .extend({
    body: z
      .string()
      .max(50000)
      .refine((s) => !!s.trim() && !s.includes("\0") && validVariables(s)),
    role: z.enum(roles).optional(),
    dependencyOnly: z.literal(true).optional(),
  })
  .strict();
const combination = common
  .extend({ ids: z.array(uuid).min(1).max(100) })
  .strict();
const schema = z
  .object({
    schemaVersion: z.literal(1),
    revision: label(160),
    updatedAt: date,
    prompts: z.array(prompt).max(2000),
    combinations: z.array(combination).max(500),
  })
  .strict();
// 新版工作流可能增加用途枚举。保留完整结构校验，只隔离用途尚不可用的条目及其组合。
const wireSchema = schema.extend({
  prompts: z.array(prompt.extend({ role: label(80).optional() })).max(2000),
});
export type Catalog = z.infer<typeof schema> & { unsupported?: string[] };
export type OnlinePrompt = z.infer<typeof prompt>;
export type OnlineCombo = z.infer<typeof combination>;
export type OnlineItem = OnlinePrompt | OnlineCombo;
export type OnlineStatus =
  | "添加"
  | "已添加"
  | "有更新"
  | "本地已修改"
  | "存在差异"
  | "同名提示词"
  | "同名组合"
  | "来源已移除"
  | "来源已停用";

/**
 * @param input 当前来源返回的 JSON 对象或上次已验证的缓存。
 * @returns 完整可用的单一来源目录，允许显式空目录。
 * @throws 版本过高、字段无效、重复身份、跨目录引用或依赖缺失时抛出不含正文的错误。
 */
export function parseCatalog(input: unknown): Catalog {
  if (
    input &&
    typeof input === "object" &&
    "schemaVersion" in input &&
    input.schemaVersion !== 1
  )
    throw Error("VERSION:当前软件不支持该目录版本，请检查来源或更新软件");
  const parsed = wireSchema.safeParse(input);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join(".");
    throw Error("目录格式或变量不兼容" + (path ? " · " + path : ""));
  }
  const data = parsed.data;
  const templates = new Map(
    data.prompts.map((p) => [
      p.id,
      { length: p.body.length, fields: p.body.match(/\{\{/g)?.length ?? 0 },
    ]),
  );
  const all = [...data.prompts, ...data.combinations];
  if (new Set(all.map((item) => item.id)).size !== all.length)
    throw Error("目录中存在重复 ID");
  for (const item of all) {
    if (item.createdAt > item.updatedAt)
      throw Error("条目更新时间早于收录日期");
    if (
      "ids" in item &&
      (new Set(item.ids).size !== item.ids.length ||
        item.ids.some((id) => !templates.has(id)))
    )
      throw Error("组合中存在重复或缺失的提示词");
    if ("ids" in item) {
      let length = 0,
        fields = 0;
      for (const id of item.ids) {
        const cost = templates.get(id)!;
        length += cost.length;
        fields += cost.fields;
      }
      if (length > 500000 || fields > 512)
        throw Error("组合正文或变量数量超出限制");
    }
  }
  const unavailable = new Set<string>();
  const supportsRole = (p: (typeof data.prompts)[number]): p is OnlinePrompt =>
    !p.role || roles.some((r) => r === p.role);
  const prompts = data.prompts.filter((p): p is OnlinePrompt => {
    if (supportsRole(p)) return true;
    unavailable.add(p.id);
    return false;
  });
  const combinations = data.combinations.filter((c) => {
    if (c.ids.some((id) => unavailable.has(id))) unavailable.add(c.id);
    return !unavailable.has(c.id);
  });
  const unsupported = all
    .filter(
      (item) =>
        unavailable.has(item.id) &&
        !("dependencyOnly" in item && item.dependencyOnly),
    )
    .map((item) => item.name);
  if (
    !prompts.some((p) => !p.dependencyOnly) &&
    !combinations.length &&
    unsupported.length
  )
    throw Error("VERSION:当前版本不支持该目录中的模板用途，请更新软件");
  return {
    ...data,
    prompts,
    combinations,
    ...(unsupported.length ? { unsupported } : {}),
  };
}

/**
 * @param catalog 已通过完整校验的单一来源目录。更新时间来自目录，不能以客户端的检查时刻替代。
 * @returns 可独立使用的条数、组合数及受影响的不可用项，隐藏依赖不独立计数。
 */
export function catalogSummary(catalog: Catalog) {
  return {
    prompts: catalog.prompts.filter((p) => !p.dependencyOnly).length,
    combinations: catalog.combinations.length,
    skipped: catalog.unsupported?.length ?? 0,
    updatedAt: catalog.updatedAt,
  };
}

/**
 * 同一来源手动刷新时比较可见条目。每个模板只比较一次，组合按引用顺序和依赖变更判断，
 * 不展开重复的长正文。修订号、日期和版本单独变化不算内容更新。
 * @param previous 同一来源的上次有效快照。首载及从演示切到真实目录时不传。
 * @param next 已校验并确认缓存的新目录。
 * @returns 普通通知文案，不包含目录名称和私有正文。
 */
export function refreshMessage(previous: Catalog | undefined, next: Catalog) {
  if (!previous) return "已刷新当前来源";
  const content = (p: OnlineItem) =>
    JSON.stringify([
      p.name,
      p.category,
      p.description,
      p.tags,
      p.author,
      p.license,
      "ids" in p ? p.ids : [p.body, p.role],
    ]);
  const old = new Map(
    [...previous.prompts, ...previous.combinations].map((p) => [
      p.id,
      content(p),
    ]),
  );
  const changed = new Set(
    next.prompts.filter((p) => old.get(p.id) !== content(p)).map((p) => p.id),
  );
  const visible = new Set(
    [
      ...previous.prompts.filter((p) => !p.dependencyOnly),
      ...previous.combinations,
    ].map((p) => p.id),
  );
  let added = 0,
    updated = 0;
  for (const p of [...next.prompts, ...next.combinations]) {
    if ("dependencyOnly" in p && p.dependencyOnly) continue;
    if (!visible.delete(p.id)) added++;
    else if (
      "ids" in p
        ? old.get(p.id) !== content(p) || p.ids.some((id) => changed.has(id))
        : changed.has(p.id)
    )
      updated++;
  }
  const changes = [
    added && "新增 " + added + " 项",
    updated && "更新 " + updated + " 项",
    visible.size && "移除 " + visible.size + " 项",
  ].filter(Boolean);
  return changes.length
    ? "目录已更新，" + changes.join("，") + "。"
    : "当前已是最新目录。";
}
