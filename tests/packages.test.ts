/**
 * 分享包只通过公开交换格式往返验证，不使用本机数据库 ID 作为跨设备引用。
 * @author ahui
 */
import { describe, expect, it } from "vitest";
import { defaults } from "../src/data/defaults";
import initialSnapshot from "./fixtures/library-v010.json";
import {
  buildBackup,
  buildShare,
  encodePackage,
  filename,
  parsePackage,
  restoredLibrary,
  sourceOf,
} from "../src/lib/packages";
import {
  compose,
  librarySchema,
  type Library,
  type Prompt,
} from "../src/lib/prompts";
import { importPlan } from "../src/lib/importPlan";

const prompt = (id: string, name: string, body: string): Prompt => ({
  id,
  name,
  category: "需求",
  body,
  role: "general",
  star: false,
});

function library(): Library {
  const prompts = [
    prompt("main", "开发模板", "完成 {{功能}}，允许 {{备注?}}。"),
    prompt("shared", "公共约束", "保持现有调用方式。"),
    prompt("review", "复核模板", "检查 {{功能}} 的回归风险。"),
  ];
  return librarySchema.parse({
    ...defaults,
    integration: { ...defaults.integration, rules: [] },
    prompts,
    combos: [
      { id: "one", name: "开发组合", ids: ["main", "shared"] },
      { id: "two", name: "复核组合", ids: ["review", "shared"] },
    ],
    shortcutIds: ["review", "main"],
    history: [],
  });
}

const blank = () =>
  librarySchema.parse({
    ...defaults,
    prompts: [],
    combos: [],
    shortcutIds: [],
    history: [],
    integration: { ...defaults.integration, rules: [] },
  });

