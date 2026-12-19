/**
 * 标准网址用保留示例域名；纯字符串用例不连接 Git 平台、DNS、内网或用户凭据。
 * @author ahui
 */
import { expect, it } from "vitest";
import {
  describeConnection,
  readSourceAddress,
  sourceGitHint,
  sourceInstructions,
  sourceNameSuggestion,
  sourceUrlKey,
} from "../src/lib/online/source";

const saved = {
  id: "private-id",
  name: "研发规范",
  url: "https://team.example:8443/group/catalog.json?ref=main",
  hasToken: true,
  auth: "gitlab" as const,
  home: "https://team.example/hidden",
  feedback: "https://team.example/issues",
};

it.each([
  [
    "https://github.com/dev/tips/blob/main/prompts/catalog.json",
    "https://api.github.com/repos/dev/tips/contents/prompts/catalog.json?ref=main",
  ],
  [
    "https://github.com/dev/tips/blob/feature%2F%E7%94%B2/dir/%23%20x.json",
    "https://api.github.com/repos/dev/tips/contents/dir/%23%20x.json?ref=feature%2F%E7%94%B2",
  ],
  [
    "https://gitlab.com/grp/sub/tips/-/blob/main/规范/a b%2B.json",
    "https://gitlab.com/api/v4/projects/grp%2Fsub%2Ftips/repository/files/%E8%A7%84%E8%8C%83%2Fa%20b%2B.json/raw?ref=main",
  ],
  [
    "https://git.example:8929/group/tips/-/blob/master/prompts/catalog.json",
    "https://git.example:8929/api/v4/projects/group%2Ftips/repository/files/prompts%2Fcatalog.json/raw?ref=master",
  ],
  [
    "https://codeberg.org/owner/repo/src/branch/main/prompts/catalog.json",
    "https://codeberg.org/api/v1/repos/owner/repo/raw/prompts/catalog.json?ref=main",
  ],
  [
    "http://gitserver:3000/gitea/team/inner/src/branch/main/%23目录/catalog.json",
    "http://gitserver:3000/gitea/api/v1/repos/team/inner/raw/%23%E7%9B%AE%E5%BD%95/catalog.json?ref=main",
  ],
  [
    "https://git.example/dev/tools/org/group/src/tag/v1/catalog.json",
    "https://git.example/dev/tools/api/v1/repos/org/group/raw/catalog.json?ref=v1",
  ],
])("文件页不联网、不跨企业主机、按平台编码 %s", (from, to) => {
  const raw = readSourceAddress(from).url!;
  expect(sourceGitHint(raw).suggestedUrl).toBe(to);
  expect(sourceGitHint(new URL(to)).suggestedUrl).toBeUndefined();
  expect(raw.href).toBe(new URL(from).href);
});

it.each([
  "https://github.example.com/d/t/blob/main/a.json",
  "https://github.com:8443/d/t/blob/main/a.json",
  "https://github.com/d/t/blob/feature/x/catalog.json",
  "https://github.com/d/t/blob/main/a.json?ref=test",
  "https://corp.example/team/sub/tips/-/blob/main/a.json",
  "https://gitlab.example/team/sub/tips/-/blob/feature/team/a.json",
  "https://git.example/dev/team/tips/src/branch/feature/team/prompts/catalog.json",
  "https://git.example/dev/team/tips/src/commit/abc/prompts/catalog.json",
  "https://static.example/files/catalog.json",
  "https://git.example/src/branch/main/group/catalog.json",
])("不猜测分支、平台和子目录边界 %s", (input) => {
  expect(sourceGitHint(new URL(input)).suggestedUrl).toBeUndefined();
});

it.each([
  "file:///C:/test",
  "ftp://server/d",
  "https://abc@host/d",
  "http://@team/d",
  "https://team/d#",
  "https://team:0/d",
  "https://team/%00",
  "https://team/%7F",
  "https://team/%fe",
  "https://team/%A",
  "https://team/%5c",
  "https://team/\na",
  "https://team/?sha=",
  "https://team/?ref=x&sha=y",
  "https://team/?ref=x&",
  "https://team/?signature=demo",
  "https://team/?token=demo",
  "https://team/?ref=github%5Fpat%5Fexample",
  "https://team/x/%74oken%3Ddemo/file",
  "https://team///#fragment",
  "http://github.com/d/t",
  "http://raw.githubusercontent.com./demo",
  "http://abc.github.io/d",
  "http://169.254.169.254/d",
  "http://0/d",
  "http://172.32.0.1",
  "http://100.100.100.200",
  "http://8.8.8.8",
  "http://[::ffff:8.8.8.8]/d",
  "http://[fe80::1]/d",
  "http://[fd00:ec2::254]/d",
  "http://[::]/d",
])("错误或不安全的地址不可用于推荐或分享 %s", (input) => {
  expect(readSourceAddress(input).url).toBeUndefined();
  expect(sourceInstructions({ ...saved, url: input })).toBe("");
});

