/**
 * 在线内容有三种身份：来源内稳定 ID、工作台临时 ID、用户保存的本地 ID。
 * 比较时只使用可编辑字段，不比较收藏、排序或使用次数。所有保存均由 App 的 revision 条件写入完成。
 * @author ahui
 */
import { importPlan, type Decision } from "../importPlan";
import { sourceOf, type Share } from "../packages";
import { roleOf } from "../workflow";
import {
  withCombos,
  issueKind,
  appendPromptIds,
  type Library,
  type Prompt,
  type Combo,
  type OnlineLink,
} from "../prompts";
import type {
  Catalog,
  OnlinePrompt,
  OnlineItem,
  OnlineStatus,
} from "./catalog";

// 复用分享模块的不透明指纹，只作变化提示，不用于授权、身份认证或决定是否覆盖。
const fingerprint = (value: unknown) => sourceOf({ id: JSON.stringify(value) });
const definition = (p: Prompt | OnlinePrompt) =>
  fingerprint([
    p.name,
    p.category,
    // 本地快照使用 constraint，在线目录使用 dependencyOnly。两者表示同一
    // 依赖型提示词语义，必须统一参与指纹，否则同内容组合会被误报为同名冲突。
    !!("constraint" in p
      ? p.constraint
      : "dependencyOnly" in p && p.dependencyOnly),
    p.body,
    roleOf(p),
  ]);
const identity = (link: OnlineLink) => JSON.stringify([link.origin, link.id]);
const same = (a: Prompt, b: Prompt) =>
  a.body === b.body &&
  a.category === b.category &&
  a.constraint === b.constraint &&
  roleOf(a) === roleOf(b);

/**
 * @param p 来自已校验目录的单条内容。
 * @param origin 当前来源的本机标识，同一来源内的更新才允许比较。
 * @returns 保留正文和版本的工作台快照，使用独立临时 ID，避免与本地记录混淆。
 */
export function snapshot(p: OnlinePrompt, origin: string): Prompt {
  const base = definition(p);
  return {
    id: "temp-" + crypto.randomUUID(),
    name: p.name,
    category: p.category,
    constraint: !!p.dependencyOnly,
    body: p.body,
    role: p.role,
    star: false,
    passive: true,
    online: { id: p.id, origin, version: p.version, base, upstream: base },
  };
}

/**
 * @param data 本地库快照。
 * @param origin 当前来源的本机标识，切换来源后重建索引。
 * @param catalog 已通过格式、变量和依赖校验的目录。
 * @returns 索引和三方比较结果。不同来源不会互相认领同一 UUID。
 */
