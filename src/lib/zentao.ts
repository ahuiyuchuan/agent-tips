/**
 * 禅道仅提供结构化引用。合并时按部署路径、类型和编号判重，不将标题或备注送回模板解析器。
 * @author ahui
 */
import {
  compose,
  issueType,
  issueKind,
  linkKey,
  normalizeLinks,
  validUrl,
  notesKey,
  type PreviewSourceSegment,
  type Library,
  type Prompt,
} from "./prompts";
export type Kind = "task" | "bug";
export type Rule = Library["integration"]["rules"][number];
export interface Issue {
  id: number;
  title: string;
  link: string;
  status: string;
  priority: string;
  project: string;
  product: string;
  execution: string;
  deadline: string;
}
export interface Ticket extends Issue {
  kind: Kind;
  note?: string;
  warning?: string;
}
export interface Page {
  tasks: Issue[];
  bugs: Issue[];
  task_total: number;
  bug_total: number;
}
export interface Results extends Page {
  page: number;
  time: number;
}
export interface Batch {
  items: Ticket[];
  secondary: string[];
  /** 仅作为工作台附加引用的工单，不触发禅道模板或替换现有输入。 */
  references?: Ticket[];
  /** 同时存在模板和尾部引用时，Git 收尾暂时隐藏尾部，避免重启已关闭的模板。 */
  referencesPaused?: boolean;
}
export const kinds: Kind[] = ["task", "bug"];
export const names = { task: "任务", bug: "Bug" };

/** 仅用于展示和筛选，中文名称取自禅道开源版 18.12 的 task、bug 语言包，绝不据此增删待办。 */
const statuses: Record<Kind, Record<string, string>> = {
  task: {
    wait: "未开始",
    doing: "进行中",
    done: "已完成",
    pause: "已暂停",
    cancel: "已取消",
    closed: "已关闭",
  },
  bug: { active: "激活", resolved: "已解决", closed: "已关闭" },
};
/** 已由服务器本地化的状态、定制状态和未来版本的新枚举均保留原始文字。 */
export function statusLabel({ kind, status }: Pick<Ticket, "kind" | "status">) {
  return Object.hasOwn(statuses[kind], status)
    ? statuses[kind][status]
    : status;
}

/** 增量加载时，数量变化或跨页重叠均要求重刷，防止错误宣称数据完整。 */
export function combinePage(
  old: Results | undefined,
  next: Page,
  page: number,
): Results {
  const result = { ...next, page, time: Date.now() };
  if (!old || page === 1) return result;
  if (
    old.page + 1 !== page ||
    old.task_total !== next.task_total ||
    old.bug_total !== next.bug_total
  )
    throw "待办数量变化，请刷新后继续";
  result.time = old.time;
  for (const key of ["tasks", "bugs"] as const) {
    const all = old[key].concat(next[key]);
    if (new Set(all.map((i) => i.link)).size !== all.length)
      throw "分页数据重叠，请刷新后继续";
    result[key] = all;
  }
  return result;
}

/** 区分未加载、已移出列表、字段变化三种情况。保留用户备注，变化需主动认可。 */
export function reconcile(items: Ticket[], data: Results) {
  const index = new Map([...data.tasks, ...data.bugs].map((i) => [i.link, i]));
  return items.map((t) => {
    const fresh = index.get(t.link);
    const complete =
      t.kind === "task"
        ? data.tasks.length === data.task_total
        : data.bugs.length === data.bug_total;
    if (!fresh)
      return {
        ...t,
        warning: complete
          ? "已移出待办或失去权限，请移除"
          : "尚未核实，请继续加载",
      };
    const changed = Object.keys(fresh).some(
      (k) => fresh[k as keyof Issue] !== t[k as keyof Issue],
    );
    return {
      ...t,
      ...fresh,
      warning:
        changed || t.warning?.startsWith("信息变化")
          ? "信息变化，请确认"
          : undefined,
    };
  });
}

