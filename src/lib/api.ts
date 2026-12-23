/**
 * 桌面端通过 Tauri IPC 读写 SQLite。纯浏览器调试使用独立本地存储，
 * 不会连接桌面数据库。历史和模板均不发送给远程服务。
 * @author ahui
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { addedIds, defaults } from "../data/defaults";
import { librarySchema, type Library } from "./prompts";
import { checkedSession, type ResetKind, type ResetSession } from "./reset";
interface Snapshot {
  revision: number;
  content: string | null;
}
const key = "agent-tips.library.v1";
/** @returns 已验证的当前版本及数据。解析失败时拒绝加载，避免覆盖损坏的库。 */
export async function loadLibrary() {
  const snapshot: Snapshot = isTauri()
    ? await invoke("load_library")
    : JSON.parse(localStorage.getItem(key) ?? '{"revision":0,"content":null}');
  // 业务结构和内置内容代次分别校验。revision 只用于并发写保护，即使很大也不表示版本过新。
  let input;
  try {
    input = snapshot.content === null ? defaults : JSON.parse(snapshot.content);
  } catch {
    throw "invalid";
  }
  if (input?.version > 1 || input?.catalogVersion > 3) throw "future";
  const verified = librarySchema.safeParse(input);
  if (!verified.success || (input.catalogVersion === 3 && !input.organization))
    throw "invalid";
  const data = verified.data;
  // 旧版仅增量补充新模板，名称或 ID 已存在时尊重用户数据；迁移后的删除不会被恢复。
  if (data.catalogVersion === 1) {
    data.prompts.push(
      ...defaults.prompts.filter(
        (p) =>
          addedIds.has(p.id) &&
          !data.prompts.some((old) => old.id === p.id || old.name === p.name),
      ),
    );
    // 增补项也要通过配置迁移，避免阶段和分类丢失。
  }
  // 精简只影响空数据库，已有内容不凭名称或旧正文自动替换。
  return {
    data:
      data.catalogVersion === 3
        ? data
        : librarySchema.parse({
            ...data,
            catalogVersion: 3,
            organization: {
              ...data.organization,
              stages: data.organization.stages.map((s) =>
                s.role &&
                !s.promptId &&
                data.prompts.some((p) => p.id === s.role)
                  ? { ...s, promptId: s.role }
                  : s,
              ),
            },
          }),
    revision: snapshot.revision,
  };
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

/**
 * 自动备份与普通分享包分离。桌面端由同一次 IPC 在互斥区内备份并按版本重置两库。
 * @param revision 读取本机库时的非负版本号。
 * @param current 尚未恢复的原始快照，包含用户保存的内容，排除工作台的临时模板。
 * @param next 按用户确认范围准备的完整快照。
 * @param kind 恢复范围，决定在线配置和缓存是否参与重置。
 * @param session 当前工作台与视图偏好，包含未持久化草稿。
 * @returns 已落盘的数据、新版本及自动备份位置。浏览器调试返回独立本地存储键。
 * @throws 结构校验失败、版本冲突、无法备份或写入失败时拒绝恢复。
 */
export async function resetLibrary(
  revision: number,
  current: Library,
  next: Library,
  kind: ResetKind,
  session: ResetSession,
) {
  const data = librarySchema.parse(next);
  const before = JSON.stringify(librarySchema.parse(current));
  const content = JSON.stringify(data);
  const checked = checkedSession(session);
  if (isTauri()) {
    const receipt = await invoke<{ revision: number; backupPath: string }>(
      "reset_library",
      {
        revision,
        before,
        content,
        kind,
        session: checked,
      },
    );
    return { data, ...receipt };
  }

  // 浏览器仅用于调试。先独立写入并回读备份，再覆盖当前快照，存储配额不足时保留原数据。
  const readRevision = () =>
    JSON.parse(localStorage.getItem(key) ?? '{"revision":0}').revision;
  if (readRevision() !== revision)
    throw Error("提示词库已变化，请重新加载后再试");
  const backupPath = "agent-tips.reset." + crypto.randomUUID();
  const backup = JSON.stringify({
    revision,
    content: before,
    session: checked,
  });
  try {
    localStorage.setItem(backupPath, backup);
    if (localStorage.getItem(backupPath) !== backup) throw Error();
  } catch {
    throw Error(
      "无法创建或校验本机备份，已取消恢复。请检查浏览器存储空间和权限。",
    );
  }
  if (readRevision() !== revision)
    throw Error("提示词库已变化，请重新加载后再试");
  localStorage.setItem(
    key,
    JSON.stringify({ revision: revision + 1, content }),
  );
  return { data, revision: revision + 1, backupPath };
}