export function compareLibrary(
  data: Library,
  origin: string,
  catalog?: Catalog,
) {
  const localById = new Map(data.prompts.map((p) => [p.id, p]));
  const onlineById = new Map(catalog?.prompts.map((p) => [p.id, p]));
  function lookup<T extends Prompt | Combo>(items: T[]) {
    const linked = new Map<string, T>(),
      names = new Map<string, T>();
    for (const p of items) {
      if (p.online?.origin === origin) linked.set(p.online.id, p);
      names.set(p.name, p);
    }
    return { linked, names };
  }
  const prompts = lookup(data.prompts),
    combos = lookup(data.combos);
  const find = (item: OnlineItem) => {
    const index = "ids" in item ? combos : prompts;
    return index.linked.get(item.id) ?? index.names.get(item.name);
  };
  const localHashes = new Map(data.prompts.map((p) => [p.id, definition(p)]));
  const remoteHashes = new Map(
    catalog?.prompts.map((p) => [p.id, definition(p)]),
  );
  const status = (item: OnlineItem): OnlineStatus => {
    const local = find(item);
    if (!local) return "添加";
    const bound = local.online;
    if (!bound || bound.origin !== origin || bound.id !== item.id) {
      if (
        "body" in local &&
        "body" in item &&
        !bound &&
        local.name === item.name &&
        local.body === item.body &&
        local.category === item.category &&
        roleOf(local) === item.role
      )
        return "已添加";
      if ("ids" in item) {
        // 旧库同名同序、内容完全相同时只打开现有版本，不自动绑定；不同来源仍需用户决策。
        if (
          "ids" in local &&
          !bound &&
          local.ids.length === item.ids.length &&
          local.ids.every((id, i) => {
            const member = localById.get(id);
            return (
              member &&
              (!member.online ||
                (member.online.origin === origin &&
                  member.online.id === item.ids[i])) &&
              localHashes.get(id) === remoteHashes.get(item.ids[i])
            );
          })
        )
          return "已添加";
        return "同名组合";
      }
      return "同名提示词";
    }
    const mine =
      "ids" in local
        ? fingerprint([
            local.name,
            local.ids.map((id) => [id, localHashes.get(id)]),
          ])
        : localHashes.get(local.id);
    const theirs =
      "ids" in item
        ? fingerprint([
            item.name,
            item.ids.map((id) => [id, remoteHashes.get(id)]),
          ])
        : onlineById.get(item.id) === item
          ? remoteHashes.get(item.id)
          : definition(item);
    if ("body" in local && "body" in item && mine === theirs) return "已添加";
    // 单独更新过全部成员时，即便组合未重写，内容与顺序已一致也无需再次保存。
    if (
      "ids" in local &&
      "ids" in item &&
      local.name === item.name &&
      local.ids.length === item.ids.length &&
      local.ids.every(
        (id, i) => localHashes.get(id) === remoteHashes.get(item.ids[i]),
      )
    )
      return "已添加";
    const changed = mine !== bound.base,
      updated = theirs !== bound.upstream;
    return changed && updated
      ? "存在差异"
      : changed
        ? "本地已修改"
        : updated
          ? "有更新"
          : "已添加";
  };
  const combinationsById = new Map(
    catalog?.combinations.map((item) => [item.id, item]),
  );
  const members = (item: OnlineItem) =>
    "ids" in item ? item.ids.map((id) => onlineById.get(id)!) : [item];
  // 确认期间来源可能重用旧修订号。先比完整目录项，再按声明顺序核对依赖，
  // 包括暂时取消勾选的成员；不以工作台临时 ID、名称或指纹代替原始条目。
  const currentItem = (item: OnlineItem, original: OnlinePrompt[]) => {
    const current =
      "ids" in item ? combinationsById.get(item.id) : onlineById.get(item.id);
    return (
      !!current &&
      (current === item || JSON.stringify(current) === JSON.stringify(item)) &&
      original.length === ("ids" in current ? current.ids.length : 1) &&
      original.every((p, index) => {
        const id = "ids" in current ? current.ids[index] : current.id;
        const now = onlineById.get(id);
        return (
          !!now && (p === now || JSON.stringify(p) === JSON.stringify(now))
        );
      })
    );
  };
  return { status, find, members, onlineById, localById, currentItem };
}

export interface SaveRequest {
  templates: Prompt[];
  /** 从在线列表添加整套组合时记录来源，工作台自组的组合只绑定其依赖。 */
  combo?: Combo;
  workspace?: boolean;
  revision?: string;
}

/**
 * @param request 正在确认的模板或组合，工作台自组内容只依赖当前草稿。
 * @param origin 当前来源标识，尚未加载时缺省。
 * @param catalog 当前有效目录，停用或认证失效后缺省。
 * @returns 是否仍可按原计划保存。即使远端误用相同修订号，也逐项核对依赖和正文。
 */
export function requestCurrent(
  request: SaveRequest,
  origin?: string,
  catalog?: Catalog,
) {
  if (request.workspace) return true;
  if (!catalog || !origin || request.revision !== catalog.revision)
    return false;
  const prompts = new Map(catalog.prompts.map((p) => [p.id, p]));
  return (
    request.templates.every((p) => {
      const local = p.online;
      const current = local && prompts.get(local.id);
      return (
        !!current &&
        local?.origin === origin &&
        local.version === current.version &&
        p.name === current.name &&
        p.body === current.body &&
        p.category === current.category &&
        !!p.constraint === !!current.dependencyOnly &&
        roleOf(p) === roleOf(current)
      );
    }) &&
    (!request.combo ||
      catalog.combinations.some(
        (c) =>
          c.id === request.combo?.online?.id &&
          request.combo.online.origin === origin &&
          request.combo.online.version === c.version &&
          c.name === request.combo.name &&
          c.ids.length === request.templates.length &&
          c.ids.every((id, i) => id === request.templates[i]?.online?.id),
      ))
  );
}
/**
 * @param item 列表中选中的提示词或完整组合。
 * @param origin 本机的来源标识。
 * @param members 按目录顺序解析出的全部依赖，单条时仅包含自身。
 * @param revision 当前目录修订号，保存时再次比对。
 * @returns 不含任何工作台填写值的本次保存请求。
 */
