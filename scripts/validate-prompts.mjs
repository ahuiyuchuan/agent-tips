/**
 * 只读检查官方提示词源文件。脚本仅使用 Node.js 内置模块，供本机与无写权限的 PR 工作流使用。
 * 所有条目先完成整库校验，发布脚本才能创建站点。错误只报告位置和原因，避免在 CI 日志回显原文。
 * @author ahui
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const common = ["id", "name", "description", "category", "tags", "author"];
// 仅这两条依赖在构建时取自软件内置正文。远端元数据不得提供文件路径或任意读取本机文件。
const dependencies = [
  {
    file: "src/data/scope.txt",
    id: "2595bab5-659d-453c-a28a-e3e65f1ac1a1",
    name: "范围控制与代码复用",
    category: "规范",
    description: "限定业务边界，复用现有实现并保护用户已有修改。",
  },
  {
    file: "src/data/commit.txt",
    id: "2fc042a8-8d77-4f33-a741-9bed03718e7a",
    name: "全面检查与 Git 提交消息",
    category: "复核",
    description: "依据实际业务差异完成复查并按仓库整理提交消息。",
    role: "commit",
  },
];

function check(valid, file, reason) {
  if (!valid) throw new Error(file + " · " + reason);
}

/** 拒绝目录跳转和符号链接。先检查文件长度，避免把格式错误的大文件读入内存。 */
function text(root, file) {
  const path = join(root, file);
  const info = lstatSync(path);
  check(
    info.isFile() && info.size <= 256 * 1024,
    file,
    "需要不超过 256 KiB 的普通文件",
  );
  const bytes = readFileSync(path);
  check(
    !bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])),
    file,
    "请使用无 BOM 的 UTF-8",
  );
  let value;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(file + " · 文件包含非法 UTF-8 字节");
  }
  check(
    !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value),
    file,
    "请使用 LF 换行并去除控制字符",
  );
  return value;
}

function json(input, file) {
  try {
    return JSON.parse(input);
  } catch {
    throw new Error(file + " · JSON 语法错误，请检查引号、括号及逗号");
  }
}

/** 元数据只接受单行纯文本和标签列表，不解释 YAML 对象、表达式、引用或脚本。 */
function markdown(input, file) {
  const end = input.indexOf("\n---\n", 4);
  check(input.startsWith("---\n") && end > 4, file, "缺少模板头或分隔行");
  const data = Object.create(null);
  let inTags = false;
  for (const line of input.slice(4, end).split("\n")) {
    if (inTags && line.startsWith("  - ")) {
      data.tags.push(line.slice(4).trim());
      continue;
    }
    const pair = /^([a-zA-Z]+):(?: (.+))?$/.exec(line);
    check(
      pair && !Object.hasOwn(data, pair[1]),
      file,
      "元数据格式错误或字段重复",
    );
    const [, name, value] = pair;
    inTags = name === "tags" && value === undefined;
    data[name] = inTags ? [] : name === "tags" ? json(value, file) : value;
  }
  check(!Object.hasOwn(data, "body"), file, "正文请放在分隔行之后");
  data.body = input.slice(end + 5).replace(/^\n+|\n+$/g, "");
  return data;
}

/** 保留有意义的空行与缩进。对齐工作台的双花括号和末尾问号规则，阻止保留对象属性成为字段名。 */
function validateVariables(body, file) {
  let count = 0;
  const remaining = body.replace(/\{\{([^{}\r\n]+)\}\}/gu, (raw, key, at) => {
    const name = key.trim().replace(/\?$/, "").trim();
    check(++count <= 256, file, "单条提示词最多引用 256 处变量");
    check(
      body[at - 1] !== "{" &&
        body[at + raw.length] !== "}" &&
        name.length > 0 &&
        name.length <= 80 &&
        !name.includes("?") &&
        name !== "prototype" &&
        !Object.hasOwn(Object.prototype, name),
      file,
      "变量名为空、过长、保留名称或括号及选填标记错误",
    );
    return " ";
  });
  check(
    !remaining.includes("{{") && !remaining.includes("}}"),
    file,
    "存在未配对的模板括号",
  );
  return count;
}