/** 明确映射优先于关键词。跨项目、未命中与多义结果都不能自动选择专属组合。 */
export function recommend(items: Ticket[], rules: Rule[]) {
  const matches = items.map((t) => {
    const scope = [t.project, t.product, t.execution].filter(Boolean);
    const active = rules.filter((r) => r.enabled && r.match.trim());
    const exact = active.filter(
      (r) => r.exact && scope.includes(r.match.trim()),
    );
    return exact.length
      ? exact
      : active.filter(
          (r) =>
            !r.exact &&
            [...scope, t.title].some((v) =>
              v.toLowerCase().includes(r.match.trim().toLowerCase()),
            ),
        );
  });
  const choices = [...new Set(matches.flat())];
  const cross =
    new Set(
      items.map((t) => t.project || t.product || t.execution).filter(Boolean),
    ).size > 1;
  const unmatched = matches.some((m) => !m.length);
  return {
    cross,
    choices,
    unmatched,
    rule: !cross && !unmatched && choices.length === 1 ? choices[0] : undefined,
  };
}

/** 同一站点的查询式详情与 PATH_INFO 地址可指向同一张工单。未知格式保留原始 URL。 */
export function identity(link: string) {
  try {
    const u = new URL(link);
    const path = u.pathname.match(/^(.*)\/(task|bug)-view-(\d+)(?:\.html)?$/i);
    if (path)
      return u.origin + path[1] + "/" + path[2].toLowerCase() + "/" + path[3];
    for (const kind of kinds) {
      const id = u.searchParams.get(kind + "ID");
      if (
        (u.searchParams.has("m") && u.searchParams.get("m") !== kind) ||
        (u.searchParams.has("f") && u.searchParams.get("f") !== "view")
      )
        continue;
      if (id && /^\d+$/.test(id))
        return (
          u.origin +
          u.pathname.replace(/\/(?:index\.php)?$/, "") +
          "/" +
          kind +
          "/" +
          id
        );
    }
  } catch {
    /* 无效手工输入由工作台统一定位。 */
  }
  return link;
}

/** 向现有草稿追加同一工单时更新备注而不创造第二个引用。 */
export function mergeTickets(current: Ticket[], added: Ticket[]) {
  return [
    ...new Map(
      [...current, ...added].map((t) => [identity(t.link), t]),
    ).values(),
  ];
}

/**
 * 先分类型再复用普通 compose。混合预览只输出一次共享约束与说明，分组预览可独立复制。
 * @param prompts 主组合（混合批次为任务组）。
 * @param values 未改写的用户输入。
 * @param batch 已确认的选择快照。
 * @param library 当前可用模板。
 * @param mode 统一或分组复制视图。
 */