export function requestFor(
  item: OnlineItem,
  origin: string,
  members: OnlinePrompt[],
  revision: string,
): SaveRequest {
  const templates = members.map((p) => snapshot(p, origin));
  if (!("ids" in item)) return { templates, revision };
  const upstream = fingerprint([
    item.name,
    members.map((p) => [p.id, definition(p)]),
  ]);
  return {
    templates,
    revision,
    combo: {
      id: "",
      name: item.name,
      ids: templates.map((p) => p.id),
      online: {
        origin,
        id: item.id,
        version: item.version,
        base: upstream,
        upstream,
      },
    },
  };
}

/**
 * 将在线版本与工作台混合组合接入已有导入计划，复用重名处理、用途检查和规则影响分析。
 * @param data 当前完整库，计算中不会原地修改。
 * @param request 单条、整套或工作台快照。工作台已存在的本地引用原样保留。
 * @param choices 用户逐项选择的保留、另存或更新策略。
 * @param active 工作台正在使用的模板 ID，用于提示影响范围。
 * @returns 保存前的候选快照和临时 ID 映射，失败或取消时无副作用。
 */
export function planOnline(
  data: Library,
  request: SaveRequest,
  choices: Record<string, Decision>,
  active: string[],
) {
  const { templates, combo, workspace } = request;
  const targets = new Map<string, string>();
  const existing = new Map(
    data.prompts
      .filter((p) => p.online)
      .map((p) => [identity(p.online!), p.id]),
  );
  const originByKey = new Map<string, OnlineLink>();
  const pack: Share = {
    format: "AgentTips",
    type: "share",
    version: 1,
    prompts: [],
    combos: [],
    shortcuts: [],
  };
  // 工作台可以混合本地及多个来源，包内键只使用临时的顺序编号，避免直接信任外部 ID。
  const keys = new Map<string, string>();
  for (const p of templates) {
    const key = "p" + pack.prompts.length;
    keys.set(p.id, key);
    const local = data.prompts.find((local) => local.id === p.id);
    if (local) targets.set(key, local.id);
    else if (p.online) {
      const match = existing.get(identity(p.online));
      if (match) targets.set(key, match);
      originByKey.set(key, p.online);
    }
    pack.prompts.push({
      key,
      name: p.name,
      body: p.body,
      category: p.category,
      constraint: p.constraint,
      role: roleOf(p),
    });
  }
  if (combo && !workspace) {
    const key = "combo";
    if (combo.online) {
      originByKey.set(key, combo.online);
      const match = data.combos.find(
        (c) => c.online && identity(c.online) === identity(combo.online!),
      );
      if (match) targets.set(key, match.id);
    }
    pack.combos.push({
      key,
      name: combo.name,
      refs: combo.ids.map((id) => keys.get(id)!),
    });
  }
  const plan = importPlan(data, pack, choices, false, active, targets);
  let next = plan.next;
  const links = new Map<string, OnlineLink>();
  const touched = new Set<string>();
  for (const row of plan.rows) {
    if (!row.target || row.decision === "blocked") {
      plan.issues.push("依赖不完整，请为重复的片段选择独立副本。");
      continue;
    }
    if (row.decision === "keep") continue;
    if (
      row.local?.online &&
      row.decision === "replace" &&
      targets.get(row.key) !== row.local.id
    )
      plan.issues.push("已关联其他来源的内容请另存副本。");
    const link = originByKey.get(row.key);
    // 同源已有副本时，另存独立版本，更新关系继续由原副本持有。
    if (link && !(row.decision === "both" && targets.has(row.key)))
      links.set(row.target, link);
    if (row.kind === "提示词") {
      const p = next.prompts.find((p) => p.id === row.target)!;
      p.passive = true;
      touched.add(p.id);
      if (row.decision === "replace" && row.local && "body" in row.local) {
        const old = row.local;
        next.previousPrompts = [
          ...next.previousPrompts.filter((h) => h.prompt.id !== old.id),
          { prompt: old, savedAt: Date.now() },
        ].slice(-1000);
      }
      const attached = links.get(p.id);
      if (attached) p.online = { ...attached, base: definition(p) };
    }
  }
  const mapping = new Map<string, string>();
  for (const [id, key] of keys) {
    const target = plan.mapping.get(key);
    if (target) mapping.set(id, target);
  }
  let saved: Combo | undefined;
  if (combo) {
    const ids = combo.ids.map((id) => mapping.get(id) ?? "");
    if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
      plan.issues.push("相同依赖不可重复保存，请检查组合。");
    if (workspace) {
      saved = { ...combo, id: combo.id || crypto.randomUUID(), ids };
      if (next.combos.some((c) => c.id !== saved!.id && c.name === saved!.name))
        plan.issues.push("已有同名组合，请返回修改名称。");
      const updated = withCombos(
        next,
        combo.id
          ? next.combos.map((c) => (c.id === combo.id ? saved! : c))
          : [saved, ...next.combos],
      );
      plan.cleaned ||= updated.integration !== next.integration;
      next = updated;
      plan.changed = true;
    } else {
      const row = plan.rows.find((r) => r.kind === "组合");
      saved = next.combos.find((c) => c.id === row?.target);
      // 只更新模板正文时组合 ID 和顺序不变，导入计划会复用组合；更新关联基准，保留原本地 ID。
      const refreshed =
        row?.decision === "keep" &&
        !row.conflict &&
        touched.size &&
        saved?.online &&
        combo.online &&
        identity(saved.online) === identity(combo.online) &&
        !plan.rows.some(
          (r) => r.kind === "提示词" && r.conflict && r.decision === "keep",
        );
      if (saved && (row?.decision !== "keep" || refreshed)) {
        const bound = refreshed ? combo.online : links.get(saved.id);
        const defs = new Map(next.prompts.map((p) => [p.id, definition(p)]));
        if (bound)
          saved.online = {
            ...bound,
            base: fingerprint([
              saved.name,
              saved.ids.map((id) => [id, defs.get(id)]),
            ]),
          };
      }
      if (
        saved &&
        row?.decision === "keep" &&
        touched.size &&
        (ids.length !== saved.ids.length ||
          ids.some((id, i) => id !== saved?.ids[i]))
      )
        plan.issues.push("保留原组合不会引用新副本，请更新组合或另存整套。");
    }
  }
  return { ...plan, next, pack, saved, mapping };
}

