/** 仅供隔离布局验证的模拟 IPC 样例，不访问网络。@author ahui */
import { mockIPC } from "@tauri-apps/api/mocks";
import { defaults } from "../src/data/defaults";
Object.assign(globalThis, { isTauri: true });
// HTTP 样例只切换模拟配置，用于核对已授权恢复、未连接和风险提示的布局。
const scenario = new URLSearchParams(location.search);
const server = scenario.has("http")
  ? "http://example.invalid:83/zentao"
  : "https://example.invalid";
const data = {
  ...defaults,
  theme: "light",
  remember: false,
  integration: {
    ...defaults.integration,
    enabled: true,
    remember: true,
    server,
    // 覆盖默认组合、资料字段和行尾操作同时存在时的列宽，避免空列表掩盖窄栏标题换行。
    rules: [
      {
        match: "模拟工程",
        name: "布局检查",
        enabled: true,
        exact: true,
        task: "",
        bug: "",
        materials: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            name: "工程说明",
            variable: "资料",
            value: "https://example.invalid/manual",
          },
        ],
      },
    ],
  },
};
let revision = 1,
  content = JSON.stringify(data);
const rows = (kind: string, n: number) =>
  Array.from({ length: n }, (_, idx) => ({
    id: n - idx,
    title:
      idx === 0
        ? "【布局样例】中文{{字段}} $& 验证长标题与截断 · ".repeat(9)
        : idx === 2
          ? "LongTicketTitleWithoutSpaces".repeat(12)
          : "合成记录 " + (n - idx),
    status: kind === "task" ? "doing" : "active",
    priority: "1",
    project: "项目名称".repeat(12),
    execution: "组件测试",
    product: "示例",
    deadline: "2026-12-16",
    link: server + "/" + kind + "-view-" + (n - idx) + ".html",
  }));
mockIPC(
  (cmd, args: any) => {
    if (cmd === "desktop_zoom") return;
    if (cmd === "set_double_shift") return;
    if (cmd === "auto_launch") return "moved";
    if (cmd === "tray_preference") return false;
    if (cmd === "check_update")
      return {
        version: "1.2.3",
        tag: "v1.2.3",
        published: "2026-01-01",
        newer: true,
        notes: "- 布局测试条目".repeat(15),
      };
    if (cmd === "backup_locations") {
      const path = "C:\\模拟目录\\" + "多层长路径\\".repeat(12);
      return { data: path, backups: path + "backups" };
    }
    if (cmd === "backup_list")
      return Array.from({ length: 13 }, (_, i) => ({
        name: "模拟项目发布前备份".repeat(8) + i,
        id: String(i),
        kind: i && i !== 12 ? "manual" : "auto",
        createdAt: 1750000000000 - i * 1000,
        bytes: 2048,
        valid: i !== 12,
        protected: true,
      }));
    if (cmd === "backup_inspect")
      return {
        content: JSON.stringify({
          ...JSON.parse(content),
          persistDrafts: false,
          remember: false,
          globalSearch: { enabled: false },
          integration: {
            ...JSON.parse(content).integration,
            enabled: false,
            remember: false,
            cache: false,
            server: "",
          },
        }),
        digest: "sample",
        legacy: true,
        autoRefresh: true,
      };
    if (cmd === "online_settings")
      return {
        enabled: false,
        current: "official",
        sources: [],
        autoRefresh: false,
      };
    if (cmd === "load_library") return { revision, content };
    if (cmd === "save_library") {
      content = args.content;
      return ++revision;
    }
    if (cmd === "zen_login" && args.input.restore && scenario.has("offline"))
      throw "禅道服务暂时不可用，请稍后重试";
    if (cmd === "zen_login")
      return { generation: 1, name: "布局验证", account: "demo", server };
    if (cmd === "zen_list")
      return {
        tasks: rows("task", 20),
        task_total: 20,
        bugs: rows("bug", 6),
        bug_total: 6,
      };
    throw Error("offline");
  },
  { shouldMockEvents: true },
);
void import("../src/main");
