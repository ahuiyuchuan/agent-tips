/**
 * 在开发服务打开 /tests/online-layout-check.html。用同源 iframe 的独立视口渲染真实组件及 Portal，
 * 仅提供虚构内存目录和模拟的网络结果，不挂载桌面服务、不写剪贴板或用户数据。
 * @author ahui
 */
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { WindowBar } from "../src/components/WindowBar";
import { createAppendPlanner } from "../src/lib/online/import";
import { GlobalSearch } from "../src/components/GlobalSearch";
import { PromptLibraryPage } from "../src/components/prompts/PromptLibraryPage";
import { defaults } from "../src/data/defaults";
import type { OnlineLibrary, Source } from "../src/hooks/useOnlinePrompts";
import { parseCatalog } from "../src/lib/online/catalog";
import "../src/index.css";
import "../src/styles/settings.css";
import "../src/styles/zentao.css";
import "../src/styles/controls.css";

const host = "development-team.".repeat(7) + "example";
const team: Source = {
  id: "team",
  name: "研发中心质量保障与跨部门协同工作提示词库".repeat(2),
  auth: "gitlab",
  url: "https://" + host + "/prompts/catalog.json?ref=main",
  home: "https://" + host,
  feedback: "https://" + host + "/issues",
  hasToken: true,
};
const settings = {
  current: team.id,
  enabled: true,
  autoRefresh: true,
  sources: [
    {
      ...team,
      id: "official",
      name: "官方精选",
      auth: "none" as const,
      hasToken: false,
      url: "https://official.example/catalog.json",
    },
    team,
    ...Array.from({ length: 8 }, (_, i) => ({
      ...team,
      name: "示例团队 " + i,
      id: "demo-" + i,
      url: "https://team-" + i + ".example/catalog.json",
    })),
  ],
};
const common = {
  version: 1,
  category: "复核",
  author: "demo",
  tags: ["兼容性", "开发规范"],
  description: "检查接口变更及调用方的兼容性，给出完整的回归步骤。".repeat(6),
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
const prompts = Array.from({ length: 10 }, (_, i) => ({
  ...common,
  id: "00000000-0000-4000-8000-00000000000" + i,
  name: "检查数据库事务与接口变更影响范围".repeat(4) + i,
  body:
    "请检查 {{检查范围}}，并说明可行的验证方案。\n".repeat(10) +
    (i === 1 ? "关联 {{禅道链接}}" : ""),
}));
const states = ["存在差异", "添加", "已添加", "有更新", "本地已修改"] as const;
const network = "暂时无法连接来源，请检查网络、公司 VPN 或服务地址。";
const idle = () => {};
const online: OnlineLibrary = {
  settings,
  views: new Map(),
  source: team,
  catalog: parseCatalog({
    schemaVersion: 1,
    revision: "layout",
    updatedAt: "2026-01-01",
    prompts,
    combinations: [
      {
        ...common,
        name: "跨团队复核及回归组合",
        id: "00000000-0000-4000-8000-000000000010",
        ids: prompts.map((p) => p.id),
      },
    ],
  }),
  checkedAt: Date.UTC(2026, 0, 1),
  errorKind: "NETWORK",
  error: network,
  busy: false,
  refreshing: false,
  loading: false,
  preview: false,
  refresh: idle,
  cancelTest: idle,
  open: async () => {},
  configure: async () => {},
  deleteSource: async () => {},
  saveSource: async () => settings,
  testSource: async (source) => {
    if (source.id === team.id)
      throw Error("AUTH:无法验证访问令牌，请检查令牌是否有效。");
    return {
      prompts: 10,
      combinations: 1,
      skipped: 2,
      updatedAt: "2026-01-01",
    };
  },
};

const root = document.getElementById("root")!;
const nextFrame = () => new Promise(requestAnimationFrame);
const themes = ["浅色", "深色", "跟随系统"];
const windows = [
  [900, 620],
  [1200, 820],
  [1509, 936],
  [1920, 1032],
];
const scales = [100, 125, 150, 175, 200];
// 桌面附加用例把 Windows 逻辑尺寸再除以应用缩放，同时切换密度，覆盖低于正常最小值的内容视口。
const desktop = new URLSearchParams(location.search).has("desktop");
const samples = desktop
  ? windows.flatMap(([w, h]) =>
      [90, 100, 110, 125].flatMap((zoom) =>
        ["compact", "comfortable"].map((density) => ({
          w,
          h,
          scale: 100,
          zoom,
          density,
        })),
      ),
    )
  : windows.flatMap(([w, h]) =>
      scales.map((scale) => ({ w, h, scale, zoom: 100, density: "compact" })),
    );
const perScene = themes.length * samples.length;
type Result = { name: string; failures: string[] };

/** 每次交互后等待实际渲染，关键节点缺失时中止，避免空页面误报通过。 */
function get(selector: string) {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) throw Error("未找到 " + selector);
  return target;
}
async function click(selector: string) {
  const target = get(selector);
  target.focus();
  target.click();
  await nextFrame();
  await nextFrame();
}
/** 通过原生输入事件模拟粘贴，交给 React 自身的受控表单校验及推荐逻辑。 */
async function fill(id: string, value: string) {
  const input = get(id === "query" ? ".modal .search input" : "#source-" + id);
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!.call(input, value);
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await nextFrame();
}