/**
 * 在线快照直接使用后可能又被保存到本地。工作台从本地反向追加时，二者的 ID 不同，
 * 但同一来源的同一模板仍只占一个位置。原有本地副本和纯本地拖拽不按正文合并。
 * @param ordered 本次选择的完整顺序，包含刚从本地库选入的记录。
 * @param previous 当前组实际引用的 ID，用于只检查新增项。
 * @param local 本机提示词索引，未命中的是工作台临时模板。
 * @returns 去重后的顺序、跳过数和需要确认的版本数。确认改用本地版时在快照原位替换。
 */
export function reconcileSelection(
  ordered: Prompt[],
  previous: readonly string[],
  local: ReadonlyMap<string, Prompt>,
) {
  const retained = new Set(previous);
  const snapshots = ordered.filter((p) => !local.has(p.id) && p.online);
  const replace = new Map<string, string>();
  const omit = new Set<string>();
  let versions = 0;
  for (const candidate of ordered) {
    if (!snapshots.length) break;
    if (retained.has(candidate.id) || !local.has(candidate.id)) continue;
    const current = snapshots.find(
      (p) =>
        !omit.has(p.id) &&
        !replace.has(p.id) &&
        (candidate.online
          ? identity(candidate.online) === identity(p.online!)
          : same(candidate, p)),
    );
    if (!current) continue;
    const changed = !same(current, candidate);
    if (changed) versions++;
    // 明确选择新主模板时，移除后方同源片段。普通追加保留已选顺序。
    if (ordered[0] === candidate) omit.add(current.id);
    else {
      omit.add(candidate.id);
      if (changed) replace.set(current.id, candidate.id);
    }
  }
  return {
    ids: ordered
      .filter((p) => !omit.has(p.id))
      .map((p) => replace.get(p.id) ?? p.id),
    versions,
    skipped: omit.size - versions,
  };
}

/**
 * 在菜单打开前和实际执行前按同一份工作台内容计算可追加项。原始顺序留给 reconcileSelection
 * 复核换版，不能提前换掉快照的 ID，否则用户确认前就会丢失同来源差异。
 * @param selected 当前编辑组的有序模板，含未保存的在线快照
 * @param local 本地提示词索引，只有此索引中的模板可从本地入口追加
 * @returns 接受有序模板 ID 和是否为整套组合的函数。count 仅计新增位置，versions 单独表示原位换版。
 */