export function renderBatch(
  prompts: Prompt[],
  values: Record<string, string>,
  batch: Batch,
  library: Prompt[],
  mode: Kind | "all",
) {
  const mixed = new Set(batch.items.map((t) => t.kind)).size > 1;
  const secondary = batch.secondary.flatMap((id) =>
    library.filter((p) => p.id === id),
  );
  const manual = normalizeLinks(values[linkKey] ?? "")
    .split("\n")
    .filter(Boolean);
  const seen = new Set<string>();
  const outputs: (ReturnType<typeof compose> & { kind: Kind })[] = [];
  for (const kind of kinds) {
    const items = batch.items.filter((t) => t.kind === kind);
    if (!items.length || (mode !== "all" && mode !== kind)) continue;
    const group = mixed && kind === "bug" ? secondary : prompts;
    const usable = group.filter((p) => !seen.has(p.id));
    usable.forEach((p) => seen.add(p.id));
    const links = new Set(items.map((t) => identity(t.link)));
    const extra = manual.filter((url) => {
      if (mixed && issueType(url) !== (kind === "task" ? "需求" : "Bug"))
        return false;
      const key = identity(url);
      if (links.has(key)) return false;
      links.add(key);
      return true;
    });
    const { text: references, segments: referenceSegments } = formatTickets(
      items,
      extra,
    );
    const input = {
      ...values,
      [linkKey]: [...items.map((t) => t.link), ...extra].join("\n"),
      [notesKey]: outputs.length ? "" : (values[notesKey] ?? ""),
    };
    const result = compose(usable, input, references, referenceSegments);
    if (
      extra.some(
        (link) => issueType(link) === (kind === "task" ? "Bug" : "需求"),
      )
    )
      result.errors.push("手动链接与所选工单类型冲突");
    if (
      !result.fields.includes(linkKey) &&
      extra.some((link) => !validUrl(link))
    )
      result.errors.push("手动追加链接请每行填写一个完整的 HTTP(S) 地址");
    if (!result.fields.includes(linkKey)) {
      const section = "禅道" + names[kind] + "：\n";
      const separator = result.text ? "\n\n" : "";
      const base = result.text.length + separator.length + section.length;
      result.text = result.text + separator + section + references;
      // 分隔空行留在块外，正文已有的分组标题与全部工单共用同一底色。
      if (separator)
        result.segments.push({
          start: base - section.length - separator.length,
          end: base - section.length,
          kind: "separator",
          label: "",
        });
      result.segments.push({
        standalone: "tickets",
        start: base - section.length,
        end: base,
        kind: "ticket-heading",
        label: "禅道" + names[kind],
      });
      result.segments.push(
        ...referenceSegments.map((segment) => ({
          ...segment,
          start: base + segment.start,
          end: base + segment.end,
        })),
      );
    }
    if (
      !group.length ||
      group.some((p) => issueKind(p) && issueKind(p) !== kind)
    )
      result.errors.push("请为" + names[kind] + "选择适用模板");
    if (mixed && manual.some((url) => !issueType(url)))
      result.errors.push("无法区分手动链接类型，请在说明中添加");
    if (items.some((t) => t.warning))
      result.errors.push("请先在我的禅道核实已选记录");
    outputs.push({ ...result, kind });
  }
  const union = (key: "fields" | "required" | "missing" | "errors") => [
    ...new Set(outputs.flatMap((o) => o[key])),
  ];
  let text = "";
  const segments: PreviewSourceSegment[] = [];
  outputs.forEach((output, index) => {
    if (index) {
      segments.push({
        start: text.length,
        end: text.length + 2,
        kind: "separator",
        label: "",
      });
      text += "\n\n";
    }
    if (mixed) {
      const kind = output.kind;
      const heading = "【禅道" + names[kind] + "】\n";
      const start = text.length;
      text += heading;
      segments.push({
        start,
        end: text.length,
        kind: "ticket-heading",
        label: "禅道" + names[kind] + "分组",
      });
    }
    const offset = text.length;
    text += output.text;
    segments.push(
      ...output.segments.map((segment) => ({
        ...segment,
        start: offset + segment.start,
        end: offset + segment.end,
      })),
    );
  });
  return {
    text,
    segments,
    fields: [...new Set([linkKey, ...union("fields")])],
    usesNotes: outputs.some((o) => o.usesNotes),
    // 有效工单已经为模板提供链接。手动栏只用于追加，移除关联后普通 compose 会重新判定。
    required: union("required").filter((key) => key !== linkKey),
    missing: union("missing"),
    errors: union("errors"),
    conflict: outputs.some((o) => o.conflict),
  };
}

