/**
 * 统一管理模板、片段、组合与历史的格式。组合只引用提示词 ID，
 * 编辑原文即可更新所有组合；历史保留复制时的文本，不受后续编辑影响。
 * @author ahui
 */
import { roles, roleOf } from "./workflow";
import { isMaterialField, materialFieldKinds } from "./material-fields";
import {
  references as fileReferences,
  pathsIn,
  type FileState,
} from "./references";
import { z } from "zod";
import integration from "../data/integration.json";
import {
  available,
  builtinCategories,
  categorySchema,
  organizationSchema,
  organize,
  type Organization,
} from "./organization";
export { categorySchema };
/** 新选择只展示启用项。独立试填页未传入主库时仍可显示已有分类。 */
export function localCategories(
  prompts: readonly Prompt[],
  config?: Organization,
): string[] {
  if (!config)
    return [
      ...new Set([...builtinCategories, ...prompts.map((p) => p.category)]),
    ];
  const fallbackName = config.categories.find(
    (category) => category.id === config.fallbackId,
  )?.name;
  const assigned = new Set(prompts.map((prompt) => prompt.categoryId));
  return config.categories
    .filter(
      (category) =>
        available(category) &&
        (category.id !== config.fallbackId ||
          assigned.has(category.id) ||
          prompts.some((prompt) => prompt.category === fallbackName)),
    )
    .map((category) => category.name);
}
const label = z.string().trim().min(1).max(80);
/** 只存不透明标识和比较基准。来源地址、访问令牌和缓存始终留在桌面服务中。 */
const onlineLink = z
  .object({
    origin: z.string().min(1).max(100),
    id: z.string().uuid(),
    version: z.number().int().positive().safe(),
    base: z.string().uuid(),
    // 另存副本可能自动改名，单独记录原版摘要以区分本地和上游修改。
    upstream: z.string().uuid(),
  })
  .strict();
export type OnlineLink = z.infer<typeof onlineLink>;
export const promptSchema = z.object({
  // 在线副本脱离更新关系后仍不自动解析正文中的本机路径。
  passive: z.boolean().optional(),
  online: onlineLink.optional(),
  role: z.enum(roles).optional(),
  source: z.string().uuid().optional(),
  id: z.string().min(1),
  name: label,
  category: categorySchema,
  categoryId: z.string().min(1).max(120).optional(),
  constraint: z.boolean().optional(),
  // 代码和 Markdown 可以从缩进行开始，校验空白时保留用户输入的格式。
  body: z.string().refine((value) => !!value.trim()),
  star: z.boolean(),
});
/** 临时草稿会保存未提交的业务输入，因此仅进入本机数据快照，分享包和个人备份另行排除。 */
const ticketSchema = z.object({
  id: z.number().int().nonnegative(),
  title: z.string(),
  link: z.string(),
  status: z.string(),
  priority: z.string(),
  project: z.string(),
  product: z.string(),
  execution: z.string(),
  deadline: z.string(),
  kind: z.enum(["task", "bug"]),
  note: z.string().optional(),
  warning: z.string().optional(),
});
export const workspaceDraftSchema = z.object({
  // 临时模板只随引用它们的草稿存储。关闭持久化后仅驻留内存。
  snapshots: z.array(promptSchema).max(2000).optional(),
  id: z.string().uuid(),
  name: label,
  updatedAt: z.number().nonnegative().default(0),
  ids: z.array(z.string()).max(2000),
  batch: z
    .object({
      items: z.array(ticketSchema).max(2000),
      // 旧客户端读取草稿要求该字段存在。仅保留兼容值，生成器不再读取展示偏好。
      linksOnly: z.boolean().optional(),
      referencesPaused: z.boolean().optional(),
      secondary: z.array(z.string()).max(2000),
      references: z.array(ticketSchema).max(2000).optional(),
    })
    .optional(),
  mode: z.enum(["all", "task", "bug"]),
  include: z.boolean(),
  notesOn: z.boolean(),
  lastFlow: z.string().min(1).max(120),
  stageId: z.string().min(1).max(120).optional(),
  values: z.record(z.string()).default({}),
  override: z
    .object({
      base: z.string(),
      text: z.string(),
      fromBatch: z.boolean(),
      passive: z.boolean().optional(),
    })
    .optional(),
  imported: z.record(z.string()).default({}),
  zenServer: z.string().optional(),
  zenAccount: z.string().optional(),
});
export type WorkspaceDraft = z.infer<typeof workspaceDraftSchema>;
export const comboSchema = z.object({
  online: onlineLink.optional(),
  source: z.string().uuid().optional(),
  star: z.boolean().optional(),
  id: z.string().min(1),
  name: label,
  ids: z.array(z.string()).min(1),
});
export const historyLimit = 40;
export const snapshotSchema = z.object({
  version: z.literal(1),
  catalogVersion: z
    .union([z.literal(1), z.literal(2), z.literal(3)])
    .default(1),
  organization: organizationSchema.optional(),
  dismissStar: z.boolean().default(false),
  // 只允许非敏感偏好进入快照。规则中的组合 ID 在使用时重新解析，已删除的引用不生效。
  integration: z
    .object({
      enabled: z.boolean(),
      server: z.string(),
      cache: z.boolean(),
      remember: z.boolean(),
      // 仅保存系统凭据的随机绑定标识，避免账号切换时误用残留记录。
      binding: z.string().uuid().optional(),
      rules: z.array(
        z.object({
          match: z.string(),
          name: z.string(),
          exact: z.boolean(),
          enabled: z.boolean(),
          task: z.string(),
          bug: z.string(),
          materials: z
            .array(
              z.object({
                id: z.string().uuid(),
                name: label,
                variable: label,
                value: z.string().max(4096),
              }),
            )
            .max(30)
            .default([]),
        }),
      ),
    })
    .default(integration),
  // 仅保留应用内双击 Shift。旧版本的桌面快捷键字段只按兼容数据读取，不再作为设置项或监听条件。
  globalSearch: z
    .object({ enabled: z.boolean().default(true) })
    .default({ enabled: true }),
  persistDrafts: z.boolean().default(true),
  // 活动草稿的最近成功保存版本独立于八个暂存位。旧库无此字段，启动后由用户主动取回。
  savedWorkspace: workspaceDraftSchema.optional(),
  workspaceDrafts: z.array(workspaceDraftSchema).max(8).default([]),
  previousPrompts: z
    .array(
      z.object({ prompt: promptSchema, savedAt: z.number().nonnegative() }),
    )
    .max(1000)
    .default([]),
  prompts: z.array(promptSchema),
  combos: z.array(comboSchema),
  // 缺字段的历史库保留当年的四个默认追问，后续按有效引用过滤。显式空数组不补回。
  shortcutIds: z
    .array(z.string())
    .default(["changes", "remaining", "files", "message"]),
  history: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        text: z.string(),
        time: z.number(),
        passive: z.literal(true).optional(),
        // 仅随历史保留来源。旧记录按一次使用处理，批量预览只记录实际输出的模板 ID。
        sourceId: z.string().optional(),
        promptIds: z.array(z.string()).optional(),
        copies: z.number().int().positive().safe().optional(),
        // 仅组合复制保存可继续编辑的当前字段，原文复制与旧历史仍可独立使用。
        draft: z
          .object({
            snapshots: z.array(promptSchema).max(2000).optional(),
            ids: z.array(z.string()),
            values: z.record(z.string()),
          })
          .optional(),
      }),
    )
    .max(historyLimit),
  remember: z.boolean(),
  theme: z.enum(["system", "light", "dark"]),
});
export const librarySchema = snapshotSchema
  .refine((data) => {
    const ids = new Set(data.prompts.map((p) => p.id));
    return (
      ids.size === data.prompts.length &&
      new Set(data.combos.map((c) => c.id)).size === data.combos.length &&
      data.combos.every(
        (c) =>
          new Set(c.ids).size === c.ids.length &&
          c.ids.every((id) => ids.has(id)),
      )
    );
  }, "组合包含重复或不存在的提示词")
  .transform((data) => {
    // 老库可能已删除部分内置追问。显式空列表有效，不能因重启而重新添加默认项。
    const ids = new Set(data.prompts.map((p) => p.id));
    return {
      ...data,
      ...organize(data.prompts, data.organization),
      shortcutIds: [...new Set(data.shortcutIds)].filter((id) => ids.has(id)),
    };
  });
