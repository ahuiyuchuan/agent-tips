/**
 * 目录构建的离线回归测试。异常样本只写入本次创建的临时目录，不修改贡献者内容或发布目录。
 * @author ahui
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { buildCatalog } from "./build-catalog.mjs";

const id = "8a520253-bd02-4226-9d17-00f2c66b2479";
const id2 = "b9177861-2ce6-4fc8-b58a-da11112d4331";
const template = [
  "---",
  "id: " + id,
  "name: 字段核对",
  "category: 复核",
  "tags:",
  "  - 接口",
  "description: 检查字段",
  "author: demo",
  "---",
  "",
  "  检查 {{字段}}。",
  "{{说明?}}",
  "",
].join("\n");
const combo = {
  id: "b9fc2c3f-3731-49f1-b017-b347627d647c",
  name: "回归核验",
  category: "复核",
  description: "依次检查",
  author: "demo",
  tags: [],
  ids: [id2, id],
};

/** 临时根目录刻意不含 .git，用于覆盖下载源码包后直接构建的场景。 */
function fixture(t, withCombinations = true) {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, "agent-tips-prompts-"));
  t.after(() => {
    assert.equal(dirname(root), temp);
    assert.match(basename(root), /^agent-tips-prompts-[\da-zA-Z]+$/);
    rmSync(root, { recursive: true, force: true });
  });
  for (const dir of ["prompts/templates", "src/data"])
    mkdirSync(join(root, dir), { recursive: true });
  copyFileSync("prompts/schema.json", join(root, "prompts/schema.json"));
  const save = (file, value) => writeFileSync(join(root, file), value, "utf8");
  save("src/data/scope.txt", "限定范围");
  save("src/data/commit.txt", "核对待提交内容");
  save("prompts/templates/first.md", template);
  save(
    "prompts/templates/second.md",
    template
      .replace(id, id2)
      .replace("字段核对", "测试范围")
      .replace("检查 {{字段}}", "验证 {{范围}}"),
  );
  if (withCombinations) {
    mkdirSync(join(root, "prompts/combinations"));
    save("prompts/combinations/example.json", JSON.stringify(combo));
  }
  return { root, save };
}

test("真实目录能重复生成，组合依赖独立于客户端本地提示词库", () => {
  const data = buildCatalog(process.cwd());
  assert.equal(data, buildCatalog(process.cwd()));
  const { prompts, combinations, revision } = JSON.parse(data);
  assert.match(revision, /^[0-9a-f]{64}$/);
  const sources = new Map(prompts.map((p) => [p.id, p]));
  for (const c of combinations)
    assert.ok(c.ids.every((id) => sources.get(id)?.body));
  for (const prompt of prompts.filter((p) => p.dependencyOnly)) {
    const file = prompt.role === "commit" ? "commit" : "scope";
    assert.equal(
      prompt.body,
      readFileSync("src/data/" + file + ".txt", "utf8").trim(),
    );
  }
});

test("教程里的投稿源文件能生成示例目录的三条正文和一套组合，且与正式收录隔离", (t) => {
  const { root } = fixture(t);
  // 模拟网页投稿时复制原始文件。在临时库中覆盖测试夹具，不将教学数据加入发行目录。
  for (const [sample, file] of [
    ["standard.md", "templates/first.md"],
    ["review.md", "templates/second.md"],
    ["prompt.md", "templates/third.md"],
    ["combination.json", "combinations/example.json"],
  ]) {
    copyFileSync(join("docs/examples", sample), join(root, "prompts", file));
  }
  const generated = JSON.parse(buildCatalog(root));
  const bytes = readFileSync("docs/examples/catalog.json");
  assert.ok(bytes.length <= 5 * 1024 * 1024);
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
  assert.doesNotMatch(raw, /[\r\uFEFF]/u);
  const example = JSON.parse(raw);
  assert.equal(example.schemaVersion, generated.schemaVersion);
  assert.equal(example.prompts.length, 3);
  assert.equal(example.combinations.length, 1);
  // 手工目录不要求提供 Git 路径。构建时间取决于 UTC 和 SOURCE_DATE_EPOCH，
  // 因此只比较投稿者可编辑的定义，独立校验单文件中的版本和日期。
  const definitions = (catalog) =>
    [...catalog.prompts, ...catalog.combinations]
      .filter((item) => !item.dependencyOnly)
      .map(({ path, version, createdAt, updatedAt, ...content }) => content);
  assert.deepEqual(definitions(example), definitions(generated));
  const published = JSON.parse(buildCatalog(process.cwd()));
  const ids = new Set(
    [...published.prompts, ...published.combinations].map((item) => item.id),
  );
  for (const item of [...example.prompts, ...example.combinations]) {
    assert.ok(!ids.has(item.id));
    assert.equal(item.version, 1);
    assert.equal(item.createdAt, example.updatedAt);
    assert.equal(item.updatedAt, example.updatedAt);
  }
});

