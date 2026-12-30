/**
 * 公开分享格式和个人备份分别使用白名单。分享引用只在包内有效，绝不把接收方的 ID 当作跨设备关联依据。
 * 所有入口在本地校验同一个 UTF-8 封装，不渲染 HTML，不请求链接或读取附件内容。
 * @author ahui
 */
import { z } from "zod";
import {
  comboSchema,
  issueKind,
  librarySchema,
  linkKey,
  notesKey,
  promptSchema,
  snapshotSchema,
  type Library,
  type Prompt,
} from "./prompts";
import { itemName } from "./organization";
import { roleOf } from "./workflow";
import { references } from "./references";
import { accountInfo, internalAddress } from "./privacy";

export const byteLimit = 8 * 1024 * 1024;
const key = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const localId = z.string().min(1);
const refs = z.array(key).max(2000);
const localRefs = z.array(localId);
const head = { format: z.literal("AgentTips"), version: z.literal(1) };
const prompt = promptSchema
  .omit({ id: true, star: true, online: true, passive: true })
  .extend({
    key,
    body: z
      .string()
      .max(512 * 1024)
      .refine((v) => !!v.trim()),
  })
  .strict();
const combo = comboSchema
  .omit({ id: true, ids: true, star: true, online: true })
  .extend({ key, refs: refs.min(1) })
  .strict();
const share = z
  .object({
    ...head,
    type: z.literal("share"),
    prompts: z.array(prompt).min(1).max(2000),
    combos: z.array(combo).max(500),
    shortcuts: refs,
    // 只允许所选模板的最小关联信息，引用包内键，禁止注入整套本机组织或任务来源。
    stages: z
      .array(
        z
          .object({
            flowId: localId.max(120),
            flow: itemName,
            id: localId.max(120),
            name: itemName,
            ref: key,
          })
          .strict(),
      )
      .max(2000)
      .optional(),
  })
  .strict();
const stored = snapshotSchema.shape;
const backup = z
  .object({
    ...head,
    type: z.literal("backup"),
    created: z.string().datetime(),
    // 1.0.0 个人备份没有本机组织配置。导入旧文件时沿用接收设备配置，
    // 由 librarySchema 按分类名称迁移备份中的模板，避免覆盖本机流程和阶段。
    organization: stored.organization.optional(),
    prompts: z.array(promptSchema.extend({ id: localId }).strict()),
    combos: z.array(
      comboSchema.extend({ id: localId, ids: localRefs.min(1) }).strict(),
    ),
    shortcutIds: localRefs,
    // 个人导出默认省略资料，恢复前的本机安全副本保留资料。缺省与显式空数组含义不同。
    rules: z.array(
      z
        .object({
          match: z.string(),
          name: z.string(),
          exact: z.boolean(),
          enabled: z.boolean(),
          task: z.string(),
          bug: z.string(),
          materials: z
            .array(
              z
                .object({
                  id: z.string().uuid(),
                  name: z.string().min(1).max(80),
                  variable: z.string().min(1).max(80),
                  value: z.string().max(4096),
                })
                .strict(),
            )
            .max(30)
            .optional(),
        })
        .strict(),
    ),
    theme: stored.theme,
    remember: stored.remember,
    dismissStar: z.boolean(),
    previousPrompts: stored.previousPrompts.optional(),
    history: stored.history.optional(),
  })
  .strict();
export type Share = z.infer<typeof share>;
export type Backup = z.infer<typeof backup>;
export type Selection = {
  prompts: string[];
  combos: string[];
  shortcuts: string[];
};
export const none: Selection = { prompts: [], combos: [], shortcuts: [] };
export type TransferMode = "import" | "export" | "backup" | "restore";
export type Transfer = {
  mode: TransferMode;
  selection?: Selection;
  /** 仅工作台即时分享使用的临时组合快照，不写入本地提示词库。 */
  snapshot?: { id: string; name: string; ids: string[] };
  raw?: string;
  /** 仅保存到本次恢复面板关闭。确认时重新读取同一来源，防止预览之后文件已被替换。 */
  reread?: () => Promise<string>;
  file?: boolean;
  error?: string;
};