export type Library = z.infer<typeof librarySchema>;
export type Prompt = z.infer<typeof promptSchema>;
export type Combo = z.infer<typeof comboSchema>;

/** 两个保留字段由工作台和追问共用，补充需求始终选填。 */
export const linkKey = "禅道链接";
export const notesKey = "补充需求";
/** 任务链接为新模板使用的通用键。保留旧草稿的内部键，共用同一输入及去重规则。 */
export function hasTaskLink(body: string) {
  const paths = fileReferences(body);
  return Array.from(
    body.matchAll(/\{\{[ \t]*(?:任务链接|禅道链接)[ \t]*\??[ \t]*\}\}/g),
  ).some((m) => !paths.some((r) => r.start <= m.index && m.index < r.end));
}

/** 最终正文由模板生成过程直接标出来源，区间使用 UTF-16 半开索引。 */
export type PreviewSourceSegment = {
  start: number;
  end: number;
  kind: string;
  label: string;
  /** 只在实际写入的变量片段标记原键。字段覆盖、资料核实均按来源判断，不从标签或相同文字猜测。 */
  field?: string;
  /** 仅在内存中定位当前会话的工单说明。不根据标题、数字编号或相同路径推断来源。 */
  ticketLink?: string;
  promptId?: string;
  /** 无模板归属的独立来源。范围内的空行沿用本组底色，组间空行不指定此字段。 */
  standalone?: "tickets" | "input";
  /** 即使模板只有一个变量、或首段即为变量，也保留实际模板名称和顺序。 */
  section?: string;
  /** 去重后的模板顺序，0 为主提示词，正整数为附加片段。独立输入和组间分隔符缺省。 */
  promptIndex?: number;
  /** 仅供预览分段复制定位本模板首个未填项，不重新解析用户填入的花括号或其他模板。 */
  missingField?: string;
};
type PreviewChunk = Omit<PreviewSourceSegment, "start" | "end"> & {
  text: string;
};

/**
 * 将从聊天复制的独立 Markdown 链接还原为地址。仅清理明确的链接标记，
 * 对任务标题、非标准内网地址和路径保留原文；同一行只输出一次。
 * @param input 每行一项，允许空行或 CRLF。
 * @returns 去重并维持首次出现顺序的工单文本。
 */
