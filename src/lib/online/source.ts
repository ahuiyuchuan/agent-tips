/**
 * 来源表单的本地地址检查、Git 文件页建议和接入说明。这里不会访问网络、读取凭据或探测企业主机。
 * 浏览器和原生端分别用标准 URL 解析，HTTP 域名的最终解析和实际连接地址限制始终由原生端执行。
 * @author ahui
 */
import type { OnlineLibrary, Source } from "../../hooks/useOnlinePrompts";
import { credentialMarker } from "../privacy";

/** 显示名称也用于接入说明，持久化枚举及旧来源的认证语义保持不变。 */
export const authOptions = [
  ["none", "无需认证"],
  ["bearer", "GitHub / Bearer"],
  ["gitlab", "GitLab 私有令牌"],
  ["token", "Gitea / Forgejo Token"],
] as const;

const controls = /[\u0000-\u001f\u007f-\u009f]/u;
const publicHttp = "公网来源需要使用 HTTPS，请更换安全的目录地址。";

/**
 * 去重时只展开无保留 ASCII 转义。%2F 与 / 对 Git 文件接口可能含义不同，不能把路径整体解码。
 * @param href 标准 URL 序列化后的完整地址，保留大小写敏感的路径、ref 或 sha。
 * @returns 仅供比较的地址键，实际请求仍使用原 URL。
 */
export function sourceUrlKey(href: string) {
  return href.replace(/%[\da-f]{2}/gi, (escaped) => {
    const character = String.fromCharCode(parseInt(escaped.slice(1), 16));
    return /^[a-z0-9._~-]$/i.test(character)
      ? character
      : escaped.toUpperCase();
  });
}

/** 标准 URL 已展开八进制、单整数 IPv4，并将 IPv4 映射 IPv6 序列化为两段十六进制。 */
function forbiddenHttpHost(host: string) {
  const name = host.replace(/\.+$/, "");
  if (!name) return true;
  if (/(^|\.)(github\.com|githubusercontent\.com|github\.io)$/.test(name))
    return true;
  const mapped = name.match(/^\[::ffff:([\da-f]+):([\da-f]+)\]$/);
  let address = name;
  if (mapped)
    address = mapped
      .slice(1)
      .flatMap((hex) => {
        const pair = parseInt(hex, 16);
        return [pair >> 8, pair & 255];
      })
      .join(".");
  else if (name.startsWith("["))
    return (
      name === "[fd00:ec2::254]" ||
      (name !== "[::1]" && !/^\[f[cd][\da-f]{2}:/.test(name))
    );
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(address)) return false;
  const [a, b] = address.split(".").map(Number);
  return !(
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31)
  );
}

/**
 * 表单只对完整的明显风险即时提示；普通的半截地址在提交时再报错。
 * @param value 目录、仓库主页或反馈地址输入框当前值，可能为空。
 * @returns 规范地址，或已脱敏的就地提示。urgent 表示存在明确安全风险。
 */
