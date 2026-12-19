/**
 * 将审核后的模板和组合打包成一次请求即可读取的目录，保持与客户端相同的顺序。
 * 默认仅写 .build/site，既不改写用户维护的源文件，也不提交生成结果。
 * @author ahui
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  renameSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalogSources } from "./validate-prompts.mjs";

/**
 * 一次读取正式分支上各文件的历史，按首次加入、实际修改及合并 PR 计算各自版本。
 * 文件纯搬移延续旧路径的历史。压缩包或尚未提交的新增文件用本次构建日期预览，不伪造 PR。
 */
function history(root, entries) {
  const byPath = new Map(entries.map((row) => [row.file, row.item.id]));
  const changes = new Map(entries.map((row) => [row.item.id, []]));
  if (!existsSync(join(root, ".git"))) return changes;
  const log = execFileSync(
    "git",
    [
      "log",
      "--first-parent",
      "--format=%x1e%cs%x09%s",
      "--find-renames",
      "--name-status",
      "--",
      "prompts/templates",
      "prompts/combinations",
      "src/data/scope.txt",
      "src/data/commit.txt",
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    },
  );
  for (const entry of log.split("\x1e").slice(1)) {
    const [header, ...lines] = entry.trim().split(/\r?\n/);
    const date = header.split("\t", 1)[0];
    const pr = Number(/\(#(\d+)\)\s*$/.exec(header)?.[1]);
    for (const line of lines) {
      if (!line) continue;
      const [action, path, target] = line.split("\t");
      const file = target ?? path;
      const id = byPath.get(file);
      if (!id) continue;
      if (target) {
        byPath.delete(target);
        byPath.set(path, id);
      }
      if (action === "A") byPath.delete(file);
      if (action !== "R100" && action !== "D")
        changes.get(id).push({
          date,
          ...(Number.isSafeInteger(pr) && pr > 0 ? { pr } : {}),
        });
    }
  }
  return changes;
}

/**
 * 对原始文件执行完整校验，构建独立目录。修订摘要涵盖全部内容，排序或元数据的变更同样可检测。
 * @param {string} root 仓库根目录的绝对路径。
 * @returns {string} 已校验的 UTF-8 JSON 文本，可用于生成产物或离线校验。
 * @throws {Error} 数据无效、Git 历史不可读、目录超过客户端上限或日期参数无效。
 */
export function buildCatalog(root) {
  const rows = readCatalogSources(root);
  const changes = history(root, rows);
  // 空值会被 Number 误转为 1970，超过公元 9999 年的日期不能按目录的四位年份协议分发。
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (
    epoch !== undefined &&
    (!/^\d+$/u.test(epoch) || Number(epoch) > 253402300799)
  )
    throw new Error("SOURCE_DATE_EPOCH 需要 0 至 253402300799 之间的整数秒");
  const now = epoch === undefined ? new Date() : new Date(Number(epoch) * 1000);
  const today = now.toISOString().slice(0, 10);
  const prompts = [],
    combinations = [];
  let updatedAt = "";
  for (const { item } of rows) {
    const records = changes.get(item.id);
    const added = records.at(-1);
    const createdAt = added?.date ?? today;
    const date = records[0]?.date ?? today;
    const modified = date > createdAt ? date : createdAt;
    const result = {
      ...item,
      version: records.length || 1,
      createdAt,
      updatedAt: modified,
      ...(added?.pr ? { pr: added.pr } : {}),
    };
    (item.ids ? combinations : prompts).push(result);
    if (modified > updatedAt) updatedAt = modified;
  }
  const data = { schemaVersion: 1, updatedAt, prompts, combinations };
  const revision = createHash("sha256")
    .update(JSON.stringify(data))
    .digest("hex");
  const json = JSON.stringify({ ...data, revision }) + "\n";
  if (Buffer.byteLength(json, "utf8") > 5 * 1024 * 1024)
    throw new Error("完整目录超过 5 MiB，已中止发布");
  return json;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const output = buildCatalog(process.cwd());
  const directory = resolve(".build/site/prompts");
  mkdirSync(directory, { recursive: true });
  // 仅替换已完整写出的 JSON，校验失败和中断均不能截断上次成功结果。
  const target = join(directory, "catalog.json");
  const temp = target + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, output, { encoding: "utf8", flag: "wx" });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  writeFileSync(
    join(directory, "..", "index.html"),
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Agent Tips</title><h1>Agent Tips</h1><a href="./prompts/catalog.json">在线提示词目录</a></html>\n',
    "utf8",
  );
  const { revision, prompts, combinations } = JSON.parse(output);
  console.log(
    "已生成 .build/site/prompts/catalog.json · " +
      prompts.filter((p) => !p.dependencyOnly).length +
      " 条提示词 · " +
      combinations.length +
      " 套组合 · " +
      revision,
  );
}
