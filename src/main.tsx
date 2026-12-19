/**
 * 单窗口入口。SQLite 为业务快照的持久化来源，不在焦点切换时重新读取或重置草稿。
 * @author ahui
 */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FrontendErrorBoundary } from "./components/FrontendErrorBoundary";
import { App } from "./App";
import "./index.css";
import "./styles/settings.css";
import "./styles/zentao.css";
import "./styles/controls.css";
import { TooltipProvider } from "@radix-ui/react-tooltip";
const client = new QueryClient({
  defaultOptions: {
    queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false },
  },
});
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    {/* 相邻操作仍立即显示，长摘要则始终遵循各自延时，避免从图标经过时跳过等待。 */}
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <FrontendErrorBoundary>
        <App />
      </FrontendErrorBoundary>
    </TooltipProvider>
  </QueryClientProvider>,
);
