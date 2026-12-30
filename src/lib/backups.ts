/**
 * 本机安全副本的展示数据与恢复前业务校验。路径、双库完整性、创建及清理归原生端，
 * 不允许将此处的名称、路径或检查结果当作文件系统权限。
 * @author ahui
 */
import { z } from "zod";
import { draftImpact } from "./drafts";
import { librarySchema, type Library } from "./prompts";

/** 仅展示受控目录下由应用识别的项目。id 用于再次向原生端请求，name 只用于显示。 */
export interface BackupEntry {
  id: string;
  name: string;
  kind: "manual" | "auto" | "reset" | "restore" | "safety";
  createdAt: number;
  bytes: number;
  /** 文件结构可供预检，不表示内容已通过恢复校验。 */
  valid: boolean;
  protected: boolean;
}

/**
 * 与桌面端 label 采用相同的 Windows 名称规则。长度按 UTF-16 码元计算，
 * 含扩展名的保留设备名也无效。重复名称仍须由原生层在写入前对最新目录复核。
 * @param name 已去掉首尾空白的名称，不能作为路径使用。
 * @returns 可提交时为空字符串，否则给出与输入相关的修复提示。
 */
export function backupNameProblem(name: string): string {
  if (!name) return "请填写备份名称。";
  const stem = name.split(".")[0].trimEnd();
  if (
    name.length > 80 ||
    name.endsWith(".") ||
    /[\p{Cc}\\/:*?"<>|]/u.test(name) ||
    /^(?:CON|AUX|PRN|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/i.test(stem)
  )
    return "名称最多 80 个字符，不能使用非法字符、末尾句点或 Windows 保留名称。";
  return "";
}

/** 选项数值与 IPC 一致，周期单位为小时，存储上限单位为 MiB。 */
export const intervals = [6, 12, 24, 48, 168];
export const counts = [3, 5, 10, 15, 20, 30, 50];
export const capacities = [1, 2, 5, 10, 20].map((gb) => gb * 1024);
const policySchema = z
  .object({
    // 关闭后保留用户选的档位，再次开启从新的时间起算，不能用上次启用时间立即清理。
    enabledAt: z.number().int().positive().safe().nullable(),
    hours: z.number().refine((n) => intervals.includes(n)),
    keep: z.number().refine((n) => counts.includes(n)),
    limitMb: z
      .number()
      .refine((n) => capacities.includes(n))
      .nullable(),
  })
  .strict();
export type BackupPolicy = z.infer<typeof policySchema>;
export const defaultPolicy: BackupPolicy = {
  enabledAt: null,
  hours: 24,
  keep: 10,
  limitMb: null,
};

// 仅在当前设备使用，避免导入个人 JSON 后改变另一台设备的清理方式。
const policyKey = "agent-tips.local-backup.v1";

/** 不可信或不可读取的清理策略一律停用，不推断用户已经授权自动删除。 */
export function loadBackupPolicy() {
  try {
    const raw = localStorage.getItem(policyKey);
    return {
      policy:
        raw === null ? defaultPolicy : policySchema.parse(JSON.parse(raw)),
      error: "",
    };
  } catch {
    return {
      policy: defaultPolicy,
      error: "自动备份设置无法读取，本次未开启。请检查本机存储后重新设置。",
    };
  }
}

/**
 * @param policy 已确认的自动备份策略。恢复默认值时省略以移除偏好，不删除已有备份。
 * @returns 设备保存成功返回 true，失败时保留原设置并由页面说明原因。
 */
export function saveBackupPolicy(policy?: BackupPolicy) {
  try {
    if (!policy) localStorage.removeItem(policyKey);
    else
      localStorage.setItem(
        policyKey,
        JSON.stringify(policySchema.parse(policy)),
      );
    return true;
  } catch {
    return false;
  }
}

// 只记时间、策略和退避阶段，不把原生错误、路径或业务内容写进浏览器存储。
// 0 表示刚完成手动备份，1–3 是有限重试，4 表示等待正常周期。
const scheduleKey = "agent-tips.local-backup.schedule";
const scheduleSchema = z
  .object({
    enabledAt: z.number().int().positive().safe(),
    hours: z.number().int(),
    at: z.number().int().positive().safe(),
    stage: z.number().int().min(0).max(4),
  })
  .strict();
export type BackupSchedule = z.infer<typeof scheduleSchema>;

/** 重启不绕过退避。无效记录不能启用自动备份或改变清理策略，实际到期仍由原生端判断。 */
export function loadSchedule(policy: BackupPolicy) {
  try {
    const raw = localStorage.getItem(scheduleKey);
    if (!raw) return;
    const item = scheduleSchema.parse(JSON.parse(raw));
    if (
      item.enabledAt === policy.enabledAt &&
      item.hours === policy.hours &&
      item.at >= item.enabledAt
    )
      return item;
  } catch {
    // 无法读取时使用正常周期和原生端的上次快照。
  }
}

/** 本机存储不可写时，内存中的节奏继续生效，重启后从原生端再次核对。 */
export function saveSchedule(item?: BackupSchedule) {
  try {
    if (item) localStorage.setItem(scheduleKey, JSON.stringify(item));
    else localStorage.removeItem(scheduleKey);
  } catch {
    // 辅助记录失败不能把已成功的数据库备份报告为失败。
  }
}

// 只保存待核对标记。即使更改周期、暂停调度或手动创建成功，也不代表旧副本已经能清理。
const cleanupKey = "agent-tips.local-backup.cleanup";

/** 设备记录仅用于提示，不得据此推断删除权限或自动启动清理。 */
export function pendingCleanup() {
  try {
    return localStorage.getItem(cleanupKey) === "1";
  } catch {
    return false;
  }
}

/** 存储受限时保留会话提示，列表仍按实际元数据核对限制。 */
export function saveCleanupFlag(pending: boolean) {
  try {
    if (pending) localStorage.setItem(cleanupKey, "1");
    else localStorage.removeItem(cleanupKey);
  } catch {
    // 不将偏好保存失败误报成双库快照失败。
  }
}

/** 列表可发现旧版遗留的超限或异常项目。只作提醒，绝不据此删除文件。 */
export function retentionNotice(entries: BackupEntry[], policy: BackupPolicy) {
  const automatic = entries.filter((e) => e.kind === "auto");
  const rolling = automatic.filter((e) => !e.protected);
  const bytes = rolling.reduce((size, e) => size + e.bytes, 0);
  if (
    policy.enabledAt &&
    (rolling.length > policy.keep ||
      (policy.limitMb && bytes > policy.limitMb * 1024 ** 2))
  )
    return `未保护的自动备份共 ${rolling.length} 份，合计 ${formatBytes(bytes)}，已超出保留限制。最新有效副本会保留。请核对限制或手动处理旧副本。`;
  if (automatic.some((e) => !e.valid))
    return "自动备份存在异常项目。请核对原文件，无法确认的副本不会自动删除。";
  if (rolling.some((e) => e.createdAt > Date.now()))
    return "已保留时间异常的自动备份。请核对系统时间及备份日期。";
  return "";
}

/** 按实际字节统计，保留小型安全副本的可读精度。 */
export function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KiB";
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + " MiB";
  return (bytes / 1024 ** 3).toFixed(2) + " GiB";
}

/**
 * 复用启动校验和草稿恢复的引用规则。组合损坏会中断，历史上被移除的草稿依赖和规则映射
 * 可以在恢复后修复，确认前展示受影响数量。检查完只保留摘要，无需将正文加入查询缓存。
 * @param content 用户所选本机副本中的原始库正文，不是手工导出的个人 JSON。
 * @param current 预检时的本地库与在线开关。省略时仅检查结构和引用。
 * @returns 恢复预览中的本机数据范围、隐私变化和缺失引用提示。
 * @throws 格式、组合或版本校验失败时仅返回通用说明，不显示包含用户内容的解析错误。
 */
export function describeSnapshot(
  content: string,
  current?: {
    data: Library;
    online: { enabled: boolean; autoRefresh: boolean };
    autoRefresh: boolean;
    signedIn: boolean;
  },
) {
  try {
    const data = librarySchema.parse(JSON.parse(content));
    const prompts = new Map(data.prompts.map((p) => [p.id, p]));
    const combos = new Set(data.combos.map((c) => c.id));
    const drafts = data.savedWorkspace
      ? [...data.workspaceDrafts, data.savedWorkspace]
      : data.workspaceDrafts;
    const missing = drafts.filter(
      (d) => draftImpact(d, prompts).missing.size,
    ).length;
    const rules = data.integration.rules.filter((r) =>
      [r.task, r.bug].some((id) => id && !combos.has(id)),
    ).length;
    return {
      changes: current ? privacyChanges(current.data, data, current) : [],
      summary: `${prompts.size} 条提示词 · ${combos.size} 套组合 · ${drafts.length} 份草稿及保存点 · ${data.history.length} 条历史 · ${data.integration.rules.length} 条项目规则`,
      warning: [
        missing ? `${missing} 份草稿缺少模板，只能恢复其中的可用内容。` : "",
        rules ? `${rules} 条项目规则缺少组合，请在恢复后重新指定。` : "",
      ].join(""),
    };
  } catch {
    throw Error(
      "备份中的提示词库格式不兼容或引用异常。请确认软件版本，或选择其他备份。",
    );
  }
}

/**
 * 只比较实际提交的值。个人 JSON 已由 restoredLibrary 合并本机偏好，只有历史开关会变化。
 * 双库预检返回的是禁用禅道账号和密码记忆之后的内容，在线库始终停用，自动刷新偏好在重新启用后生效。
 */
export function privacyChanges(
  before: Library,
  after: Library,
  snapshot?: {
    online: { enabled: boolean; autoRefresh: boolean };
    autoRefresh: boolean;
    signedIn: boolean;
  },
) {
  const changes: string[] = [];
  const flag = (label: string, from: boolean, to: boolean) => {
    if (from !== to)
      changes.push(label + "　" + (to ? "关闭 → 开启" : "开启 → 关闭"));
  };
  flag("保留复制历史", before.remember, after.remember);
  if (snapshot) {
    flag("本机草稿保存", before.persistDrafts, after.persistDrafts);
    flag("在线提示词库", snapshot.online.enabled, false);
    flag(
      "自动刷新（重新启用在线库后）",
      snapshot.online.autoRefresh,
      snapshot.autoRefresh,
    );
    const prev = before.integration,
      next = after.integration;
    flag("禅道连接", prev.enabled, next.enabled);
    flag("禅道记住账号和密码", prev.remember, next.remember);
    flag("禅道复用待办列表", prev.cache, next.cache);
    if (prev.server !== next.server)
      changes.push("禅道站点将更换，请在连接前核对地址。");
    if (snapshot.signedIn) changes.push("当前禅道账号将退出登录。");
    if (
      !before.persistDrafts &&
      after.persistDrafts &&
      (after.workspaceDrafts.length || after.savedWorkspace)
    )
      changes.push("为保留恢复的草稿，草稿保存将持续开启，可在设置中关闭。");
  }
  return changes;
}