/** 仅模拟 Tab 导航事件，焦点由目标按钮接收。无需改变系统输入设备或发送真实按键。 */
async function focusAction(target: HTMLElement) {
  const key = { key: "Tab", bubbles: true };
  document.dispatchEvent(new KeyboardEvent("keydown", key));
  target.focus();
  target.dispatchEvent(new KeyboardEvent("keyup", key));
  await nextFrame();
  await nextFrame();
  if (document.activeElement !== target) throw Error("操作按钮未正常接收焦点");
}

/** 检查结构容器，不把文本省略、输入框内部滚动或长正文的纵向滚动算作布局溢出。 */
function measure(reduced: boolean) {
  const errors = new Set<string>();
  const containers = [
    "html",
    ".shell",
    ".library-page",
    ".library-tabs",
    ".page-tabs",
    ".library-tools",
    ".search-toolbar",
    ".search",
    ".search-results",
    ".search-result",
    ".online-filter",
    ".online-list",
    ".online-note",
    ".online-records",
    ".online-row",
    ".online-actions",
    ".online-save",
    ".source-panel",
    ".source-panel-body",
    ".source-line",
    ".source-form-fields",
    ".source-field",
    ".source-feedback",
    ".source-panel-footer",
    ".source-preview",
    ".modal",
    ".prompt-detail",
    ".prompt-detail-state",
    ".prompt-member",
    ".prompt-detail-footer",
    ".menu",
    ".help-card",
    ".hover-tip",
  ];
  for (const selector of containers)
    for (const el of document.querySelectorAll(selector)) {
      if (el.scrollWidth > el.clientWidth + 1)
        errors.add(
          selector + " 横向溢出 " + (el.scrollWidth - el.clientWidth) + "px",
        );
    }
  for (const el of document.querySelectorAll(
    ".modal,.menu,.source-panel,.online-records,.search-results,.help-card,.hover-tip",
  )) {
    const rect = el.getBoundingClientRect();
    if (
      rect.left < -1 ||
      rect.top < -1 ||
      rect.right > innerWidth + 1 ||
      rect.bottom > innerHeight + 1 ||
      rect.height < (el.matches(".hover-tip") ? 18 : 30)
    )
      errors.add(el.className + " 超出视口或可见高度不足");
  }
  // 同一条目在「添加」「已添加」「本地已修改」之间切换时不应移动相邻按钮。
  const widths = [...document.querySelectorAll(".online-actions")].map(
    (row) => row.getBoundingClientRect().width,
  );
  if (widths.length && Math.max(...widths) - Math.min(...widths) > 1)
    errors.add("在线行操作宽度不一致");
  const card = document.querySelector(".help-card");
  if (card) {
    const box = card.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    if (!hit || !card.contains(hit)) errors.add("说明卡被遮挡，无法移入阅读");
  }
  const tip = document.querySelector(".hover-tip");
  if (tip && getComputedStyle(tip).pointerEvents !== "none")
    errors.add("操作提示拦截指针");
  const panel = document.querySelector(".source-panel");
  if (panel) {
    if (
      panel.getBoundingClientRect().width !== Math.min(420, innerWidth) ||
      // 来源抽屉自身占满右侧，只检查同层遮罩。上方二次确认仍保留自己的窗口按钮。
      panel.getBoundingClientRect().top !== 0 ||
      get(".source-panel-head").getBoundingClientRect().top !== 0 ||
      panel.previousElementSibling?.querySelector(".modal-drag-strip") ||
      get(".source-panel-head").offsetHeight !== 52
    )
      errors.add("抽屉或标题区尺寸异常");
    const footer = get(".source-panel-footer");
    const scroll = get(".source-panel-body");
    const bottom = footer.getBoundingClientRect().bottom;
    // 展示说明卡时保留触发位置，避免测试本身把触发按钮滚出视口。
    const previous = scroll.scrollTop;
    if (!card) scroll.scrollTop = scroll.scrollHeight;
    if (
      Math.abs(bottom - innerHeight) > 1 ||
      footer.getBoundingClientRect().bottom !== bottom ||
      scroll.getBoundingClientRect().bottom >
        footer.getBoundingClientRect().top + 1
    )
      errors.add("滚动时底栏移位或被正文遮挡");
    scroll.scrollTop = previous;
  }
  // 只命中最上层可操作区域；抽屉被确认弹窗遮挡时，不要求底层按钮同时可操作。
  const controls = document.querySelector(".search-results")
    ? '.modal [aria-label="关闭"], .search-result.active button, .modal .search button'
    : document.querySelector(".menu")
      ? '[role="menuitem"]'
      : document.querySelector(".modal")
        ? ".modal > .buttons button"
        : panel
          ? ".source-panel-footer button"
          : ".library-tools button,.online-recovery button,.online-row:first-child .online-actions button";
  // 长组合里的问号说明和不可用按钮有独立的读屏文本。只量横向溢出或按钮中心，
  // 发现不了读屏文本脱离内层滚动区后撑大的外框。初始、部分勾选和叠层确认都复核底层。
  for (const detail of document.querySelectorAll<HTMLElement>(
    ".modal > .prompt-detail",
  )) {
    const dialog = detail.parentElement!;
    const overflow = dialog.scrollHeight - dialog.clientHeight;
    if (overflow > 1 || dialog.scrollTop > 1)
      errors.add(
        `在线详情外框出现第二层滚动 ${overflow}px，偏移 ${dialog.scrollTop}px`,
      );
  }
  const layers = document.querySelectorAll(".modal");
  const buttons =
    layers.length > 1
      ? layers[layers.length - 1].querySelectorAll(":scope > .buttons button")
      : document.querySelectorAll(controls);
  if (!buttons.length) errors.add("缺少操作区");
  for (const button of buttons) {
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
    );
    // 说明卡出现时只校验说明卡本身可读。底层按钮在未展开说明的对应场景单独校验。
    if (!card && (!hit || !button.contains(hit)))
      errors.add(
        (button.getAttribute("aria-label") || button.textContent) + " 未命中",
      );
    const css = getComputedStyle(button);
    if (
      reduced &&
      (css.animationName !== "none" || css.transitionDuration !== "0s")
    )
      errors.add("减少动态效果未生效");
  }
  return [...errors];
}