export function readSourceAddress(value: string): {
  url?: URL;
  error?: string;
  urgent?: boolean;
} {
  const invalid = { error: "请输入完整的目录文件地址。" };
  const raw = value.trim();
  if (!raw) return invalid;
  const unsafe = {
    error: "请移除地址中的登录信息、令牌、片段和异常字符。",
    urgent: true,
  };
  if (
    controls.test(value) ||
    /[#\\]/.test(raw) ||
    /^https?:\/\/[^/?#]*@/i.test(raw)
  )
    return unsafe;
  if (!/^https?:\/\/[^/?#\s]/i.test(raw)) {
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw) && !/^https?:/i.test(raw))
      return { error: "请填写 HTTPS 或可信内网 HTTP 地址。", urgent: true };
    return invalid;
  }
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.hash) return unsafe;
    if (url.href.length > 2048)
      return { error: "地址编码后不能超过 2048 个字符。" };
    if (url.port === "0") return { error: "请使用 1 至 65535 之间的端口。" };
    if (url.protocol === "http:" && forbiddenHttpHost(url.hostname))
      // 标准解析会把刚输入的“192”视为完整十进制地址，待写完主机或路径后才提示风险。
      return {
        error: publicHttp,
        urgent: !/^http:\/\/\d+(?:\.\d*){0,2}$/i.test(raw),
      };
    if (raw.includes("?")) {
      const query = [...url.searchParams];
      if (
        query.length !== 1 ||
        !["ref", "sha"].includes(query[0][0]) ||
        !query[0][1].trim() ||
        url.search.includes("&")
      )
        return {
          error: "仅支持一个非空的 ref 或 sha 参数，请移除其他参数和凭据。",
          urgent:
            /[?&](?:access_token|token|key|auth|signature|password)=/i.test(
              raw,
            ),
        };
    }
    try {
      const decoded = decodeURIComponent(raw);
      if (controls.test(decoded) || decoded.includes("\\")) return unsafe;
      // 检查编码后的路径或 ref，不能把常见平台令牌连同读取地址一起推荐或分享。
      if (
        /(?:github_pat_|gh[pousr]_|glpat-|(?:token|authorization|password)=)/i.test(
          decoded,
        )
      )
        return unsafe;
    } catch {
      return { error: "地址编码不正确，请检查百分号及其后的字符。" };
    }
    return { url };
  } catch {
    return invalid;
  }
}

interface GitHint {
  /** 文件页确定，分支或根路径无法可靠推断时仅展示获取地址的帮助。 */
  browsing?: boolean;
  platform?: "GitHub" | "GitLab" | "Gitea / Forgejo";
  suggestedUrl?: string;
  repo?: string;
}

/**
 * 只处理已验证的标准文件页。私有部署不跨站；GitLab 多级组和部署子路径无法离线区分，
 * Gitea/Forgejo 则可由 src/branch 前两段准确识别命名空间，保留之前的部署路径。
 * @param url 通过本地检查的地址。已有读取地址不产生替换操作。
 * @returns 平台和仓库提示；仅可靠转换时附带待用户点击采用的地址。
 */
