/**
 * 来源错误只接受服务层定义的分类。服务端响应体、凭据、堆栈及地址均不属于用户提示。
 * @author ahui
 */
const kinds = new Set([
  "AUTH",
  "DENIED",
  "NOT_FOUND",
  "NETWORK",
  "DNS",
  "RATE",
  "HTTP",
  "URL",
  "NAME",
  "TOKEN",
  "HOME",
  "FEEDBACK",
  "AUTH_MODE",
  "VERSION",
  "FORMAT",
  "SIZE",
  "REDIRECT",
  "CERT",
  "STALE",
  "LOCAL",
]);

/**
 * @param error 原生层的固定中文错误，或本地目录校验产生的异常。
 * @returns 供表单定位及恢复按钮使用的稳定类型和脱敏提示，未知异常不透传调试详情。
 */
export function onlineError(error: unknown) {
  const fallback = {
    kind: "LOCAL",
    message: "操作失败，请检查本机存储、凭据或稍后重试。",
  };
  if (typeof error !== "string" && !(error instanceof Error)) return fallback;
  const raw = typeof error === "string" ? error : error.message;
  const tag = /^([A-Z_]+):\s*/.exec(raw);
  if (tag && !kinds.has(tag[1])) return fallback;
  const kind = tag?.[1] ?? "LOCAL";
  const message = raw.slice(tag?.[0].length ?? 0);
  // 旧版配置与凭据错误没有前缀。只保留短中文业务提示，拒绝路径、网址、原始 JSON 和多行堆栈。
  if (
    !/[\u4e00-\u9fff]/u.test(message) ||
    message.length > 240 ||
    /[\r\n{}<>\\]|:\/\/|authorization|private-token|bearer\s+\S{8}|sqlite|stack trace/i.test(
      message,
    )
  )
    return { ...fallback, kind };
  return { kind, message };
}
