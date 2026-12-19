/**
 * 隔离预览渲染样例。使用同宽纯文本作为排版基准，不访问账号、工单或本机文件。
 * 可在开发服务的 /tests/preview-check.html 复核整块底色、空行及逐字符正文一致性。
 * @author ahui
 */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { Preview } from "../src/components/Composer";
import { compose } from "../src/lib/prompts";
import { appendTicketReferences, type Ticket } from "../src/lib/zentao";
import { defaults } from "../src/data/defaults";
import "../src/index.css";
import "../src/styles/controls.css";

// 用业务生成器同时覆盖模板变量和独立尾部，工单间的换行也必须保留来源。
const tickets: Ticket[] = (["bug", "task", "task"] as const).map(
  (kind, index) => ({
    kind,
    id: index + 1,
    title: "示例工单",
    note: index === 1 ? "重复正文\n  保留缩进" : "",
    link: "https://example.invalid/" + kind + "-view-" + (index + 1) + ".html",
    status: kind === "task" ? "doing" : "active",
    priority: "1",
    project: "",
    product: "",
    execution: "",
    deadline: "",
  }),
);
const { text: referenceText, segments: referenceSegments } =
  appendTicketReferences("", [], tickets);
const bodies = [
  ["主正文", "片段一", "片段二"],
  ["\n主正文\n", "\n\n片段一\n\n", "\n片段二\n"],
  ["开头 {{变量}} 结尾", "{{变量}}", "重复正文\n  缩进\n\n重复正文"],
  ["主模板\n{{禅道链接}}\n结尾", "片段 {{变量}}", "重复正文"],
  ["主正文\n", "片段一\n", "片段二"],
];
const templates = bodies.map((body, sampleIndex) =>
  compose(
    body.map((text, promptIndex) => ({
      ...defaults.prompts[0],
      id: `sample-${sampleIndex}-${promptIndex}`,
      name: `模板 ${promptIndex}`,
      body: text,
    })),
    {
      变量: "重复正文\n第二行",
      禅道链接: referenceText,
      补充需求: sampleIndex === 4 ? "独立说明\n\n  原始缩进" : "",
    },
    referenceText,
    referenceSegments,
  ),
);
const samples = [
  ...templates,
  appendTicketReferences(templates[0].text, templates[0].segments, tickets),
  appendTicketReferences("手动编辑的正文", [], tickets),
];
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <TooltipProvider>
      <main style={{ overflow: "auto", height: "100vh" }}>
        {samples.map((sample, index) => (
          <section key={index} data-sample={index}>
            <h2>样例 {index + 1}，左侧带背景，右侧纯文本</h2>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
              <div data-rendered>
                <Preview text={sample.text} segments={sample.segments} />
              </div>
              <div data-plain>
                <div className="preview-text">{sample.text}</div>
              </div>
            </div>
          </section>
        ))}
      </main>
    </TooltipProvider>
  </QueryClientProvider>,
);