/** WebView 的字符串、JSON 对象和 IPC 转义会同时占用内存。
 * 按设备内存的 1/16 预算并为 V8 最大字符串（约 512 Mi 个代码单元）留双倍转义空间。
 * 桌面端还按可用物理内存复核；无设备信息的预览环境采用 2 GiB 基线。
 */
export function checkPackageSize(bytes: number, personal: boolean) {
  const memory =
    (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 2;
  const budget = Math.min(255, memory * 64) * 1024 * 1024;
  if (bytes > (personal ? budget : byteLimit))
    throw Error(
      personal
        ? "备份超过当前设备的安全处理容量，请在内存更充足的电脑上恢复。"
        : "分享文件超过 8 MiB，请分批导出。",
    );
}
function unique(keys: string[], allowed?: Set<string>) {
  if (new Set(keys).size !== keys.length)
    throw Error("包内标识或引用重复，无法确定顺序，请重新导出。");
  const missing = allowed && keys.filter((k) => !allowed.has(k));
  if (missing?.length)
    throw Error(
      "存在 " + missing.length + " 个无效引用，请在来源库修复后重新导出。",
    );
}
/** 版本 1 是首个交换格式。数据库目录版本独立迁移，拒绝误传的快照、未知版本和任意 JSON。 */
export function parsePackage(raw: string): Share | Backup {
  // 大备份采用独立资源预算。只有通过封装和结构校验的备份才享受该额度。
  const bytes = new Blob([raw]).size;
  checkPackageSize(bytes, true);
  let value;
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw Error("内容不是完整 JSON，请重新复制分享内容。");
  }
  if (value?.type !== "backup") checkPackageSize(bytes, false);
  if (value?.format !== "AgentTips")
    throw Error("未识别 Agent Tips 分享或备份标识。");
  if (value.version !== 1)
    throw Error("不支持此文件版本，请使用兼容版本重新导出。");
  const parsed = z.discriminatedUnion("type", [share, backup]).safeParse(value);
  if (!parsed.success)
    throw Error(
      "字段、内容长度或条数不符合格式，请检查 " +
        parsed.error.issues[0]?.path.slice(0, 2).join(" / ").slice(0, 60) +
        "。",
    );
  const pack = parsed.data;
  if (pack.type === "share") {
    const keys = pack.prompts.map((p) => p.key);
    unique([...keys, ...pack.combos.map((c) => c.key)]);
    const valid = new Set(keys);
    for (const c of pack.combos) unique(c.refs, valid);
    unique(pack.shortcuts, valid);
    if (pack.stages) unique(pack.stages.map((s) => s.id));
  } else {
    const ids = pack.prompts.map((p) => p.id);
    unique(ids);
    unique(pack.combos.map((c) => c.id));
    unique(pack.shortcutIds, new Set(ids));
    const allowed = new Set(ids);
    for (const c of pack.combos) unique(c.ids, allowed);
    const combos = new Map(pack.combos.map((c) => [c.id, c]));
    const types = new Map(pack.prompts.map((p) => [p.id, issueKind(p)]));
    for (const r of pack.rules) {
      if (!r.name.trim() || !r.match.trim()) throw Error("项目规则不完整");
      for (const k of ["task", "bug"] as const) {
        const target = r[k];
        if (!target) continue;
        if (
          !combos
            .get(target)
            ?.ids.every((i) => !types.get(i) || types.get(i) === k)
        )
          throw Error("项目规则引用的组合已失效或类型不符");
      }
    }
    if (pack.history) unique(pack.history.map((h) => h.id));
  }
  return pack;
}
/** 编码后再走接收端校验，大包或损坏依赖不得产生接收方无法导入的文件。 */
export function encodePackage(pack: Share | Backup) {
  const raw = JSON.stringify(pack);
  parsePackage(raw);
  return raw;
}
/** 以不透明来源 UUID 辅助发现同一作者的修订，不能仅凭该值自动复用或覆盖。 */
function localSource(id: string) {
  // 包内只暴露命名空间哈希，不输出本地数据库 ID。来源标识只提示修订关系，不授权自动覆盖。
  let a = 1779033703 ^ id.length;
  let b = 3144134277 ^ id.length;
  let c = 1013904223 ^ id.length;
  let d = 2773480762 ^ id.length;
  for (let i = 0; i < id.length; i++) {
    const k = id.charCodeAt(i);
    a = Math.imul(a ^ k, 597399067);
    b = Math.imul(b ^ k, 2869860233);
    c = Math.imul(c ^ k, 951274213);
    d = Math.imul(d ^ k, 2716044179);
  }
  a =
    Math.imul(a ^ (a >>> 18), 597399067) ^
    Math.imul(b ^ (b >>> 22), 2869860233);
  b =
    Math.imul(b ^ (b >>> 18), 597399067) ^
    Math.imul(c ^ (c >>> 22), 2869860233);
  c =
    Math.imul(c ^ (c >>> 18), 597399067) ^
    Math.imul(d ^ (d >>> 22), 2869860233);
  d =
    Math.imul(d ^ (d >>> 18), 597399067) ^
    Math.imul(a ^ (a >>> 22), 2869860233);
  const hex = [a, b, c, d]
    .map((value) => (value >>> 0).toString(16).padStart(8, "0"))
    .join("");
  const bits = hex.split("");
  bits[12] = "5";
  bits[16] = ((parseInt(bits[16], 16) & 3) | 8).toString(16);
  const uuid = bits.join("");
  return `${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-${uuid.slice(12, 16)}-${uuid.slice(16, 20)}-${uuid.slice(20)}`;
}
export function sourceOf(item: { source?: string; id: string }) {
  if (item.source) return item.source;
  return localSource("agent-tips:local-source:" + item.id);
}
/** 按库中实际顺序选取定义，组合与追问独立保留各自的引用顺序。 */
export function buildShare(
  data: Library,
  selection: Selection,
  includeStages = false,
): Share {
  const combos = data.combos.filter((c) => selection.combos.includes(c.id));
  const shortcuts = data.shortcutIds.filter((i) =>
    selection.shortcuts.includes(i),
  );
  const ids = new Set([
    ...selection.prompts,
    ...shortcuts,
    ...combos.flatMap((c) => c.ids),
  ]);
  const prompts = data.prompts.filter((p) => ids.has(p.id));
  if (
    combos.length !== selection.combos.length ||
    prompts.length !== ids.size ||
    shortcuts.length !== selection.shortcuts.length
  )
    throw Error("选择已失效或缺少依赖，请检查组合后重新选择。");
  const local = new Map(prompts.map((p, i) => [p.id, "p" + i]));
  const ref = (id: string) => local.get(id)!;
  return {
    format: "AgentTips",
    version: 1,
    type: "share",
    prompts: prompts.map((p) => ({
      key: ref(p.id),
      name: p.name,
      body: p.body,
      category: p.category,
      categoryId: p.categoryId,
      constraint: p.constraint,
      role: roleOf(p),
      source: sourceOf(p),
    })),
    combos: combos.map((c, i) => ({
      key: "c" + i,
      name: c.name,
      source: sourceOf(c),
      refs: c.ids.map(ref),
    })),
    shortcuts: shortcuts.map(ref),
    ...(includeStages
      ? {
          stages: data.organization.flows
            .filter((f) => f.enabled && !f.deleted)
            .flatMap((f) =>
              data.organization.stages.flatMap((s) =>
                s.flowId === f.id &&
                s.enabled &&
                !s.deleted &&
                s.promptId &&
                ids.has(s.promptId)
                  ? [
                      {
                        flowId: f.id,
                        flow: f.name,
                        id: s.id,
                        name: s.name,
                        ref: ref(s.promptId),
                      },
                    ]
                  : [],
              ),
            ),
        }
      : {}),
  };
}
/**
 * 备份只包含本地业务库和可迁移偏好，排除连接设置、凭据和工作台草稿。
 * @param data 当前提示词库快照。
 * @param history 是否包含复制历史，个人导出默认关闭。
 * @param materials 是否包含项目资料路径和链接，个人导出默认关闭。
 * @param previous 是否携带有效模板的上一版，恢复前安全副本显式启用。
 * @returns 可供编码校验的个人备份，不读取文件实体。
 */