export function createAppendPlanner(
  selected: Prompt[],
  local: ReadonlyMap<string, Prompt>,
) {
  const current = selected.map((p) => p.id);
  const present = new Set(current);
  const snapshots = selected.some((p) => p.online && !local.has(p.id));
  const primary = selected[0];
  const kind = primary && issueKind(primary);
  return (incoming: string[], combo: boolean) => {
    const additions: string[] = [];
    let conflict = false;
    let missing = false;
    for (const [index, id] of incoming.entries()) {
      const candidate = local.get(id);
      if (!candidate) {
        missing = true;
        continue;
      }
      // 单条追加不擅自决定用途。组合主项按现有用途过滤，同一来源的快照交给换版确认。
      const currentOrigin =
        primary?.online &&
        candidate.online &&
        !local.has(primary.id) &&
        identity(primary.online) === identity(candidate.online);
      const different =
        primary &&
        !index &&
        primary.id !== id &&
        !currentOrigin &&
        roleOf(candidate);
      const type = issueKind(candidate);
      if (combo && (different || (kind && type && kind !== type))) {
        conflict = true;
        continue;
      }
      if (!present.has(id)) additions.push(id);
    }
    const ids = appendPromptIds(current, additions);
    const planned =
      snapshots && additions.length
        ? reconcileSelection(
            [
              ...selected,
              ...ids.slice(current.length).map((id) => local.get(id)!),
            ],
            current,
            local,
          )
        : undefined;
    const count = (planned?.ids.length ?? ids.length) - current.length;
    const versions = planned?.versions ?? 0;
    const blocked = missing
      ? "部分提示词已失效"
      : count || versions
        ? ""
        : conflict
          ? "无可追加项"
          : "已选";
    return { ids, count, versions, conflict, blocked };
  };
}

/**
 * 在线入口共用一份应用结果，避免根据显示名称或正文相同把另一个来源的引用当作当前版本。
 * @param selected 当前正在编辑的工单组或工作台，按选择顺序排列。
 * @param incoming 当前来源中用户选择的快照。单条使用时只换主项，整组选用时遵循目录顺序。
 * @param append 是否原位更换同源不同内容的版本并追加新片段，默认为追加。
 * @returns 追加的净增项、原位换版映射、实际应用顺序和版本是否完全未变。无输入时保留原组。
 */
export function matchSnapshots(
  selected: Prompt[],
  incoming: Prompt[],
  append = true,
) {
  const versions = new Map<string, Prompt>();
  const unique: Prompt[] = [];
  const byOrigin = new Map<string, Prompt>();
  // 用正文原字符串分桶，再比较影响生成的三项元数据。无需拼接整份长正文，也不用在每次追加时复制数组。
  const byBody = new Map<string, Set<string>>();
  const remember = (p: Prompt) => {
    const kind = JSON.stringify([p.category, p.constraint, roleOf(p)]);
    let kinds = byBody.get(p.body);
    if (!kinds) {
      kinds = new Set();
      byBody.set(p.body, kinds);
    }
    if (kinds.has(kind)) return false;
    kinds.add(kind);
    return true;
  };
  for (const p of selected) {
    remember(p);
    if (p.online) {
      const key = identity(p.online);
      if (!byOrigin.has(key)) byOrigin.set(key, p);
    }
  }
  for (const p of incoming) {
    const current = p.online && byOrigin.get(identity(p.online));
    if (current) {
      if (!same(current, p)) versions.set(current.id, p);
    } else if (remember(p)) unique.push(p);
  }
  const first = incoming[0];
  const sameSource = (a: Prompt, b: Prompt) =>
    !!a.online && !!b.online && identity(a.online) === identity(b.online);
  // 单项使用时把原有等价附加项提升为主项。整套替换无需再对每个旧成员重复运行追加计划。
  const proposed =
    append || !first
      ? [...selected.map((p) => versions.get(p.id) ?? p), ...unique]
      : incoming.length > 1
        ? incoming
        : [
            first,
            ...selected
              .slice(1)
              .filter((p) => !sameSource(p, first) && !same(p, first)),
          ];
  const unchanged =
    proposed.length === selected.length &&
    proposed.every((p, i) => {
      const old = selected[i];
      return (
        p === old ||
        (sameSource(p, old) &&
          p.online?.version === old.online?.version &&
          p.name === old.name &&
          same(p, old))
      );
    });
  return { versions, unique, proposed, unchanged };
}