/** 同一份工单在模板、普通预览与临时编辑中共用编号、分隔符和 UTF-16 来源范围。 */
function formatTickets(
  items: Ticket[],
  extra: string[] = [],
  section?: string,
) {
  let text = "";
  const segments: PreviewSourceSegment[] = [];
  const append = (part: string, kind: string, label: string) => {
    const start = text.length;
    text += part;
    // 插入模板变量时 compose 只取来源种类和标签，归属改由模板决定，避免嵌套底色。
    segments.push({
      start,
      end: text.length,
      kind,
      label,
      standalone: "tickets",
      section,
    });
  };
  items.forEach((ticket, index) => {
    if (index) append("\n\n", "separator", "");
    const label = names[ticket.kind] + " #" + ticket.id;
    append(
      index + 1 + ". 【#" + ticket.id + "】" + ticket.title + "\n",
      "ticket-title",
      label + " 标题",
    );
    append(ticket.link, "ticket-link", label + " 链接");
    if (ticket.note?.trim())
      append("\n单项说明：" + ticket.note, "ticket-note", label + " 单项说明");
  });
  for (const link of extra) {
    append("\n\n", "separator", "");
    append(link, "ticket-link", "手动追加工单链接");
  }
  return { text, segments };
}

/**
 * 仅关联不解析工单文本，也不改变现有正文的任何字符。独立保留尾部起点，避免手改时重复追加。
 * @param text 当前生成或手动编辑的正文，允许为空。
 * @param segments 正文来源，手改后为空。
 * @param items 当前可见的附加工单，按用户排序。
 * @returns 可整段复制的文本、完整来源区间和只读尾部。
 */
export function appendTicketReferences(
  text: string,
  segments: PreviewSourceSegment[],
  items: Ticket[],
) {
  const tail = formatTickets(items, [], "关联工单 · " + items.length);
  const separator = text && items.length ? "\n\n" : "";
  const offset = text.length + separator.length;
  return {
    text: text + separator + tail.text,
    segments: [
      ...segments,
      ...tail.segments.map((s) => ({
        ...s,
        start: offset + s.start,
        end: offset + s.end,
      })),
    ],
    // 临时编辑区单独展示只读尾部，沿用从零开始的区间，无需反推正文偏移。
    tail,
  };
}

/**
 * 全量重新导入采用面板的新顺序，部分追加保留已有位置。空备注不擦除已写说明，有差异时交由上层明确确认。
 * @param current 已关联的任务快照。
 * @param incoming 要追加的同一会话下的工单快照。
 * @param preserveOrder 仅追加引用时保留已有位置，重复点选不重排。
 * @returns 去重结果和发生说明冲突的编号，原始数组不变。
 */
export function appendTickets(
  current: Ticket[],
  incoming: Ticket[],
  preserveOrder = false,
) {
  const byKey = new Map(current.map((t) => [identity(t.link), t]));
  const conflicts: string[] = [];
  for (const item of incoming) {
    const key = identity(item.link),
      old = byKey.get(key);
    if (old?.note?.trim() && item.note?.trim() && old.note !== item.note)
      conflicts.push(names[item.kind] + " #" + item.id);
    byKey.set(key, {
      ...item,
      note: item.note?.trim() ? item.note : old?.note,
    });
  }
  const order = [...new Set(incoming.map((t) => identity(t.link)))];
  const items =
    !preserveOrder && order.length === byKey.size
      ? order.map((key) => byKey.get(key)!)
      : [...byKey.values()];
  return { items, conflicts };
}

/** 粘贴地址只与当前会话已加载的详情地址匹配。未匹配的文本始终保留在手填区域。 */
export function matchManual(
  input: string,
  list: Results | undefined,
  attached: Ticket[],
) {
  if (!list || !input.trim()) return [];
  const existing = new Set(attached.map((t) => identity(t.link)));
  const lookup = new Map(
    kinds.flatMap((kind) =>
      (kind === "task" ? list.tasks : list.bugs).map(
        (t) => [identity(t.link), { ...t, kind }] as const,
      ),
    ),
  );
  const found: Ticket[] = [];
  for (const link of normalizeLinks(input).split("\n")) {
    if (!validUrl(link)) continue;
    const key = identity(link),
      t = lookup.get(key);
    if (t && !existing.has(key)) {
      found.push(t);
      existing.add(key);
    }
  }
  return found;
}