describe("Agent Tips 分享与备份格式", () => {
  it("自定义分类随模板、快捷追问分享和个人备份往返，保留名称不能冒充分类", () => {
    const source = library();
    source.prompts[0].category = "性能调优";
    delete source.prompts[0].categoryId;
    const share = parsePackage(
      encodePackage(
        buildShare(source, { prompts: [], combos: [], shortcuts: ["main"] }),
      ),
    );
    if (share.type !== "share") throw Error("期望分享包");
    expect(share.prompts[0].category).toBe("性能调优");
    const backup = parsePackage(encodePackage(buildBackup(source)));
    if (backup.type !== "backup") throw Error("期望个人备份");
    expect(restoredLibrary(defaults, backup).prompts[0].category).toBe(
      "性能调优",
    );
    for (const category of [
      "",
      "  ",
      "全部",
      "收藏",
      "快捷追问",
      "甲".repeat(25),
    ]) {
      source.prompts[0].category = category;
      expect(librarySchema.safeParse(source).success).toBe(false);
    }
  });
  it("旧分享包缺少分类 ID 时仍能创建本机分类并关联新模板", () => {
    const source = library();
    source.prompts[0].category = "性能调优";
    delete source.prompts[0].categoryId;
    const pack = buildShare(source, {
      prompts: ["main"],
      combos: [],
      shortcuts: [],
    });

    const plan = importPlan(blank(), pack);
    const imported = plan.next.prompts.find(
      (item) => item.name === "开发模板",
    )!;
    const category = plan.next.organization.categories.find(
      (item) => item.name === "性能调优",
    );

    expect(category).toBeDefined();
    expect(imported.categoryId).toBe(category?.id);
    expect(plan.issues).toEqual([]);
  });
  it("旧备份恢复到精简新库后保留用户修改、组合依赖及自定义追问顺序", () => {
    const previous = librarySchema.parse(initialSnapshot);
    const project = previous.prompts.find((p) => p.id === "project")!;
    project.body += "\n用户调整的下游限制。";
    previous.shortcutIds.reverse();
    const parsed = parsePackage(encodePackage(buildBackup(previous)));
    if (parsed.type !== "backup") throw Error("期望个人备份");
    const restored = restoredLibrary(defaults, parsed);
    expect(restored.prompts).toEqual(previous.prompts);
    expect(restored.combos).toEqual(previous.combos);
    expect(restored.shortcutIds).toEqual(previous.shortcutIds);
    expect(defaults.prompts).toHaveLength(17);
  });
  it("继续导入 1.0.0 个人备份并保留接收设备的分类、流程和阶段配置", () => {
    const source = library();
    const custom = {
      id: "local:性能调优",
      name: "性能调优",
      enabled: true,
    };
    const customFlow = {
      id: "local:补充验证",
      name: "补充验证",
      enabled: true,
    };
    const customStage = {
      id: "local:补充验证:检查",
      flowId: customFlow.id,
      name: "检查",
      enabled: true,
      promptId: "main",
    };
    const current = librarySchema.parse({
      ...source,
      organization: {
        ...source.organization,
        categories: [...source.organization.categories, custom],
        flows: [...source.organization.flows, customFlow],
        stages: [...source.organization.stages, customStage],
      },
    });
    const old = buildBackup(source) as unknown as Record<string, unknown>;
    delete old.organization;
    old.prompts = (old.prompts as Record<string, unknown>[]).map(
      ({ categoryId: _categoryId, constraint: _constraint, ...prompt }) =>
        prompt,
    );
    const pack = parsePackage(JSON.stringify(old));
    if (pack.type !== "backup") throw Error("期望个人备份");

    const restored = restoredLibrary(current, pack);

    expect(restored.organization.categories).toContainEqual(custom);
    expect(restored.organization.flows).toEqual(current.organization.flows);
    expect(restored.organization.stages).toEqual(current.organization.stages);
    expect(restored.prompts[0].categoryId).toBe("category:需求");
  });
  it("组合分享包含所有依赖，保持共享引用、排列和变量正文", () => {
    const source = library();
    const pack = parsePackage(
      encodePackage(
        buildShare(source, {
          prompts: [],
          combos: ["one", "two"],
          shortcuts: ["main"],
        }),
      ),
    );
    expect(pack.type).toBe("share");
    if (pack.type !== "share") throw Error("分享格式类型错误");
    expect(pack.prompts).toHaveLength(3);
    expect(
      pack.combos.map((item) =>
        item.refs.map((id) => pack.prompts.find((p) => p.key === id)?.name),
      ),
    ).toEqual([
      ["开发模板", "公共约束"],
      ["复核模板", "公共约束"],
    ]);
    expect(pack.combos[0].refs[1]).toBe(pack.combos[1].refs[1]);
    expect(pack.prompts[0].body).toContain("{{功能}}");
    expect(pack.prompts[0].body).toContain("{{备注?}}");

    const imported = importPlan(blank(), pack).next;
    const mapped = new Map(imported.prompts.map((item) => [item.name, item]));
    expect(imported.combos[0].ids[1]).toBe(imported.combos[1].ids[1]);
    expect(
      compose(
        imported.combos[0].ids.map((id) =>
          mapped.get(imported.prompts.find((p) => p.id === id)!.name)!,
        ),
        {
          功能: "新增报表",
          备注: "保留空行\n第二行",
        },
      ).text,
    ).toBe(
      compose([source.prompts[0], source.prompts[1]], {
        功能: "新增报表",
        备注: "保留空行\n第二行",
      }).text,
    );
  });

  it("重复导入精确复用，跳过依赖时不留下缺少片段的组合", () => {
    const pack = buildShare(library(), {
      prompts: [],
      combos: ["one"],
      shortcuts: [],
    });
    const first = importPlan(blank(), pack);
    const second = importPlan(first.next, pack);
    expect(second.changed).toBe(false);
    expect(second.next.prompts).toHaveLength(first.next.prompts.length);
    const skipped = importPlan(blank(), pack, { p0: "skip" });
    expect(skipped.rows.find((row) => row.kind === "组合")?.decision).toBe(
      "blocked",
    );
    expect(skipped.next.combos).toHaveLength(0);
    expect(skipped.next.prompts.some((item) => item.name === "公共约束")).toBe(
      true,
    );
  });

  it("同一来源更新时只有显式覆盖才更新，并保留本地 ID、收藏及组合引用", () => {
    const original = library();
    const sourcePack = buildShare(original, {
      prompts: [],
      combos: ["one"],
      shortcuts: [],
    });
    const local = importPlan(blank(), sourcePack).next;
    const localTarget = local.prompts.find((item) => item.name === "开发模板")!;
    localTarget.star = true;
    const revised = {
      ...sourcePack,
      prompts: sourcePack.prompts.map((item) =>
        item.name === "开发模板"
          ? { ...item, body: "更新版 {{功能}}。" }
          : item,
      ),
    };
    const key = revised.prompts.find((item) => item.name === "开发模板")!.key;
    const plan = importPlan(local, revised, { [key]: "replace" });
    const changed = plan.next.prompts.find(
      (item) => item.id === localTarget.id,
    )!;
    expect(plan.overwritten).toBe(1);
    expect(changed.id).toBe(localTarget.id);
    expect(changed.body).toBe("更新版 {{功能}}。");
    expect(changed.star).toBe(true);
    expect(plan.next.combos[0].ids).toEqual(local.combos[0].ids);
  });

  it("拒绝格式错误、未来版本、重复引用和分享/备份类型混用", () => {
    const raw = encodePackage(
      buildShare(library(), { prompts: ["main"], combos: [], shortcuts: [] }),
    );
    expect(() => parsePackage("{")).toThrow();
    expect(() =>
      parsePackage(raw.replace('"version":1', '"version":99')),
    ).toThrow("不支持此文件版本");
    const duplicate = raw.replace('"prompts":[', '"prompts":[');
    const parsed = JSON.parse(duplicate);
    parsed.shortcuts = [parsed.prompts[0].key, parsed.prompts[0].key];
    expect(() => parsePackage(JSON.stringify(parsed))).toThrow("重复");
    const backup = encodePackage(buildBackup(library()));
    expect(() => {
      const parsedBackup = parsePackage(backup);
      if (parsedBackup.type !== "backup") throw Error("unexpected");
    }).not.toThrow();
    expect(() =>
      parsePackage(backup.replace('"type":"backup"', '"type":"share"')),
    ).toThrow();
  });

  it("备份排除禅道服务器与凭据且未选择历史时恢复保留本机历史", () => {
    const current = librarySchema.parse({
      ...library(),
      integration: {
        ...library().integration,
        server: "https://private.invalid",
        remember: true,
      },
      history: [{ id: "local", name: "本机历史", text: "仅本机保留", time: 1 }],
    });
    const pack = parsePackage(encodePackage(buildBackup(library(), false)));
    expect(pack.type).toBe("backup");
    expect(JSON.stringify(pack)).not.toContain("private.invalid");
    if (pack.type !== "backup") throw Error("备份格式类型错误");
    const restored = restoredLibrary(current, pack);
    expect(restored.history).toEqual(current.history);
    expect(restored.integration.server).toBe("https://private.invalid");
    expect(restored.prompts).toHaveLength(library().prompts.length);
  });

  it("历史内置短 ID 的分享来源稳定，文件名保留扩展名且规避非法名称", () => {
    expect(sourceOf({ id: "develop" })).toBe(sourceOf({ id: "develop" }));
    expect(sourceOf({ id: "develop" })).not.toBe(sourceOf({ id: "fix" }));
    expect(filename("CON: 测试/分享?", false)).toBe(
      "CON_ 测试_分享_.agenttips.json",
    );
    expect(filename("备份", true)).toBe("备份.agenttips-backup.json");
  });
});