/** 单次挂载保留真实弹窗状态。尺寸按逻辑像素换算并执行窗口最小值，不能代替物理屏幕 DPI 检查。 */
async function run(
  resize: (width: number, height: number) => void,
  report: (result: Result) => void,
) {
  const example = createRoot(root);
  example.render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0}>
        <div className="shell">
          <aside />
          <main>
            <WindowBar title="提示词库" icon={BookOpen} />
            <div className="library-host">
              <PromptLibraryPage
                active
                setActive={idle}
                online={online}
                status={(item) =>
                  states[Number(item.id.at(-1)) % states.length]
                }
                save={idle}
                useItems={idle}
                copy={idle}
                busy={false}
                viewLocal={idle}
                onCheckUpdate={idle}
              >
                {null}
              </PromptLibraryPage>
            </div>
          </main>
        </div>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await nextFrame();
  await nextFrame();
  await document.fonts.ready;
  // 将生产样式表中减少动态效果的媒体规则在样例内部生效，避免修改系统设置或复制业务样式。
  const rules = Array.from(document.styleSheets)
    .flatMap((sheet) => [...sheet.cssRules])
    .filter(
      (rule): rule is CSSMediaRule =>
        rule instanceof CSSMediaRule &&
        rule.conditionText.includes("prefers-reduced-motion: reduce"),
    )
    .flatMap((rule) => [...rule.cssRules].map((r) => r.cssText));
  if (!rules.length) throw Error("未找到减少动态效果规则");
  const reduced = document.createElement("style");
  reduced.textContent = rules.join("\n");
  document.head.append(reduced);
  const scene = async (name: string, required: string) => {
    get(required);
    const failures: string[] = [];
    for (const { w, h, scale, zoom, density } of samples) {
      const width = Math.round((Math.max(900, (w * 100) / scale) * 100) / zoom);
      const height = Math.round(
        (Math.max(620, (h * 100) / scale) * 100) / zoom,
      );
      resize(width, height);
      document.documentElement.dataset.density = density;
      reduced.disabled = scale !== 200 && zoom !== 125;
      for (const theme of themes) {
        document.documentElement.classList.toggle(
          "dark",
          theme === "深色" ||
            (theme === "跟随系统" &&
              matchMedia("(prefers-color-scheme: dark)").matches),
        );
        await nextFrame();
        for (const animation of document.getAnimations())
          if (animation.effect?.getTiming().iterations !== Infinity)
            animation.finish();
        // 浮层的避让计算和下划线定位依赖 ResizeObserver，在下一帧核对最终位置。
        await nextFrame();
        get(required);
        if (innerWidth !== width || innerHeight !== height)
          throw Error("测试视口尺寸未生效");
        const errors = measure(!reduced.disabled);
        if (errors.length)
          failures.push(
            [
              w + "×" + h,
              scale + "%",
              density + " " + zoom + "%",
              width + "×" + height,
              theme,
              errors.join("，"),
            ].join(" "),
          );
      }
    }
    report({ name, failures });
  };
  await scene("在线列表与恢复入口", ".online-recovery");
  await focusAction(get(".online-row:first-child .online-save"));
  await scene("列表状态悬浮提示", ".hover-tip");
  document.activeElement instanceof HTMLElement &&
    document.activeElement.blur();
  await click(".library-tabs .help-trigger");
  await scene("在线库页签问号与边缘避让", ".help-card");
  await click(".library-tabs .help-trigger");
  await click(".online-summary");
  await scene("长标题与版本差异", ".prompt-detail .online-version");
  await click('.modal [aria-label="关闭"]');
  await click(".online-row:nth-child(2) .online-summary");
  await scene("组合成员与详情", ".prompt-selection");
  await click(".prompt-selection .prompt-member:nth-child(2) input");
  await scene(
    "组合部分勾选与整套差异入口",
    '.prompt-selection [aria-checked="mixed"]',
  );
  await click('.modal [aria-label="关闭"]');
  await scene("部分勾选关闭保护", ".modal .buttons .danger");
  await click(".modal .buttons .danger");
  await click(".online-recovery button:last-child");
  await scene("编辑来源与令牌帮助", "#source-token");
  await click(".source-field .help-trigger");
  await scene("抽屉内认证方式说明", ".help-card");
  await click(".source-field .help-trigger");
  await click("#source-test");
  await scene("认证失败与重试", '.source-feedback[role="alert"]');
  await click('[aria-label="返回来源列表"]');
  await scene("长来源名与域名", "#add-source");
  const trigger = get('.source-line [aria-label$="的更多操作"]');
  trigger.focus();
  trigger.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await nextFrame();
  await nextFrame();
  await scene("操作菜单", '[role="menuitem"]');
  await click('[role="menuitem"]:nth-child(2)');
  await scene("复制前预览", ".source-preview");
  await click(".modal [data-initial-focus]");
  await click("#add-source");
  await fill("name", "研发中心联合测试");
  await fill(
    "url",
    "https://github.com/demo/team-tips/blob/main/prompts/catalog.json",
  );
  await scene("推荐文件地址", ".source-field .source-link");
  await fill("url", team.url);
  await click("#source-test");
  await scene("重复地址及定位", "#source-url-note[role=alert]");
  await fill("url", "http://" + host + ":3000/prompts/catalog.json");
  await scene("HTTP 风险提示", "#source-url-note .source-risk");
  await click("#source-test");
  await scene("HTTP 二次确认", ".modal .source-risk");
  await click(".modal .primary");
  await scene("测试摘要与不兼容提示", '.source-feedback[role="status"]');
  // 另测连常规最小值都容纳不下的高 DPI 工作区。真实滚到底部后检查抽屉按钮的命中区域。
  for (const [width, height] of [
    [640, 312],
    [540, 912],
    [854, 432],
  ]) {
    resize(width, height);
    await nextFrame();
    const scroll = get(".source-panel-body");
    scroll.scrollTop = scroll.scrollHeight;
    await nextFrame();
    for (const action of ["#source-test", "#source-save"]) {
      const el = get(action);
      const rect = el.getBoundingClientRect();
      if (
        rect.bottom > height ||
        rect.top < 0 ||
        rect.left < 0 ||
        rect.right > width ||
        !el.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        )
      )
        throw Error(width + "×" + height + " 来源操作不可达 " + action);
    }
    if (scroll.scrollWidth > scroll.clientWidth + 1)
      throw Error(width + " 来源表单溢出");
  }

  // 切换到真实统一搜索组件，仅替换为虚构的本地长标题与正文，不提交表单。
  const rows = prompts.map((p) => ({
    ...defaults.prompts[0],
    id: p.id,
    name: p.name,
    body: p.body,
    star: true,
  }));
  example.render(
    <TooltipProvider delayDuration={0}>
      <GlobalSearch
        data={{
          ...defaults,
          prompts: rows,
          shortcutIds: [rows[1].id],
          combos: [
            {
              id: "layout-combo",
              name: rows[2].name + "组合",
              ids: rows.map((p) => p.id),
              star: true,
            },
          ],
        }}
        close={idle}
        copy={idle}
        fill={idle}
        useCombo={idle}
        appendCombo={idle}
        selectedIds={[rows[0].id]}
        appendPlan={createAppendPlanner(
          rows.slice(0, 1),
          new Map(rows.map((p) => [p.id, p])),
        )}
        appendScope="当前快捷组合"
        appendPrompt={idle}
      />
    </TooltipProvider>,
  );
  await nextFrame();
  await nextFrame();
  await scene(
    "统一搜索长标题与已选状态",
    ".search-result.active button:disabled",
  );
  await focusAction(get('.search-result.active button[aria-label^="填写"]'));
  await scene("统一搜索行内操作提示", ".hover-tip");
  const search = get(".modal .search input");
  search.focus();
  await fill("query", "接口变更");
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  );
  await nextFrame();
  await scene("统一搜索键盘导航与高亮", ".search-result.active mark");
  await fill("query", "暂时没有这条内容".repeat(30));
  await scene("统一搜索长关键词空结果", ".search-results .empty");
}