export function sourceGitHint(url: URL): GitHint {
  const segments = url.pathname.slice(1).split("/");
  const parts = segments.map((part) => decodeURIComponent(part));
  const { hostname, origin, pathname } = url;
  const gitHub = hostname === "github.com" && !url.port;
  if (
    hostname === "api.github.com" &&
    parts[0] === "repos" &&
    parts[3] === "contents"
  )
    return { platform: "GitHub", repo: parts[2] };
  if (hostname === "raw.githubusercontent.com")
    return { platform: "GitHub", repo: parts[1] };
  const api = pathname.match(
    /\/api\/(v[13])\/repos\/[^/]+\/([^/]+)\/(raw|contents)\//,
  );
  if (api)
    return {
      platform: api[1] === "v1" ? "Gitea / Forgejo" : "GitHub",
      repo: decodeURIComponent(api[2]),
    };
  const project = pathname.match(
    /\/api\/v4\/projects\/([^/]+)\/repository\/files\//,
  );
  if (project) {
    const slug = decodeURIComponent(project[1]);
    return {
      platform: "GitLab",
      repo: slug.includes("/") ? slug.split("/").pop() : undefined,
    };
  }
  const rawPage = segments.findIndex(
    (part, index) =>
      part === "raw" &&
      (segments[index - 1] === "-" ||
        ["branch", "tag", "commit"].includes(segments[index + 1])),
  );
  if (rawPage >= 2 && !gitHub && !segments.includes("blob")) {
    const gitlab = segments[rawPage - 1] === "-";
    return {
      platform: gitlab ? "GitLab" : "Gitea / Forgejo",
      repo: parts[rawPage - (gitlab ? 2 : 1)],
    };
  }
  const lab = segments.findIndex(
    (s, i) => s === "-" && segments[i + 1] === "blob",
  );
  const forge = segments.findIndex(
    (s, i) =>
      s === "src" && ["branch", "tag", "commit"].includes(segments[i + 1]),
  );
  const githubFile = gitHub && segments[2] === "blob";
  if (!githubFile && lab < 2 && forge < 2) {
    if (segments[2] === "blob") return { browsing: true };
    if (gitHub || hostname === "gitlab.com")
      return {
        platform: gitHub ? "GitHub" : "GitLab",
        repo: gitHub ? parts[1] : parts.at(-1),
      };
    // 常见独立仓库首页只给名称建议，绝不依据相似域名或后缀推断读取接口。
    if (parts.length === 2 && /(?:[-_]prompts|\.git)$/i.test(parts[1]))
      return { repo: parts[1].replace(/\.git$/i, "") };
    return {};
  }
  // 不能用主机名里含 gitlab/github 判断平台，也不把一个平台的正文路径当作另一个平台的文件页。
  const ambiguous = { browsing: true };
  if (
    url.search ||
    (url.port && hostname === "github.com") ||
    segments.some((s) => !s) ||
    (lab >= 2 && forge >= 2) ||
    (githubFile && (lab >= 2 || forge >= 2)) ||
    (gitHub && !githubFile) ||
    (hostname === "gitlab.com" && lab < 2)
  )
    return ambiguous;
  const marker = githubFile ? 2 : lab >= 2 ? lab : forge;
  const branch = marker + (githubFile ? 1 : 2);
  const ref = parts[branch];
  const file = parts.slice(branch + 1);
  const platform = githubFile
    ? "GitHub"
    : lab >= 2
      ? "GitLab"
      : "Gitea / Forgejo";
  const hint: GitHint = { browsing: true, platform, repo: parts[marker - 1] };
  // 普通分支名后出现多个路径段时无法判断哪些属于分支名，保留常见主分支、
  // 完整提交、明确编码的斜线分支和根目录单文件；不把 feature/team 猜成 feature。
  if (
    !ref ||
    !file.length ||
    file.some((part) => part.includes("/")) ||
    parts.slice(0, marker).some((part) => part.includes("/")) ||
    (file.length > 1 &&
      !/^(?:main|master|[\da-f]{40})$/i.test(ref) &&
      !ref.includes("/")) ||
    ref.split("/").some((part) => !part || part === "." || part === "..") ||
    /\s|[~^:?*\[]/.test(ref) ||
    (lab > 2 && hostname !== "gitlab.com") ||
    (forge >= 2 &&
      segments[forge + 1] === "commit" &&
      !/^[\da-f]{40}$/i.test(ref))
  )
    return hint;
  const repo = segments.slice(0, marker);
  let target: string;
  if (githubFile)
    target =
      "https://api.github.com/repos/" +
      repo.join("/") +
      "/contents/" +
      segments.slice(branch + 1).join("/");
  else if (lab >= 2)
    target =
      origin +
      "/api/v4/projects/" +
      encodeURIComponent(parts.slice(0, marker).join("/")) +
      "/repository/files/" +
      encodeURIComponent(file.join("/")) +
      "/raw";
  else {
    const root = repo.slice(0, -2).join("/");
    target =
      origin +
      (root ? "/" + root : "") +
      "/api/v1/repos/" +
      repo.slice(-2).join("/") +
      "/raw/" +
      segments.slice(branch + 1).join("/");
  }
  const converted = readSourceAddress(
    target + "?ref=" + encodeURIComponent(ref),
  );
  return { ...hint, suggestedUrl: converted.url?.href };
}

/**
 * 地址和认证共用一条说明。文件页纠正优先于平台说明，HTTP 与安全错误由表单直接呈现。
 * @param hint 本地识别结果，地址不完整或输入法正在组词时可为空。
 * @param auth 当前选中的认证方式，不读取或推断凭据。
 * @returns 与当前填写状态匹配的短提示。
 */
export function sourceGuidance(
  hint: GitHint | undefined,
  auth: Source["auth"],
) {
  if (hint?.browsing)
    return hint.suggestedUrl
      ? "检测到 " + hint.platform + " 文件浏览地址，可转换为目录读取地址。"
      : "这可能是 Git 文件浏览页面，请使用文件读取地址。";
  switch (hint?.platform) {
    case "GitHub":
      return auth === "bearer"
        ? "GitHub 令牌仅需目标仓库的内容读取权限。"
        : "私有仓库请选择 GitHub / Bearer，使用可读取仓库内容的令牌。";
    case "GitLab":
      return auth === "gitlab"
        ? "请确认项目路径、文件路径和分支，使用仓库只读令牌。"
        : "私有仓库可使用具有仓库读取权限的 GitLab 访问令牌。";
    case "Gitea / Forgejo":
      return auth === "token"
        ? "仅为目标仓库授予读取权限。"
        : "私有仓库请选择 Gitea / Forgejo Token，仅授予仓库读取权限。";
    default:
      return "填写能够直接返回 catalog.json 内容的地址。";
  }
}

/**
 * 仅为未手动编辑的新名称建议可辨认的仓库名或主机名。拒绝技术路径名、超长和同名。
 * @param url 通过检查的目录或文件页。
 * @param sources 本机已保存的全部来源，包含官方。
 * @returns 可填入的名称，空字符串表示需要用户自行指定。
 */
export function sourceNameSuggestion(url: URL, sources: Source[]) {
  const repo = sourceGitHint(url).repo;
  const valid = (value: string) =>
    value.length <= 40 &&
    value === value.trim() &&
    !controls.test(value) &&
    !/^(?:api|raw|contents|catalog\.json|prompts\.json)$/i.test(value) &&
    !sources.some((s) => s.name.toLowerCase() === value.toLowerCase());
  if (repo && !repo.includes("/") && valid(repo)) return repo;
  return valid(url.hostname) ? url.hostname : "";
}

/**
 * 按客户端已筛出的有效成员显示测试结果，目录发布日期与本机检查时间分别展示。
 * @param summary 本次测试的可见数量，skipped 包括不兼容组合。
 * @returns 一条可读的摘要。日期由表单另行展示。
 */
export function describeConnection({
  prompts,
  combinations,
  skipped,
}: Awaited<ReturnType<OnlineLibrary["testSource"]>>) {
  const total = prompts + combinations;
  if (skipped)
    return total
      ? "连接成功，当前有 " +
          total +
          " 项可用，另有 " +
          skipped +
          " 项需要更新软件后使用。"
      : "当前目录的 " + skipped + " 项内容均需更新软件后才能使用。";
  if (!total) return "连接成功，当前目录暂无可用内容。";
  return (
    "连接成功，包含 " +
    [prompts && prompts + " 条提示词", combinations && combinations + " 套组合"]
      .filter(Boolean)
      .join("和 ") +
    "。"
  );
}

/**
 * 用白名单字段拼装预览和最终复制的同一份纯文本。不读取凭据，不进入提示词历史和使用统计。
 * @param source 已保存的自定义来源。仅允许输出名称、读取地址和认证显示名称。
 * @returns 可复制文本，或在来源无效、未确认、疑似含个人凭据时返回空字符串。
 */
export function sourceInstructions(source: Source) {
  const { name, auth } = source;
  const { url } = readSourceAddress(source.url);
  const label = authOptions.find(([key]) => key === auth)?.[1];
  if (
    !source.id ||
    source.id === "official" ||
    !url ||
    !name.trim() ||
    !label ||
    controls.test(name)
  )
    return "";
  const http = url.protocol === "http:";
  if (http && (auth !== "none" || source.httpConfirmedUrl !== url.href))
    return "";
  if (
    credentialMarker.test(name) ||
    credentialMarker.test(decodeURIComponent(url.href))
  )
    return "";
  return [
    "Agent Tips 在线提示词库接入说明",
    "",
    "来源名称：" + name,
    "目录地址：",
    url.href,
    "认证方式：" + label,
    "",
    "1. 打开 Agent Tips，进入「提示词库 → 管理来源 → 添加来源」。",
    "2. 粘贴上面的目录地址，再核对来源名称。",
    "3. 选择「" +
      label +
      "」。" +
      (auth === "none" ? "" : "使用本人申请的只读访问令牌。"),
    "4. 点击「测试连接」，成功后点击「保存并选择」。",
    "",
    ...(http ? ["仅限可信内网使用。HTTP 连接未加密，不能携带令牌。"] : []),
    "请仅与可信成员共享，勿在群聊中发送个人访问令牌。",
  ].join("\n");
}