test("源码包可构建，保留原始缩进和手动指定的组合顺序，独立内容变化会刷新目录修订", (t) => {
  const { root, save } = fixture(t);
  const first = JSON.parse(buildCatalog(root));
  assert.deepEqual(first.combinations[0].ids, [id2, id]);
  assert.equal(first.prompts[0].body, "  检查 {{字段}}。\n{{说明?}}");
  assert.equal(first.prompts[0].version, 1);
  assert.equal(first.prompts[0].pr, undefined);
  save(
    "prompts/templates/first.md",
    template.replace("检查 {{字段}}", "修改 {{字段}}"),
  );
  const second = JSON.parse(buildCatalog(root));
  assert.notEqual(second.revision, first.revision);
  assert.deepEqual(first.prompts[1], second.prompts[1]);
});

test("未收录组合的仓库可省略空目录，但不能用同名文件代替", (t) => {
  const { root, save } = fixture(t, false);
  assert.deepEqual(JSON.parse(buildCatalog(root)).combinations, []);
  save("prompts/combinations", "invalid");
  assert.throws(() => buildCatalog(root), /组合目录必须是普通目录/);
});

test("可重复构建只接受能生成四位年份的非负 Unix 整数秒", (t) => {
  const { root } = fixture(t);
  const run = (epoch) =>
    spawnSync(process.execPath, [resolve("scripts/build-catalog.mjs")], {
      cwd: root,
      env: { ...process.env, SOURCE_DATE_EPOCH: epoch },
      encoding: "utf8",
      windowsHide: true,
    });
  const valid = run("253402300799");
  assert.equal(valid.status, 0, valid.stderr);
  const output = join(root, ".build/site/prompts/catalog.json");
  assert.equal(
    JSON.parse(readFileSync(output, "utf8")).updatedAt,
    "9999-12-31",
  );
  for (const epoch of ["", "0.1", "-1", "253402300800"]) {
    const result = run(epoch);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SOURCE_DATE_EPOCH 需要/);
  }
});

test("拒绝非法元数据、变量、编码及隐私信息，不在错误中泄露原文", (t) => {
  const { root, save } = fixture(t);
  for (const invalid of [
    "\uFEFF" + template,
    template.replaceAll("\n", "\r\n"),
    Buffer.from([192, 192]),
    template.replace("tags:", "url: unknown\ntags:"),
    template.replace("name:", "name: demo\nname:"),
    template.replace("author: demo", "author:"),
    template.replace("author: demo", "author: demo\nrole:"),
    template.replace("复核", "错误分类"),
    template.replace(id, id2),
    template.replace("检查 {{字段}}", "验证 {{范围}}"),
    template + "{{__proto__}}",
    template + "{{constructor?}}",
    template + "{{prototype}}",
    template + "{{??}}",
    template + "{{}}",
    template + "{{{字段}}}",
    template + "{{未闭合",
    template + "{{字段}}".repeat(256),
    template + " X:\\private\\MY_PRIVATE_MARKER",
    template + " https://192.168.1.1/MY_PRIVATE_MARKER",
  ]) {
    save("prompts/templates/first.md", invalid);
    assert.throws(
      () => buildCatalog(root),
      (error) =>
        error.message.includes("prompts/templates/") &&
        !error.message.includes("MY_PRIVATE_MARKER"),
    );
  }
});

test("拒绝空组合、重复引用、未知 UUID 和嵌套引用", (t) => {
  const { root, save } = fixture(t);
  for (const ids of [
    [],
    [id, id],
    [combo.id],
    ["16786d20-3e37-46e7-aa8e-59783d6a69f8"],
  ]) {
    save(
      "prompts/combinations/example.json",
      JSON.stringify({ ...combo, ids }),
    );
    assert.throws(() => buildCatalog(root), /组合需按使用顺序/);
  }
});

test("单条提示词满足规则时仍须核对组合的累计变量数", (t) => {
  const { root, save } = fixture(t);
  const third = "a69f8c43-ac94-4fef-98c0-534df3455cdc";
  const base = template + "{{字段}}".repeat(254);
  save("prompts/templates/first.md", base);
  save(
    "prompts/templates/second.md",
    base
      .replace(id, id2)
      .replace("字段核对", "第二条")
      .replace("检查 {{字段}}", "验证 {{字段}}"),
  );
  save(
    "prompts/templates/third.md",
    template
      .replace(id, third)
      .replace("字段核对", "第三条")
      .replace("检查 {{字段}}", "复核 {{字段}}"),
  );
  assert.doesNotThrow(() => buildCatalog(root));
  save(
    "prompts/combinations/example.json",
    JSON.stringify({ ...combo, ids: [id2, id, third] }),
  );
  assert.throws(() => buildCatalog(root), /变量超过/);
});

test("构建失败时上一份有效目录保持完整", (t) => {
  const { root, save } = fixture(t);
  const run = () =>
    spawnSync(process.execPath, [resolve("scripts/build-catalog.mjs")], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const path = join(root, ".build/site/prompts/catalog.json");
  const before = readFileSync(path);
  save("prompts/combinations/example.json", "{");
  const second = run();
  assert.equal(second.status, 1);
  assert.match(second.stderr, /JSON 语法错误/);
  assert.deepEqual(readFileSync(path), before);
});