it("个人备份只按明确选择保留有效上一版，旧包缺省时不把本机旧正文关联给替换后的模板", () => {
  const data = library();
  const prior = {
    prompt: { ...data.prompts[0], body: "脱敏前旧正文" },
    savedAt: 1,
  };
  data.previousPrompts = [
    prior,
    { prompt: prompt("gone", "已删除", "孤立正文"), savedAt: 2 },
  ];
  const clean = buildBackup(data);
  expect(encodePackage(clean)).not.toContain("旧正文");
  expect(restoredLibrary(data, clean).previousPrompts).toEqual([]);
  const safety = buildBackup(data, true, true, true);
  expect(safety.previousPrompts).toEqual([prior]);
  expect(restoredLibrary(blank(), safety).previousPrompts).toEqual([prior]);
  delete clean.previousPrompts;
  expect(restoredLibrary(data, clean).previousPrompts).toEqual([prior]);
  clean.prompts = clean.prompts.map((p) => ({ ...p, body: "更新" }));
  expect(restoredLibrary(data, clean).previousPrompts).toEqual([]);
});

// 按编码后的文件字节计算，覆盖中文、转义符和非 BMP 字符。小库恢复后再用安全副本取回原库。
it.each([
  8 * 1024 ** 2 - 1,
  8 * 1024 ** 2 + 1,
  10 * 1024 ** 2,
  20 * 1024 ** 2,
  32 * 1024 ** 2,
])(
  "备份 %i 字节完整往返，不放开分享限制",
  (size) => {
    const data = library(),
      small = buildBackup(data);
    data.prompts = data.prompts.map((p) => ({ ...p }));
    const pack = buildBackup(data, true, true, true);
    data.prompts[0].body = '示例📝"\\';
    const unit = "中文";
    const extra = size - new Blob([JSON.stringify(pack)]).size;
    data.prompts[0].body +=
      unit.repeat(Math.floor(extra / 6)) + "x".repeat(extra % 6);
    const raw = encodePackage(pack);
    expect(new Blob([raw]).size).toBe(size);
    const loaded = parsePackage(raw);
    if (loaded.type !== "backup") throw Error("备份类型错误");
    const replaced = restoredLibrary(data, small);
    expect(replaced.prompts[0].body).toBe(small.prompts[0].body);
    expect(
      restoredLibrary(replaced, loaded).prompts[0].body ===
        data.prompts[0].body,
    ).toBe(true);
    if (size > 8 * 1024 ** 2)
      expect(() => parsePackage(raw.replace('"backup"', '"share" '))).toThrow(
        /8 MiB/,
      );
  },
  30000,
);
