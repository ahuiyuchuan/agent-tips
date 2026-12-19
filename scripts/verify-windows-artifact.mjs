/**
 * 验证 PE 的普通/延迟导入及当前前端资源的真实嵌入内容。
 * 只接受系统 DLL，发现未知依赖即失败，不依赖本机 PATH 中恰好存在的 DLL。
 * 构建清单仅存于内部目录，不随 EXE 分发。
 * @author ahui
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";

const [exePath, targetDirectory, evidenceDirectory] = process.argv.slice(2);
assert(
  exePath && targetDirectory && evidenceDirectory,
  "EXE, target and evidence paths required",
);
const binary = await readFile(exePath);
const pe = binary.readUInt32LE(0x3c);
assert.equal(binary.toString("ascii", pe, pe + 4), "PE\0\0");
assert.equal(binary.readUInt16LE(pe + 4), 0x8664, "Windows x64 required");
const optional = pe + 24;
assert.equal(binary.readUInt16LE(optional), 0x20b, "PE32+ required");
assert.equal(
  binary.readUInt16LE(optional + 68),
  2,
  "Windows GUI subsystem required",
);
const sections = pe + 24 + binary.readUInt16LE(pe + 20);
const count = binary.readUInt16LE(pe + 6);
const imageBase = binary.readBigUInt64LE(optional + 24);

/** 将资源目录中的 RVA 转换为文件偏移，拒绝无对应节的地址。 */
function offset(rva) {
  for (let index = 0; index < count; index++) {
    const section = sections + index * 40;
    const start = binary.readUInt32LE(section + 12);
    const size = Math.max(
      binary.readUInt32LE(section + 8),
      binary.readUInt32LE(section + 16),
    );
    if (rva >= start && rva < start + size) {
      return binary.readUInt32LE(section + 20) + rva - start;
    }
  }
  throw new Error(`Unmapped RVA ${rva}`);
}

/** 同时检查普通和延迟加载依赖，防止普通导入表通过后仍隐藏 Loader 依赖。 */
function imports(directoryIndex, descriptorSize, nameOffset, delay = false) {
  const rva = binary.readUInt32LE(optional + 112 + directoryIndex * 8);
  if (!rva) return [];
  const names = [];
  for (
    let cursor = offset(rva);
    binary.readUInt32LE(cursor + nameOffset);
    cursor += descriptorSize
  ) {
    let nameRva = binary.readUInt32LE(cursor + nameOffset);
    if (delay && !(binary.readUInt32LE(cursor) & 1))
      nameRva -= Number(imageBase);
    const begin = offset(nameRva);
    names.push(
      binary.toString("ascii", begin, binary.indexOf(0, begin)).toLowerCase(),
    );
  }
  return names;
}

const dependencies = [
  ...new Set([...imports(1, 20, 12), ...imports(13, 32, 4, true)]),
].sort();
const systemLibraries = new Set([
  "advapi32.dll",
  "avrt.dll",
  "bcrypt.dll",
  "bcryptprimitives.dll",
  "cfgmgr32.dll",
  "combase.dll",
  "comctl32.dll",
  "comdlg32.dll",
  "crypt32.dll",
  "d2d1.dll",
  "d3d11.dll",
  "dcomp.dll",
  "dnsapi.dll",
  "dwmapi.dll",
  "dwrite.dll",
  "dxgi.dll",
  "gdi32.dll",
  "imm32.dll",
  "iphlpapi.dll",
  "kernel32.dll",
  "msimg32.dll",
  "msvcrt.dll",
  "ncrypt.dll",
  "netapi32.dll",
  "normaliz.dll",
  "ntdll.dll",
  "ole32.dll",
  "oleacc.dll",
  "oleaut32.dll",
  "opengl32.dll",
  "powrprof.dll",
  "propsys.dll",
  "psapi.dll",
  "rpcrt4.dll",
  "secur32.dll",
  "setupapi.dll",
  "shell32.dll",
  "shcore.dll",
  "shlwapi.dll",
  "ucrtbase.dll",
  "user32.dll",
  "userenv.dll",
  "usp10.dll",
  "uxtheme.dll",
  "version.dll",
  "windowscodecs.dll",
  "winhttp.dll",
  "winmm.dll",
  "winspool.drv",
  "wintrust.dll",
  "ws2_32.dll",
  "wtsapi32.dll",
]);
for (const name of dependencies) {
  assert(
    systemLibraries.has(name) || /^(api|ext)-ms-win-[\w-]+\.dll$/.test(name),
    `Non-system dependency ${name}`,
  );
}

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assetDirectory = path.resolve("dist/assets");
const expected = new Map();
for (const name of await readdir(assetDirectory))
  expected.set(name, hash(await readFile(path.join(assetDirectory, name))));
// Tauri 会重写入口 HTML，按本轮构建的引用逐个核实，避免旧入口与新静态资源混用。
const html = await readFile("dist/index.html", "utf8");
const entries = [...expected.keys()].filter(
  (name) => /\.(js|css)$/.test(name) && html.includes("/assets/" + name),
);
assert(
  entries.some((name) => name.endsWith(".js")),
  "Missing application entry script",
);
let verifiedEntry = false;
const verified = new Set();
const buildDirectory = path.join(
  targetDirectory,
  "x86_64-pc-windows-msvc/release/build",
);
for (const entry of await readdir(buildDirectory)) {
  if (!entry.startsWith("agent-tips-")) continue;
  const directory = path.join(
    buildDirectory,
    entry,
    "out/tauri-codegen-assets",
  );
  let names;
  try {
    names = await readdir(directory);
  } catch {
    continue;
  }
  for (const name of names) {
    const compressed = await readFile(path.join(directory, name));
    if (!binary.includes(compressed)) continue;
    let content;
    try {
      content = brotliDecompressSync(compressed);
    } catch {
      content = compressed;
    }
    if (
      content.includes("<html") &&
      entries.every((name) => content.includes("/assets/" + name))
    )
      verifiedEntry = true;
    const digest = hash(content);
    for (const [asset, expectedDigest] of expected) {
      if (digest === expectedDigest) verified.add(asset);
    }
  }
}
assert(
  verifiedEntry,
  "Embedded HTML does not reference current production assets",
);
// 每项资源须逐字节匹配当前生产构建，不能仅凭文件名确认。
const missing = [...expected.keys()].filter((name) => !verified.has(name));
assert.deepEqual(missing, [], "Current frontend assets must be embedded");
assert(verified.size > 0, "Embedded production frontend required");
const manifest = {
  target: "x86_64-pc-windows-msvc",
  profile: "release",
  size: binary.length,
  sha256: hash(binary),
  dependencies,
  assets: Object.fromEntries(
    [...expected].filter(([name]) => verified.has(name)),
  ),
};
await mkdir(evidenceDirectory, { recursive: true });
await writeFile(
  path.join(evidenceDirectory, "artifact.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8",
);
console.log(JSON.stringify(manifest, null, 2));