export function buildBackup(
  data: Library,
  history = false,
  materials = false,
  previous = false,
): Backup {
  const valid = new Set(data.prompts.map((p) => p.id));
  return {
    format: "AgentTips",
    version: 1,
    type: "backup",
    created: new Date().toISOString(),
    organization: data.organization,
    prompts: data.prompts,
    combos: data.combos,
    shortcutIds: data.shortcutIds,
    rules: data.integration.rules.map(({ materials: entries, ...rule }) =>
      materials ? { ...rule, materials: entries } : rule,
    ),
    theme: data.theme,
    remember: data.remember,
    dismissStar: data.dismissStar,
    // 空数组明确表示排除。旧包缺字段时只沿用仍然是同一内容的本机版本。
    previousPrompts: previous
      ? data.previousPrompts.filter((e) => valid.has(e.prompt.id))
      : [],
    ...(history ? { history: data.history } : {}),
  };
}
/**
 * @param data 当前库，保留本机连接设置及备份省略的历史。
 * @param pack 已校验的备份。省略资料时沿用同名且匹配条件相同的本机资料，显式空数组则清空。
 * @returns 待确认的新快照，不写库或触发登录。
 * @throws 合并结果不符合本地库结构时抛出校验错误。
 */
export function restoredLibrary(data: Library, pack: Backup): Library {
  const targets = new Map(pack.prompts.map((p) => [p.id, p]));
  const local = new Map(data.prompts.map((p) => [p.id, p]));
  // 旧版本没有独立的规则 ID。同名同条件时按照原顺序逐一对应，
  // 不允许把最后一条的私有路径同时发给所有同名规则。
  const keyOf = (rule: Backup["rules"][number]) =>
    JSON.stringify([rule.name, rule.match, rule.exact]);
  const currentMaterials = new Map<
    string,
    Library["integration"]["rules"][number]["materials"][]
  >();
  for (const rule of data.integration.rules) {
    const key = keyOf(rule);
    const group = currentMaterials.get(key) ?? [];
    group.push(rule.materials);
    currentMaterials.set(key, group);
  }
  return librarySchema.parse({
    ...data,
    catalogVersion: 3,
    organization: pack.organization ?? data.organization,
    prompts: pack.prompts,
    combos: pack.combos,
    shortcutIds: pack.shortcutIds,
    theme: pack.theme,
    remember: pack.remember,
    dismissStar: pack.dismissStar,
    previousPrompts: (pack.previousPrompts ?? data.previousPrompts).filter(
      ({ prompt: { id } }) =>
        targets.has(id) &&
        (pack.previousPrompts !== undefined ||
          JSON.stringify(targets.get(id)) === JSON.stringify(local.get(id))),
    ),
    history: pack.history ?? data.history,
    integration: {
      ...data.integration,
      rules: pack.rules.map((rule) => {
        const retained = currentMaterials.get(keyOf(rule))?.shift();
        return { ...rule, materials: rule.materials ?? retained ?? [] };
      }),
    },
  });
}
/** 文件名只提供建议。保留完整后缀，避免特殊字符、设备名和切断代理对。 */
export function filename(title: string, personal = false) {
  let stem =
    Array.from(title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_"))
      .slice(0, 65)
      .join("")
      .trim()
      .replace(/[. ]+$/, "") || "Agent Tips";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem))
    stem = "_" + stem;
  return stem + (personal ? ".agenttips-backup.json" : ".agenttips.json");
}