/** 风险检测只作为人工审核前的防护。禁止把命中的个人资料或凭据片段输出到 CI 日志。 */
function checkPrivacy(item, file) {
  const input = [
    item.name,
    item.description,
    item.author,
    ...item.tags,
    item.body,
  ].join("\n");
  const unsafe = [
    /(?:\b[a-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:home|Users)\/[^/\s]+\/)/i,
    /\b(?:localhost|(?:(?:127|10)\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2})\b/i,
    /(?:密码|token|password|api[_-]?key|secret|authorization)["']?\s*[:=：]\s*\S|Bearer\s+\S+|https?:\/\/[^/\s]+@/i,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|glpat-|sk-)[\w-]{12,}/i,
    /\b[\w.+-]+@[\w.-]+\.[\w-]{2,}\b/u,
  ];
  check(
    !unsafe.some((r) => r.test(input)),
    file,
    "疑似凭据、个人路径、内网地址或邮箱，请脱敏并改为填写项",
  );
}

/**
 * 逐文件验证元数据并按文件名稳定排列。组合只允许直接引用本库的模板，天然排除嵌套和循环依赖。
 * @param {string} root 仓库根目录的绝对路径。
 * @returns {{file:string,item:object}[]} 校验通过的提示词、公共依赖和组合，保留相对路径供 Git 追溯。
 * @throws {Error} 读取、格式、隐私或引用校验失败。调用方应终止发布并保留此前的有效目录。
 */
export function readCatalogSources(root) {
  for (const dir of ["prompts", "prompts/templates", "src", "src/data"]) {
    check(
      lstatSync(join(root, dir)).isDirectory(),
      dir,
      "目录不存在或为符号链接",
    );
  }
  const schemaPath = "prompts/schema.json";
  const schema = json(text(root, schemaPath), schemaPath);
  const defs = schema.$defs;
  const uuid = new RegExp(defs.uuid.pattern);
  const roles = defs.prompt.properties.role.enum;
  const meta = defs.metadata.properties;
  const entries = [];
  const ids = new Set();
  const templates = new Map();
  const names = new Set();
  const bodies = new Set();
  const fingerprints = new Map();
  const label = (value, max) =>
    typeof value === "string" &&
    !!value.trim() &&
    value === value.trim() &&
    value.length <= max &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.isWellFormed();

  function accept(file, item, combo = false, dependency = false) {
    const allowed = [...common, ...(combo ? ["ids"] : ["body", "role"])];
    check(
      item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        Object.keys(item).every((key) => allowed.includes(key)),
      file,
      "存在未知字段",
    );
    check(
      label(item.id, 36) && uuid.test(item.id) && !ids.has(item.id),
      file,
      "需要未重复的小写 UUID",
    );
    ids.add(item.id);
    for (const field of ["name", "author", "description"]) {
      check(
        label(item[field], meta[field].maxLength),
        file,
        field + " 缺失、过长或包含控制字符",
      );
    }
    check(meta.category.enum.includes(item.category), file, "无法识别分类");
    check(
      Array.isArray(item.tags) &&
        item.tags.length <= meta.tags.maxItems &&
        item.tags.every((v) => label(v, meta.tags.items.maxLength)) &&
        new Set(item.tags.map((tag) => tag.toLowerCase())).size ===
          item.tags.length,
      file,
      "标签过长、重复或格式错误",
    );
    const key = item.name.normalize("NFKC").toLowerCase();
    if (names.has(key))
      console.warn(file + " · 存在同名条目，请审核用途是否重复");
    names.add(key);
    if (combo) {
      check(
        Array.isArray(item.ids) &&
          item.ids.length > 0 &&
          item.ids.length <= defs.combination.properties.ids.maxItems &&
          new Set(item.ids).size === item.ids.length &&
          item.ids.every((id) => templates.has(id)),
        file,
        "组合需按使用顺序引用有效提示词，不能重复或嵌套",
      );
      // 各模板单独合法仍可能叠加出过长正文或过多填写项，发布前采用与工作台相同的总量上限。
      let length = 0,
        fields = 0;
      for (const id of item.ids) {
        const template = templates.get(id);
        length += template.length;
        fields += template.fields;
      }
      check(
        length <= 500000 && fields <= 512,
        file,
        "组合正文超过 500,000 个 UTF-16 单元或变量超过 512 处",
      );
    } else {
      check(
        !Object.hasOwn(item, "role") || roles.includes(item.role),
        file,
        "用途不在工作台支持范围内",
      );
      check(
        typeof item.body === "string" &&
          item.body.trim() &&
          item.body.length <= defs.prompt.properties.body.maxLength &&
          item.body.isWellFormed(),
        file,
        "正文缺失或过长",
      );
      templates.set(item.id, {
        length: item.body.length,
        fields: validateVariables(item.body, file),
      });
      const body = item.body.trim().replace(/\s+/gu, " ");
      check(!bodies.has(body), file, "正文与已有提示词重复");
      bodies.add(body);
      // 标点或变量名不同的近似副本只提示，不自动拒绝有真实业务差异的内容。
      const signature = body
        .replace(/\{\{[^{}]*\}\}|[\s\p{P}]/gu, "")
        .toLowerCase();
      if (fingerprints.has(signature))
        console.warn(
          file +
            " · 正文与 " +
            fingerprints.get(signature) +
            " 高度相似，请人工复核",
        );
      fingerprints.set(signature, file);
    }
    checkPrivacy(item, file);
    entries.push({
      file,
      item: {
        ...item,
        license: "GPL-3.0-or-later",
        ...(dependency ? { dependencyOnly: true } : { path: file }),
      },
    });
  }

  for (const [dir, combo] of [
    ["prompts/templates", false],
    ["prompts/combinations", true],
  ]) {
    // Git 不保留空目录。只维护单条提示词的团队可以完全省略组合目录，
    // 但已存在的同名文件、符号链接（包括失效链接）仍须明确拒绝。
    if (combo) {
      const folder = lstatSync(join(root, dir), { throwIfNoEntry: false });
      if (!folder) continue;
      check(folder.isDirectory(), dir, "组合目录必须是普通目录");
    }
    const filenames = readdirSync(join(root, dir)).sort();
    const max = combo
      ? schema.properties.combinations.maxItems
      : schema.properties.prompts.maxItems - dependencies.length;
    check(
      filenames.length <= max && (combo || filenames.length > 0),
      dir,
      "模板目录为空或条目数量超出上限",
    );
    for (const name of filenames) {
      const pattern = combo
        ? /^[a-z0-9][a-z0-9-]{0,79}\.json$/
        : /^[a-z0-9][a-z0-9-]{0,79}\.md$/;
      check(
        pattern.test(name),
        dir,
        "文件名应由小写字母、数字与连字符组成，扩展名需匹配",
      );
      const file = dir + "/" + name;
      const input = text(root, file);
      accept(file, combo ? json(input, file) : markdown(input, file), combo);
    }
    if (!combo)
      for (const { file, ...meta } of dependencies) {
        accept(
          file,
          { ...meta, author: "ahui", tags: [], body: text(root, file).trim() },
          false,
          true,
        );
      }
  }
  return entries;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const rows = readCatalogSources(process.cwd());
  console.log("校验通过，共 " + rows.length + " 个条目（含组合及公共依赖）");
}
