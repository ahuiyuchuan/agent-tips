/**
 * 桌面端通过 Tauri IPC 读写 SQLite。纯浏览器调试使用独立本地存储，
 * 不会连接桌面数据库。历史和模板均不发送给远程服务。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { addedIds, defaults } from "../data/defaults";
import { librarySchema, type Library } from "./prompts";
interface Snapshot {
  revision: number;
  content: string | null;
}
const key = "agent-tips.library.v1";
// 只识别已交付的原始正文。保持目录版本 2，旧客户端也能读取同一份快照。
const previousStyleGuidance =
  "先查看已有页面、公共组件和样式规范，按提供的截图及说明调整。核对缩放、宽窄窗口、长文本、明暗主题、焦点、加载及异常状态。保持无关业务和页面不变，实际运行并说明验证范围。";

/** @returns 已验证的当前版本及数据。解析失败时拒绝加载，避免覆盖损坏的库。 */
export async function loadLibrary() {
  const snapshot: Snapshot = isTauri()
    ? await invoke("load_library")
    : JSON.parse(localStorage.getItem(key) ?? '{"revision":0,"content":null}');
  const data = librarySchema.parse(
    snapshot.content === null ? defaults : JSON.parse(snapshot.content),
  );
  // 旧版仅增量补充新模板，名称或 ID 已存在时尊重用户数据；迁移后的删除不会被恢复。
  if (data.catalogVersion === 1) {
    data.prompts.push(
      ...defaults.prompts.filter(
        (p) =>
          addedIds.has(p.id) &&
          !data.prompts.some((old) => old.id === p.id || old.name === p.name),
      ),
    );
    data.catalogVersion = 2;
  }
  const current = data.prompts.find((p) => p.id === "style");
  const latest = defaults.prompts.find((p) => p.id === "style");
  // 不覆盖改名、另存、导入、留有编辑记录或明确修改过的提示词，也不补回用户删除的条目。
  if (
    latest &&
    current?.body === previousStyleGuidance &&
    current.name === latest.name &&
    current.category === latest.category &&
    !current.source &&
    !data.previousPrompts.some((entry) => entry.prompt.id === current.id)
  )
    current.body = latest.body;
  return { data, revision: snapshot.revision };
}

/**
 * @param revision 调用者读取时的版本，从 0 开始。
 * @param data 需一次性提交的完整快照。
 * @returns 持久化成功后的数据和新版本，校验失败或版本冲突时拒绝写入。
 */
export async function saveLibrary(revision: number, data: Library) {
  const valid = librarySchema.parse(data);
  const content = JSON.stringify(valid);
  let next = revision + 1;
  if (isTauri())
    next = await invoke<number>("save_library", { revision, content });
  else {
    const current = JSON.parse(localStorage.getItem(key) ?? '{"revision":0}');
    if (current.revision !== revision) throw Error("数据已变更，请重新加载");
    localStorage.setItem(key, JSON.stringify({ revision: next, content }));
  }
  return { data: valid, revision: next };
}