/** 对明确的文件引用提供变量化建议。代码围栏、行内代码、赋值字符串及模板内路径不自动改写。 */
function fileSlots(body: string, paths = references(body)) {
  const excluded = [
    ...body.matchAll(
      /^\s*(?:\x60{3}|~{3})[^\n]*\n[\s\S]*?(?:^\s*(?:\x60{3}|~{3})[^\n]*|$(?![\s\S]))|\x60[^\x60\n]*\x60/gm,
    ),
  ].map((m) => [m.index, m.index + m[0].length]);
  return paths.filter(
    (r) =>
      !/[{}]/.test(r.path) &&
      !excluded.some(([a, b]) => a <= r.start && r.start < b) &&
      !(
        body[r.outerStart] === '"' &&
        body
          .slice(body.lastIndexOf("\n", r.outerStart) + 1, r.outerStart)
          .trim()
      ),
  );
}
/** 汇总分享副本中的变量和路径。一个路径可能在正文能转换，在代码或赋值语句中仍需保留。 */
export function shareReview(pack: Share) {
  const fields = new Set<string>(),
    files = new Set<string>(),
    slots = new Set<string>(),
    retained = new Set<string>();
  const risks = new Set<string>();
  for (const p of pack.prompts) {
    for (const f of p.body.matchAll(/\{\{([^{}\r\n]+)\}\}/g))
      fields.add(f[1].trim().replace(/\?$/, "").trim());
    const paths = references(p.body);
    const editable = new Set(fileSlots(p.body, paths));
    for (const ref of paths) {
      files.add(ref.path);
      (editable.has(ref) ? slots : retained).add(ref.path);
    }
    const text = p.name + "\n" + p.body;
    if (internalAddress.test(text)) risks.add("内网地址或共享路径");
    if (accountInfo.test(text)) risks.add("可能包含账号或认证信息");
    if (/[a-z]:[\\/]|\/(?:home|Users)\//i.test(text)) risks.add("本机目录");
  }
  const used = new Set(fields);
  const names = new Map<string, string>();
  for (const path of slots) {
    const base =
      (path.split(/[\\/]/).pop() || "文件").slice(0, 32).replace(/[{}?]/g, "") +
      "路径";
    let name = base;
    for (let i = 2; used.has(name); i++) name = base + i;
    used.add(name);
    names.set(path, name);
  }
  return { risks: [...risks], files: [...files], names, fields, retained };
}
/** 错误只在本次分享的预览内定位原输入。路径不写进提示、日志或分享包。 */
export class ShareVariableError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * 用偏移量逐段替换，保留重复引用、Markdown 标签及外围符号。仅对分享副本生效。
 * @param pack 按当前选择与依赖重新生成的本地分享包。
 * @param names 原路径和本次待核实的必填变量名。去除名称两侧空白，不改路径原文。
 * @param fields 当前包已有的占位名，含选填项。
 * @returns 替换可转换路径的分享副本，不修改原提示词。
 * @throws ShareVariableError 名称无效、重名或会被接收端当作专用字段时停止转换。
 */
export function portableShare(
  pack: Share,
  names: Map<string, string>,
  fields: Set<string>,
) {
  const used = new Set(fields);
  for (const [path, raw] of names) {
    const name = raw.trim();
    if (!name || name.length > 80 || /[{}?\r\n]/.test(name))
      throw new ShareVariableError(
        path,
        "请填写有效的路径变量名，不含花括号或问号。",
      );
    // 正文渲染将说明视为选填，并将两种任务链接合并为 HTTP(S) 专用字段。
    // 不能把资料转换成接收方无法按必填路径填写的占位符。
    if (name === notesKey || name === linkKey || name === "任务链接")
      throw new ShareVariableError(
        path,
        "「" + name + "」是专用字段，请换一个路径变量名。",
      );
    if (used.has(name))
      throw new ShareVariableError(
        path,
        "路径变量「" + name + "」与已有变量重名，请改名。",
      );
    used.add(name);
  }
  return {
    ...pack,
    prompts: pack.prompts.map((p) => {
      let body = p.body;
      for (const r of fileSlots(p.body).reverse()) {
        const name = names.get(r.path);
        if (name)
          body =
            body.slice(0, r.start) +
            "{{" +
            name.trim() +
            "}}" +
            body.slice(r.end);
      }
      return { ...p, body };
    }),
  };
}
/** 本机识别内置用途仅使用明确的角色字段，不信任包内引用名。 */
export function sharedPrompt(p: Share["prompts"][number], id: string): Prompt {
  return {
    id,
    name: p.name,
    category: p.category,
    constraint: p.constraint ?? p.category === "规范",
    body: p.body,
    role: p.role,
    star: false,
    source: p.source,
  };
}