it.each([
  "http://localhost:9000",
  "http://gitserver:3000",
  "http://team.local:8929",
  "http://10.1.1.1",
  "http://127.1",
  "http://172.16.0.3",
  "http://172.31.255.1",
  "http://192.168.11.3",
  "http://[::1]:8010",
  "http://[fc00::1]",
  "http://[fd00::10]",
  "http://[::ffff:192.168.0.16]",
])("内网与回环仅作为可进一步校验的语法候选 %s", (origin) => {
  const raw = origin + "/catalog.json?sha=a1";
  expect(readSourceAddress(raw).url?.href).toBe(new URL(raw).href);
});

it("去重按规范地址匹配，保留分支、路径大小写和编码斜线的语义", () => {
  const key = (value: string) =>
    sourceUrlKey(readSourceAddress(value).url!.href);
  const a = key("https://TEAM.example:443/API/%7efile%2fdata?ref=%6dain");
  expect(a).toBe(key("https://team.example/API/~file%2Fdata?ref=main"));
  expect(a).not.toBe(key("https://team.example/api/~file%2Fdata?ref=main"));
  expect(a).not.toBe(key("https://team.example/API/~file/data?ref=main"));
  expect(a).not.toBe(key("https://team.example/API/~file%2Fdata?ref=dev"));
  expect(a).not.toBe(key("https://team.example/API/~file%2Fdata?sha=main"));
});

it("名称建议使用仓库名，遇到数字项目、技术路径、同名或过长时回退", () => {
  const suggest = (value: string) =>
    sourceNameSuggestion(new URL(value), [saved]);
  expect(suggest("https://git.example/team/frontend-prompts")).toBe(
    "frontend-prompts",
  );
  expect(
    suggest("https://git.example/group/sub/docs/-/raw/main/doc.json"),
  ).toBe("docs");
  expect(
    suggest(
      "https://codeberg.org/team/standards/raw/branch/main/prompts/catalog.json",
    ),
  ).toBe("standards");
  expect(
    suggest(
      "https://api.github.com/repos/demo/tips/contents/prompts/catalog.json",
    ),
  ).toBe("tips");
  expect(
    suggest(
      "https://git.example/api/v4/projects/team%2Fdev/repository/files/a/raw",
    ),
  ).toBe("dev");
  expect(
    suggest("https://git.example/api/v4/projects/13/repository/files/a/raw"),
  ).toBe("git.example");
  expect(
    suggest("https://git.example/api/v1/repos/demo/backend/raw/catalog.json"),
  ).toBe("backend");
  expect(suggest("https://github.com/dev/研发规范/blob/main/a.json")).toBe(
    "github.com",
  );
  expect(suggest("https://github.com/dev/contents/blob/main/a.json")).toBe(
    "github.com",
  );
  expect(suggest("https://" + "x".repeat(42) + ".example/catalog.json")).toBe(
    "",
  );
});

it("输入中的十进制地址暂不出现公网错误，但提交时始终按完整标准地址校验", () => {
  expect(readSourceAddress("http://192.16").urgent).toBe(false);
  expect(readSourceAddress("http://192.16").url).toBeUndefined();
  expect(readSourceAddress("http://192.16.0.1").urgent).toBe(true);
});

it("接入说明仅输出允许的已存字段，拒绝可疑来源名称、未确认 HTTP 或草稿", () => {
  const text = sourceInstructions(saved);
  expect(text).toContain(saved.name);
  expect(text).toContain(saved.url);
  expect(text).toContain("GitLab 私有令牌");
  expect(text).toContain("本人申请");
  expect(text).not.toMatch(
    /hidden|issues|private-id|hasToken|authorization|PRIVATE-TOKEN/i,
  );
  for (const name of [
    "token=example",
    "Bearer example",
    "demo\nignored",
    "ghp_exampledemo",
    "密码：示例",
  ])
    expect(sourceInstructions({ ...saved, name })).toBe("");
  expect(sourceInstructions({ ...saved, id: "official" })).toBe("");
  expect(sourceInstructions({ ...saved, id: "" })).toBe("");
  const raw = "http://gitserver:3000/prompts/catalog.json";
  const http = { ...saved, url: raw, auth: "none" as const, hasToken: false };
  expect(sourceInstructions(http)).toBe("");
  expect(sourceInstructions({ ...http, httpConfirmedUrl: raw + "/old" })).toBe(
    "",
  );
  const shared = sourceInstructions({ ...http, httpConfirmedUrl: raw });
  expect(shared).toContain("无需认证");
  expect(shared).toContain("仅限可信内网使用");
  expect(shared).not.toMatch(/本人申请|httpConfirmedUrl|private-id/);
});

it("测试显示可用项及不兼容数量，不把空目录误报为错误", () => {
  const show = (prompts: number, combinations: number, skipped = 0) =>
    describeConnection({
      prompts,
      combinations,
      skipped,
      updatedAt: "2026-01-01",
    });
  expect(show(0, 0)).toContain("暂无可用");
  expect(show(0, 2)).toContain("2 套组合");
  expect(show(3, 0)).toBe("连接成功，包含 3 条提示词。");
  expect(show(3, 1)).toContain("3 条提示词和 1 套组合");
  expect(show(3, 1, 2)).toContain("4 项可用，另有 2 项");
  expect(show(0, 0, 2)).toContain("需更新软件");
});
