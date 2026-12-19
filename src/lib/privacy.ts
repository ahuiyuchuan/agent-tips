/**
 * 仅检查即将显示的文字，不读取文件、解析站点或保存命中内容。规则用于减少误展示，
 * 无法判断任意业务文字是否保密，不能替代分享前的人工核对或来源地址校验。
 * @author ahui
 */

/** 分享预览和悬浮摘要使用相同的内网地址、账号及认证信息识别规则。 */
export const internalAddress =
  /\b(?:localhost|127\.0\.0\.1|10\.\d+\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|\\\\[^\\\n]+\\/i;
export const accountInfo =
  /(?:账号|密码|token|password|api[_-]?key|secret|authorization)\s*[:=：]|Bearer\s+\S+|https?:\/\/[^/\s]+@/i;

/** 接入说明原有的平台令牌及混淆字符检查。不得将命中片段回显到提示、通知或日志。 */
export const credentialMarker =
  /(?:bearer|basic|token)\s+\S+|(?:api[-_]?key|授权|令牌|密码|secret|token|pass(?:word)?|authorization)\s*[:=/：]|(?:gh[pousr]_|github_pat_|glpat-|gitea_|sk-)[a-z0-9_-]{6,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|[\u2028-\u202e\u2066-\u2069]/iu;

/**
 * 鼠标或键盘经过时不应自动展开敏感摘要。整条替换以避免截断后留下部分参数。
 * @param text 当前动作名称、标题或模板摘要。普通说明及无参数的公开链接按原样保留。
 * @returns 仅用于浮层及禁用说明的纯文本，不改变原记录、复制结果和分享内容。
 */
export function previewText(text: string) {
  return internalAddress.test(text) ||
    accountInfo.test(text) ||
    credentialMarker.test(text) ||
    /(?:用户名|账户|密钥|user(?:name)?)\s*[:=：]|https?:\/\/[^\s?]+\?[^\s]|(?:^|[^a-z])[a-z]:[\\/]|\/(?:home|users)\/|file:\/\//i.test(
      text,
    )
    ? "内容可能包含敏感信息，已隐藏预览"
    : text;
}