export function normalizeLinks(input: string) {
  const lines = input.split(/\r?\n/).map((line) => {
    const text = line.trim();
    const markdown = text.match(/^\[[^\]]*\]\((https?:\/\/.+)\)\\?$/i);
    if (markdown) return markdown[1];
    return /^https?\\?:\/\//i.test(text)
      ? text.replace(/^([a-z]+)\\:/i, "$1:").replace(/\\$/, "")
      : text;
  });
  return [...new Set(lines.filter(Boolean))].join("\n");
}

/**
 * 识别禅道常见查询参数和路径。混合工单或非标准地址保持用户选择。
 * @param input 一批可包含 Markdown 的链接。
 * @returns 单一类型时返回对应流程，无法确定时不自动切换。
 */
export function issueType(input: string) {
  const kinds = normalizeLinks(input)
    .split("\n")
    .map((line) =>
      line
        .match(/(?:[?&](?:m=)?|\/)(bug|task)(?:id=|[&#/]|-view-|$)/i)?.[1]
        ?.toLowerCase(),
    );
  return kinds.every((k) => k === "bug")
    ? "Bug"
    : kinds.every((k) => k === "task")
      ? "需求"
      : undefined;
}

/** 生成错误须定位到修复入口。手填链接、提示词分组、待核实工单并不共用一个输入框。 */
export type PreviewIssue =
  | {
      target: "field";
      field: string;
      message: string;
      /** 主模板与手填链接类型不相容。工作台可调整模板，独立填写只能修正链接。 */
      templateConflict?: boolean;
    }
  | { target: "main"; group?: "task" | "bug"; message: string }
  | { target: "tickets"; message: string };

/**
 * 资料字段与复制共用的明确类型错误。只看白名单字段和已经核实的属性；
 * 普通说明、相对位置和未知属性不在此处阻断，未核实路径继续沿用复制前的风险确认。
 * @param name 模板变量的规范名称。
 * @param value 该变量实际填写的原文。
 * @param states 当前批次的本地路径属性，不存在时仅校验网址。
 * @returns 空串代表没有确定的类型错误。
 */
export function materialTypeError(
  name: string,
  value: string,
  states?: ReadonlyMap<string, FileState>,
) {
  if (!isMaterialField(name) || !value.trim()) return "";
  const kind = materialFieldKinds[name];
  const url = /^https?:/i.test(value.trim());
  const paths = states ? pathsIn(value) : [];
  if (
    kind === "file" &&
    (url || paths.some((path) => states?.get(path) === "folder"))
  )
    return "请选择文件";
  if (
    kind === "folder" &&
    (url ||
      paths.some((path) =>
        ["file", "locationOnly"].includes(states?.get(path) ?? ""),
      ))
  )
    return "请选择文件夹";
  if (url && !validUrl(value.trim())) return "请填写完整的 HTTP 或 HTTPS 网址";
  return "";
}

/** 在当前生成结果中核对实际写入的字段，不检查被取消的成员或在线目录的静态正文。 */
export function materialIssue(
  result: { text: string; segments: PreviewSourceSegment[] },
  states?: ReadonlyMap<string, FileState>,
): PreviewIssue | undefined {
  for (const { field, start, end } of result.segments) {
    if (!field || !isMaterialField(field)) continue;
    const error = materialTypeError(
      field,
      result.text.slice(start, end),
      states,
    );
    if (error)
      return { target: "field", field, message: field + " · " + error };
  }
}

/**
 * 解析选中的提示词。重复 ID 仅保留首次出现的位置，多个模板共享同名输入。
 * @param prompts 按组合顺序排列的提示词，允许为空。
 * @param values 当前草稿中的纯文本字段，空白视作未填写。
 * @param references 独立生成并已核实来源的工单标题、链接和逐项备注，缺省时使用手填链接。
 * @param referenceSegments references 正文范围的已知来源，不根据正文内容猜测来源。
 * @param linkedAtEnd 当前组合是否已有类型匹配的尾部工单，避免要求重复手填链接。
 * @returns 预览与剪贴板共用的正文、需显示的字段和缺失的必填项。
 */
export function compose(
  prompts: Prompt[],
  values: Record<string, string>,
  references?: string,
  referenceSegments?: PreviewSourceSegment[],
  linkedAtEnd = false,
) {
  const fields = new Set<string>();
  const mandatory = new Set<string>();
  const value = (name: string) =>
    Object.hasOwn(values, name) && values[name].trim()
      ? values[name]
      : name === linkKey &&
          Object.hasOwn(values, "任务链接") &&
          values["任务链接"].trim()
        ? values["任务链接"]
        : "";
  let usesNotes = false,
    noted = false,
    linked = false;
  const uniquePrompts = Array.from(
    new Map(prompts.map((p) => [p.id, p])).values(),
  );
  const noteLabel = "任务说明";
  const sections: PreviewChunk[][] = uniquePrompts.map((p, promptIndex) => {
    const paths = fileReferences(p.body);
    // 单行可选项缺省时连同标签和换行移除。模板静态文字与填写值分开累积，
    // 避免裁掉粘贴代码的首尾换行，或把工单标题、路径及输入中的花括号再次当作变量。
    const pattern =
      /^[ \t]*(?:[^{}\r\n：:]{1,28}[：:][ \t]*)?\{\{[ \t]*([^{}\r\n]+?)[ \t]*\}\}[ \t]*(?:\r?\n|$)|\{\{([^{}\r\n]+)\}\}/gm;
    const parts: PreviewChunk[] = [];
    let missingField: string | undefined;
    let cursor = 0,
      tail = "",
      omitted = false;
    // 新建时可先试填正文再命名，来源标签不显示悬空分隔符，也不为草稿生成持久名称。
    const title = promptIndex ? "附加片段 " + promptIndex : "主提示词";
    const section = p.name.trim() ? title + " · " + p.name : title;
    const staticChunk = (text: string): PreviewChunk => ({
      text,
      kind: promptIndex ? "extra" : "prompt",
      label: section,
      promptId: p.id,
    });
    for (const match of p.body.matchAll(pattern)) {
      const [raw, line, inline] = match;
      const start = raw.indexOf("{{");
      const end = raw.indexOf("}}", start) + 2;
      const at = match.index + start;
      if (paths.some((r) => r.start <= at && r.end > at)) continue;
      const key = (line ?? inline).trim();
      const variable = key.replace(/\?$/, "").trim();
      const name = variable === "任务链接" ? linkKey : variable;
      if (!name) continue;
      const optional =
        key.endsWith("?") ||
        name === notesKey ||
        (linkedAtEnd && name === linkKey);
      if (name === notesKey) usesNotes = true;
      else fields.add(name);
      if (!optional) mandatory.add(name);
      const input = value(name);
      if (!input && !optional) {
        missingField ??= name;
        continue;
      }
      tail += p.body.slice(cursor, match.index);
      cursor = match.index + raw.length;
      if (
        !input ||
        (name === notesKey && noted) ||
        (name === linkKey && linked)
      ) {
        omitted = true;
        continue;
      }
      let prefix = "";
      let templatePrefix = raw.slice(0, start);
      let fillChunks: PreviewChunk[] = [
        {
          text: input,
          kind: "variable",
          field: name,
          label: (isMaterialField(name) ? "参考资料 · " : "模板变量 · ") + name,
          promptId: p.id,
        },
      ];
      if (name === notesKey) {
        noted = true;
        // 工作台字段与生成正文共用一个标签，旧模板写入的行内标题也统一到此处。
        templatePrefix = "";
        prefix = noteLabel + "：\n";
        // 跨模板已有段落分隔。只补足本模板紧邻工单后的空行，保留用户已有的换行和缩进。
        const previous = parts.at(-1)?.kind;
        if (
          (previous === "ticket-link" || previous === "ticket-note") &&
          !tail.trim()
        ) {
          const breaks = tail.match(/\r?\n/g) ?? [];
          const newline =
            breaks[0] ?? (p.body.includes("\r\n") ? "\r\n" : "\n");
          if (breaks.length < 2)
            tail = newline.repeat(2 - breaks.length) + tail;
        }
        fillChunks = [
          {
            text: input,
            kind: "input",
            label: noteLabel,
            promptId: p.id,
          },
        ];
      }
      if (name === linkKey) {
        linked = true;
        const content = references ?? normalizeLinks(input);
        fillChunks =
          references !== undefined && referenceSegments?.length
            ? referenceSegments.map((segment) => ({
                text: references.slice(segment.start, segment.end),
                kind: segment.kind,
                label: segment.label,
                ticketLink: segment.ticketLink,
                promptId: p.id,
              }))
            : [
                {
                  text: content,
                  kind: "ticket-link",
                  label: "任务链接",
                  promptId: p.id,
                },
              ];
      }
      // 自动生成的说明前缀属于模板，输入区间只覆盖用户原文，方便选区复制和重复变量定位。
      parts.push(staticChunk(tail + templatePrefix + prefix), ...fillChunks);
      tail = raw.slice(end);
    }
    parts.push(staticChunk(tail + p.body.slice(cursor)));
    if (omitted) {
      parts[0].text = parts[0].text.replace(/^(?:\r?\n)+/, "");
      const last = parts.length - 1;
      parts[last].text = parts[last].text.replace(/(?:\r?\n)+$/, "");
    }
    // 变量、说明和工单仍属于写入它们的模板。展示层据此分组，不根据内容或来源种类猜测。
    return parts.map((part) => ({
      ...part,
      section,
      promptIndex,
      missingField,
    }));
  });
  const notes = value(notesKey);
  if (!noted && notes)
    sections.splice(1, 0, [
      {
        text: prompts.length ? noteLabel + "：\n" + notes : notes,
        kind: "input",
        standalone: "input",
        // 有模板时正文已有说明标题，避免再展示一遍。
        section: prompts.length ? undefined : noteLabel,
        label: noteLabel,
      },
    ]);
  const visibleSections = sections.filter((section) =>
    section
      .map((chunk) => chunk.text)
      .join("")
      .trim(),
  );
  let text = "";
  const segments: PreviewSourceSegment[] = [];
  const append = (chunk: PreviewChunk) => {
    const start = text.length;
    text += chunk.text;
    if (!chunk.text) return;
    const previous = segments.at(-1);
    if (
      chunk.kind !== "variable" &&
      previous?.end === start &&
      previous.kind === chunk.kind &&
      previous.label === chunk.label &&
      previous.promptId === chunk.promptId &&
      previous.standalone === chunk.standalone &&
      previous.section === chunk.section
    ) {
      previous.end = text.length;
    } else {
      segments.push({
        start,
        end: text.length,
        kind: chunk.kind,
        ...(chunk.field ? { field: chunk.field } : {}),
        ...(chunk.ticketLink ? { ticketLink: chunk.ticketLink } : {}),
        standalone: chunk.standalone,
        label: chunk.label,
        promptId: chunk.promptId,
        section: chunk.section,
        promptIndex: chunk.promptIndex,
        ...(chunk.missingField ? { missingField: chunk.missingField } : {}),
      });
    }
  };
  visibleSections.forEach((section, index) => {
    if (index) append({ text: "\n\n", kind: "separator", label: "" });
    section.forEach(append);
  });
  const required = [...mandatory];
  const links = fields.has(linkKey) ? normalizeLinks(value(linkKey)) : "";
  const kinds = links.split("\n").map(issueType);
  const errors: string[] = [];
  if (fields.has(linkKey) && !links && value(linkKey))
    errors.push("链接不能为空");
  if (links && links.split("\n").some((url) => !validUrl(url)))
    errors.push("任务链接请每行填写一个完整的 HTTP(S) 地址");
  const templateConflict =
    (kinds.includes("Bug") && prompts.some((p) => issueKind(p) === "task")) ||
    (kinds.includes("需求") && prompts.some((p) => issueKind(p) === "bug"));
  if (templateConflict)
    errors.push("链接类型与提示词冲突，请将任务和 Bug 分组");
  const issue: PreviewIssue | undefined = errors.length
    ? {
        target: "field",
        field: linkKey,
        message: errors[0],
        // 同时有格式错误时先允许在原处改写地址。模板冲突只接管格式正确的手动链接。
        ...(templateConflict && errors.length === 1
          ? { templateConflict: true }
          : {}),
      }
    : materialIssue({ text, segments });
  if (issue && !errors.length) errors.push(issue.message);
  const conflict =
    prompts.some((p) =>
      [
        "analysis",
        "bugAnalysis",
        "generalDoc",
        "diagnose",
        "docReview",
      ].includes(roleOf(p) ?? ""),
    ) &&
    prompts.some((p) =>
      [
        "develop",
        "general",
        "fix",
        "generalFix",
        "docDev",
        "quick",
        "review",
        "regression",
        "taskReview",
        "bugReview",
        "docCheck",
        "accept",
        "sample",
        "optimize",
        "style",
        "generalReview",
        "commit",
      ].includes(roleOf(p) ?? ""),
    );
  return {
    text,
    segments,
    fields: [...fields],
    usesNotes,
    required,
    missing: required.filter((name) => !value(name)),
    issue,
    errors,
    conflict,
  };
}

/**
 * 混用在线片段时，仅复核明确来自用户输入和本地正文的文件。先按生成区间切分再解析，
 * 防止远端前后缀拼接出新的本机路径。手改预览丢失区间后，调用方不再从成文反推来源。
 * @param result 当前生成器输出，正文和 UTF-16 区间必须出自同一次生成。
 * @param local 本地库的 ID 索引，不含临时目录快照。
 * @returns 按首次出现去重的路径，供复制前一次批量核实。未知来源、工单标题、工单链接和在线静态文字均跳过。
 */
export function localReferencePaths(
  result: Pick<ReturnType<typeof compose>, "text" | "segments">,
  local: ReadonlyMap<string, Prompt>,
) {
  const paths = new Set<string>();
  for (const segment of result.segments) {
    const p = segment.promptId ? local.get(segment.promptId) : undefined;
    if (
      segment.kind !== "input" &&
      segment.kind !== "ticket-note" &&
      segment.kind !== "variable" &&
      !(
        (segment.kind === "prompt" || segment.kind === "extra") &&
        p &&
        !p.online &&
        !p.passive
      )
    )
      continue;
    for (const path of pathsIn(result.text.slice(segment.start, segment.end)))
      paths.add(path);
  }
  return [...paths];
}

/** 输入区仅接收不含登录信息的绝对地址，端口与子目录交给 URL 标准解析。 */
export function validUrl(text: string) {
  try {
    const url = new URL(text);
    return (
      /^https?:\/\/\S+$/i.test(text) &&
      !!url.hostname &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** 已知专用模板用于阻止跨类型误填，自定义模板由用户指定适用场景。 */
export function issueKind(p: Prompt) {
  if (
    ["develop", "sample", "review", "taskReview", "analysis"].includes(
      roleOf(p) ?? "",
    )
  )
    return "task";
  if (
    ["fix", "regression", "bugReview", "bugAnalysis"].includes(roleOf(p) ?? "")
  )
    return "bug";
}

/**
 * 快捷追问仅引用提示词，不复制正文，也不改变收藏或组合顺序。
 * @param ids 当前快捷追问的有序 ID。
 * @param id 已保存或随本次快照新增的提示词 ID。
 * @param pinned 是否在侧栏显示。
 * @returns 保留已有位置的新列表，首次加入放在末尾。
 */
export function setShortcut(ids: string[], id: string, pinned: boolean) {
  return pinned
    ? [...new Set([...ids, id])]
    : ids.filter((item) => item !== id);
}

/** 组合追加只依提示词 ID 去重，保留已有顺序，并按来源组合的排列追加新片段。 */
export function appendPromptIds(current: string[], incoming: string[]) {
  const present = new Set(current);
  return [
    ...current,
    ...incoming.filter((id) => !present.has(id) && present.add(id)),
  ];
}

/**
 * 新列表的顺序优先。旧列表里暂时消失的项按原相邻关系留在下一个仍存在的 ID 前面。
 * 没有后邻时紧随最后的前邻，连删到空再恢复时仍能从短期位置记录辨认先后。
 */
function withMissingIds(current: string[], previous?: string[]) {
  if (!previous?.length) return current;
  const live = new Set(current);
  const groups = new Map<string, string[]>();
  let gap: string[] = [];
  let last: string | undefined;
  for (const id of previous) {
    if (!live.has(id)) gap.push(id);
    else {
      if (gap.length) groups.set(id, gap);
      gap = [];
      last = id;
    }
  }
  if (!last) return [...gap, ...current];
  return current.flatMap((id) => [
    ...(groups.get(id) ?? []),
    id,
    ...(id === last ? gap : []),
  ]);
}

/**
 * 为连续删除保留临时的相邻顺序，不存正文，也不跨过当前撤销窗口、重置或恢复。
 * @param data 本次删除前已提交的库。
 * @param previous 仍能撤销的最近一次删除所见的顺序，可为空。
 * @returns 只含 ID 的相对顺序，不能据此复原任何其他已删除的条目。
 */
export function removalOrder(
  data: Library,
  previous?: RemovalOrder,
): RemovalOrder {
  return {
    combos: withMissingIds(
      data.combos.map((c) => c.id),
      previous?.combos,
    ),
    prompts: withMissingIds(
      data.prompts.map((p) => p.id),
      previous?.prompts,
    ),
    shortcuts: withMissingIds(data.shortcutIds, previous?.shortcuts),
  };
}
type RemovalOrder = {
  combos: string[];
  prompts: string[];
  shortcuts: string[];
};

/** 只计算当前要插入的一项，其余缺口由各自尚未过期的撤销动作负责。 */
function restoreIndex(ids: string[], order: string[], id: string) {
  const visible = new Set(ids);
  const neighbors = order.filter((key) => key === id || visible.has(key));
  return withMissingIds(ids, neighbors).indexOf(id);
}

/**
 * 恢复误删提示词时只合并该提示词及其直接引用，不回滚之后保存的其他数据。
 * @param current 目标库的最新已保存快照。
 * @param before 本次删除前的原始引用。
 * @param id 待恢复的提示词 ID，已存在或缺失原件时拒绝覆盖。
 * @param order 可选的连续删除相对顺序。
 * @returns 校验后的新快照；实际保存仍需使用当前版本号。
 */
export function restoreRemovedPrompt(
  current: Library,
  before: Library,
  id: string,
  order = removalOrder(before),
): Library {
  if (current.prompts.some((p) => p.id === id))
    throw Error("提示词已存在，无法安全撤销");
  const original = before.prompts.find((p) => p.id === id);
  if (!original) throw Error("找不到待恢复的提示词");
  const prompts = [...current.prompts];
  prompts.splice(
    restoreIndex(
      prompts.map((p) => p.id),
      order.prompts,
      id,
    ),
    0,
    original,
  );
  const combos = [...current.combos];
  for (const old of before.combos.filter((c) => c.ids.includes(id))) {
    const found = combos.findIndex((c) => c.id === old.id);
    // 只撤回本次删除造成的变化，后来改名、重排、删除或成员变化都具有更高优先级。
    const expected = old.ids.filter((key) => key !== id);
    if (found < 0) {
      if (!expected.length)
        combos.splice(
          restoreIndex(
            combos.map((c) => c.id),
            order.combos,
            old.id,
          ),
          0,
          old,
        );
    } else if (
      JSON.stringify(combos[found]) ===
      JSON.stringify({ ...old, ids: expected })
    ) {
      const ids = [...combos[found].ids];
      ids.splice(Math.min(old.ids.indexOf(id), ids.length), 0, id);
      combos[found] = { ...combos[found], ids };
    }
  }
  // 只恢复因删除主模板而被清空的映射。若用户另行修改了该规则或对应组合，不恢复自动套用。
  const restored = new Set(
    before.combos
      .filter(
        (c) =>
          c.ids[0] === id &&
          combos.some(
            (n) => n.id === c.id && JSON.stringify(n) === JSON.stringify(c),
          ),
      )
      .map((c) => c.id),
  );
  const prior = priorRules(current, before);
  const rules = current.integration.rules.map((rule) => {
    const old = prior.get(rule);
    if (!old) return rule;
    const expected = {
      ...old,
      task: restored.has(old.task) ? "" : old.task,
      bug: restored.has(old.bug) ? "" : old.bug,
    };
    return JSON.stringify(rule) === JSON.stringify(expected) ? old : rule;
  });
  const shortcutIndex = before.shortcutIds.indexOf(id);
  const shortcutIds = [...current.shortcutIds];
  if (shortcutIndex >= 0 && !shortcutIds.includes(id))
    shortcutIds.splice(restoreIndex(shortcutIds, order.shortcuts, id), 0, id);
  const previous = before.previousPrompts.filter(
    (entry) => entry.prompt.id === id,
  );
  return librarySchema.parse({
    ...current,
    prompts,
    combos,
    shortcutIds,
    organization: {
      ...current.organization,
      stages: current.organization.stages.map((s) => {
        const old = before.organization.stages.find((row) => row.id === s.id);
        // 原本已归档的阶段仍可恢复；删除之后才解除、改绑或归档的阶段不替用户做决定。
        return !s.promptId &&
          old?.promptId === id &&
          JSON.stringify(s) === JSON.stringify({ ...old, promptId: null })
          ? { ...s, promptId: id }
          : s;
      }),
    },
    integration: { ...current.integration, rules },
    previousPrompts: [
      ...current.previousPrompts.filter((entry) => entry.prompt.id !== id),
      ...previous,
    ],
  });
}

/**
 * 删除组合后撤销仅恢复该组合和仍为空缺的默认映射。
 * @param current 最新保存的库。组合 ID 冲突或原成员不存在时不写入。
 * @param before 本次删除前的组合和映射。
 * @param id 显式删除的组合 ID。
 * @param order 可选的连续删除相对顺序。
 * @returns 待写入的完整合法快照，不会恢复其他删除或覆盖后来的排序。
 */
export function restoreRemovedCombo(
  current: Library,
  before: Library,
  id: string,
  order = removalOrder(before),
): Library {
  if (current.combos.some((c) => c.id === id))
    throw Error("组合已存在，无法安全撤销");
  const combo = before.combos.find((c) => c.id === id);
  if (!combo) throw Error("找不到待恢复的组合");
  const combos = [...current.combos];
  combos.splice(
    restoreIndex(
      combos.map((c) => c.id),
      order.combos,
      id,
    ),
    0,
    combo,
  );
  const prior = priorRules(current, before);
  const rules = current.integration.rules.map((rule) => {
    const old = prior.get(rule);
    if (!old) return rule;
    return {
      ...rule,
      task: !rule.task && old.task === id ? id : rule.task,
      bug: !rule.bug && old.bug === id ? id : rule.bug,
    };
  });
  return librarySchema.parse({
    ...current,
    combos,
    integration: { ...current.integration, rules },
  });
}

/**
 * 项目规则没有独立 ID。旧库可能有同名同条件的重复项，不能把最后一项套给整组。
 * 单一匹配按原有业务键恢复；重名只在数量及每项非映射字段均与删除前一致时按组内原序恢复。
 * 关联无法辨认时保留当前配置，不凭名称猜测默认组合。
 */
function priorRules(current: Library, before: Library) {
  type Rule = Library["integration"]["rules"][number];
  const group = (data: Library) => {
    const result = new Map<string, Rule[]>();
    for (const rule of data.integration.rules) {
      const key = JSON.stringify([rule.name, rule.match, rule.exact]);
      const rows = result.get(key) ?? [];
      rows.push(rule);
      result.set(key, rows);
    }
    return result;
  };
  const original = group(before);
  const matches = new Map<Rule, Rule>();
  for (const [key, rows] of group(current)) {
    const old = original.get(key);
    if (!old || old.length !== rows.length) continue;
    if (
      rows.length > 1 &&
      rows.some(
        (row, index) =>
          JSON.stringify(row) !==
          JSON.stringify({ ...old[index], task: row.task, bug: row.bug }),
      )
    )
      continue;
    rows.forEach((row, i) => matches.set(row, old[i]));
  }
  return matches;
}

/**
 * 组合被删除或编辑为另一类型时，在同一快照内取消失效的默认组合。
 * 仅检查本次实际改变的组合，未涉及的规则和用户启停偏好保持原样。
 * @param data 变更前的库，提示词删除时传入删除后的提示词列表。
 * @param combos 新的完整组合列表，仍引用库中的提示词。
 * @returns 组合与映射同步更新后的快照，无映射变化时沿用原设置引用。
 */
export function withCombos(data: Library, combos: Combo[]): Library {
  const lookup = new Map(combos.map((c) => [c.id, c]));
  const changed = new Set(
    data.combos.filter((c) => c !== lookup.get(c.id)).map((c) => c.id),
  );
  const types = new Map(data.prompts.map((p) => [p.id, issueKind(p)]));
  const rules = data.integration.rules.map((rule) => {
    const clean = (kind: "task" | "bug") => {
      const id = rule[kind];
      if (!id || !changed.has(id)) return id;
      const combo = lookup.get(id);
      // 删除组首后不让原附加约束成为项目默认入口；主动编辑组合仍沿用类型校验。
      const primary = data.combos.find((c) => c.id === id)?.ids[0];
      return combo &&
        (!primary || types.has(primary)) &&
        combo.ids.every((i) => !types.get(i) || types.get(i) === kind)
        ? id
        : "";
    };
    const task = clean("task"),
      bug = clean("bug");
    return task === rule.task && bug === rule.bug
      ? rule
      : { ...rule, task, bug };
  });
  const integration = rules.some((r, i) => r !== data.integration.rules[i])
    ? { ...data.integration, rules }
    : data.integration;
  return { ...data, combos, integration };
}

/** 删除模板时为每个受影响的保存点保留独立快照。独立 ID 避免同名种子恢复后替换旧正文。 */
export function snapshotDraft<
  T extends {
    ids: string[];
    snapshots?: Prompt[];
    batch?: WorkspaceDraft["batch"];
  },
>(draft: T, prompt: Prompt, snapshot: Prompt): T {
  const affected = [...draft.ids, ...(draft.batch?.secondary ?? [])].includes(
    prompt.id,
  );
  if (!affected) return draft;
  const remap = (key: string) => (key === prompt.id ? snapshot.id : key);
  return {
    ...draft,
    ids: draft.ids.map(remap),
    snapshots: [
      ...(draft.snapshots ?? []).filter((p) => p.id !== prompt.id),
      snapshot,
    ],
    ...(draft.batch
      ? {
          batch: {
            ...draft.batch,
            secondary: draft.batch.secondary.map(remap),
          },
        }
      : {}),
  };
}

/**
 * 删除提示词及关联引用，剩余片段仍按原顺序使用。空组合会同时移除。
 * @param data 已校验的当前库。
 * @param id 待删除的唯一标识。
 * @param snapshot 可选的工作台临时副本，保存点与当前窗口共用相同 ID。
 * @returns 保存前的新快照，保留历史原文。
 */
export function removePrompt(
  data: Library,
  id: string,
  snapshot?: Prompt,
): Library {
  const p = data.prompts.find((item) => item.id === id);
  if (!p) return data;
  const copy = snapshot ?? {
    ...p,
    id: "temp-" + crypto.randomUUID(),
    role: roleOf(p),
  };
  const combos = data.combos
    .map((c) =>
      c.ids.includes(id) ? { ...c, ids: c.ids.filter((i) => i !== id) } : c,
    )
    .filter((c) => c.ids.length);
  return withCombos(
    {
      ...data,
      organization: {
        ...data.organization,
        stages: data.organization.stages.map((s) =>
          s.promptId === id ? { ...s, promptId: null } : s,
        ),
      },
      savedWorkspace:
        data.savedWorkspace && snapshotDraft(data.savedWorkspace, p, copy),
      workspaceDrafts: data.workspaceDrafts.map((d) =>
        snapshotDraft(d, p, copy),
      ),
      history: data.history.map((h) =>
        h.draft && h.draft.ids.includes(id)
          ? { ...h, draft: snapshotDraft(h.draft, p, copy) }
          : h,
      ),
      previousPrompts: data.previousPrompts,
      shortcutIds: setShortcut(data.shortcutIds, id, false),
      prompts: data.prompts.filter((p) => p.id !== id),
    },
    combos,
  );
}

// 正文可很长且可被多套组合引用。弱引用跟随库快照回收，正文变化时即使复用对象也会重建。
const foldedBodies = new WeakMap<Prompt, { body: string; lower: string }>();
/** 返回本地模板正文的大小写无关检索文本，不写入磁盘或收集搜索词。 */
export function searchBody(p: Prompt) {
  const found = foldedBodies.get(p);
  if (found?.body === p.body) return found.lower;
  const lower = p.body.toLowerCase();
  foldedBodies.set(p, { body: p.body, lower });
  return lower;
}

/**
 * 标题、分类和正文均可搜索，多关键词采用交集匹配。
 * @param p 提示词原文。
 * @param query 用户输入的关键词，空白显示全部。
 * @returns 是否包含所有关键词，不区分英文大小写。
 */
export function matches(p: Prompt, query: string) {
  if (!query.trim()) return true;
  const content = [p.name, p.category].join(" ").toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => content.includes(word) || searchBody(p).includes(word));
}

/** 只对库和常用组合分区。组内保留快照的人工顺序，不改动组合、追问内部的 ID 顺序。 */
export function starredFirst<T extends { star?: boolean }>(items: T[]) {
  return items.filter((i) => i.star).concat(items.filter((i) => !i.star));
}

/**
 * 筛选时只交换可见同组项的位置，隐藏项保持原位。跨组、失效 ID 和未移动都不写库。
 * @param items 完整的有序库列表。
 * @param visible 可见条目的 ID，按展示顺序传入。
 * @param from 拖动的条目。
 * @param to 同组放置目标。
 * @returns 排序后的新数组，无法移动时返回原引用。
 */
export function reorderGroup<T extends { id: string; star?: boolean }>(
  items: T[],
  visible: string[],
  from: string,
  to: string,
) {
  const source = items.find((i) => i.id === from);
  if (!source || from === to) return items;
  const shown = new Set(visible);
  const group = items.filter(
    (i) => shown.has(i.id) && !!i.star === !!source.star,
  );
  const start = group.indexOf(source),
    end = group.findIndex((i) => i.id === to);
  if (start < 0 || end < 0) return items;
  group.splice(start, 1);
  group.splice(end, 0, source);
  let index = 0;
  return items.map((i) =>
    shown.has(i.id) && !!i.star === !!source.star ? group[index++] : i,
  );
}

/**
 * 同名模板和组合允许存在。仅建议名称，不改变用户已编辑的名称或原有引用。
 * @param name 被复制对象的完整名称。
 * @param items 对应库中同类对象，提示词与组合各自查重。
 * @returns 按存储校验的 UTF-16 长度预留副本后缀，避免截断代理对。
 */
export function copyName(name: string, items: readonly Pick<Prompt, "name">[]) {
  const used = new Set(items.map((item) => item.name));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "（副本）" : "（副本 " + n + "）";
    const stem = name
      .trim()
      .slice(0, 80 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    if (!used.has(stem + suffix)) return stem + suffix;
  }
}