/** 仅访问本页创建的同源测试框。结果留在页面，按场景折叠失败明细，便于手动复核。 */
function start() {
  root.style.cssText = "height:100dvh;overflow:auto;padding:16px";
  const title = document.createElement("h1");
  const note = document.createElement("p");
  const report = document.createElement("section");
  const preview = document.createElement("div");
  const frame = document.createElement("iframe");
  title.textContent = "正在检查在线提示词库布局…";
  note.textContent = desktop
    ? "交叉检查四种窗口、三种主题、两种密度及 90/100/110/125% 应用等效缩放。125% 同时套用减少动态效果样式。"
    : "每组覆盖 900×620、1200×820、1509×936、1920×1032，100/125/150/175/200% 等效缩放（最小逻辑窗口 900×620），浅色、深色、跟随系统。200% 同时套用减少动态效果样式。";
  frame.title = "独立布局样例";
  frame.style.cssText = "transform-origin:top left;border:0";
  preview.style.cssText = "overflow:hidden;height:240px;margin:12px 0";
  const results: Result[] = [];
  frame.onload = async () => {
    try {
      const resize = (width: number, height: number) => {
        frame.width = String(width);
        frame.height = String(height);
        frame.style.transform =
          "scale(" + Math.min(preview.clientWidth / width, 240 / height) + ")";
      };
      const sample = frame.contentWindow as Window & {
        runOnlineLayout: typeof run;
      };
      await sample.runOnlineLayout(resize, (result) => {
        results.push(result);
        const row = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent =
          result.name +
          " " +
          (perScene - result.failures.length) +
          "/" +
          perScene;
        row.append(summary);
        for (const failure of result.failures) {
          const line = document.createElement("p");
          line.textContent = failure;
          row.append(line);
        }
        report.append(row);
      });
      const total = results.length * perScene;
      const failed = results.reduce((sum, r) => sum + r.failures.length, 0);
      title.textContent =
        "布局检查完成，" +
        (total - failed) +
        "/" +
        total +
        " 通过，" +
        failed +
        " 失败";
      root.dataset.result = failed ? "failed" : "passed";
    } catch (error) {
      title.textContent = "检查中断，" + String(error);
      root.dataset.result = "error";
    }
    document.title = title.textContent;
  };
  frame.src = desktop ? "?sample&desktop" : "?sample";
  preview.append(frame);
  root.append(title, note, preview, report);
}
if (new URLSearchParams(location.search).has("sample"))
  Object.assign(window, { runOnlineLayout: run });
else start();
