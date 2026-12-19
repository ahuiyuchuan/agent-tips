/** 仅供隔离布局验证的模拟 IPC 样例，不访问网络。@author ahui */
import { mockIPC } from "@tauri-apps/api/mocks";
import { defaults } from "../src/data/defaults";
Object.assign(globalThis, { isTauri: true });
const server = "https://example.invalid";
const data = {
  ...defaults,
  theme: "light",
  remember: false,
  integration: {
    ...defaults.integration,
    enabled: true,
    remember: true,
    server,
    rules: [],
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
        : "合成记录 " + (n - idx),
    status: kind === "task" ? "doing" : "active",
    priority: "1",
    project: "项目名称".repeat(12),
    execution: "组件测试",
    product: "示例",
    deadline: "2026-12-16",
    link: server + "/" + kind + "-view-" + (n - idx) + ".html",
  }));
mockIPC((cmd, args: any) => {
  if (cmd === "load_library") return { revision, content };
  if (cmd === "save_library") {
    content = args.content;
    return ++revision;
  }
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
});
void import("../src/main");
