/** 在独立模拟库内核对有效逻辑尺寸。滚动到目标后做命中检测，避免只检查元素存在。
 * @author ahui
 */
const frame = document.querySelector("iframe")!;
const report = document.getElementById("result")!;
const sizes = [
  [640, 312],
  [683, 336],
  [540, 912],
  [854, 432],
  [900, 620],
  [1200, 820],
  [1509, 936],
  [1920, 1032],
];
// ?desktop 同时交叉检查两种密度、四档应用缩放和浅深主题。仅换算 WebView 可用逻辑视口，
// 不改变当前电脑的 DPI、缩放设置或桌面注册项。
const desktop = new URLSearchParams(location.search).has("desktop");
const cases = desktop
  ? [
      [900, 620],
      [1200, 820],
    ].flatMap(([width, height]) =>
      [90, 100, 110, 125].flatMap((zoom) =>
        ["compact", "comfortable"].map((density) => ({
          w: Math.round((width * 100) / zoom),
          h: Math.round((height * 100) / zoom),
          density,
        })),
      ),
    )
  : sizes.map(([w, h]) => ({ w, h, density: "compact" }));
const draw = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
async function check() {
  const doc = frame.contentDocument!;
  const get = (selector: string) => doc.querySelector<HTMLElement>(selector);
  for (let i = 0; i < 300 && !get(".draft-trigger"); i++) await draw();
  const issues = new Set<string>();
  const metrics: string[] = [];
  let count = 0;
  for (const { w, h, density } of cases) {
    frame.width = String(w);
    frame.height = String(h);
    doc.documentElement.dataset.density = density;
    for (const dark of [false, true]) {
      doc.documentElement.classList.toggle("dark", dark);
      await draw();
      const probe = async (selector: string) => {
        const item = get(selector);
        if (!item) throw Error("缺少 " + selector);
        item.scrollIntoView({ block: "center", inline: "nearest" });
        await draw();
        const box = item.getBoundingClientRect();
        if (get("header")!.getBoundingClientRect().top < -1)
          issues.add(w + " 标题栏越界 " + selector);
        if (
          box.left < -1 ||
          box.right > w + 1 ||
          box.top < -1 ||
          box.bottom > h + 1 ||
          !item.contains(
            doc.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            ),
          )
        )
          issues.add(
            [
              w,
              h,
              density,
              selector,
              doc
                .elementFromPoint(
                  box.left + box.width / 2,
                  box.top + box.height / 2,
                )
                ?.outerHTML.slice(0, 90),
              ...[box.left, box.top, box.right, box.bottom].map(Math.round),
            ].join(" "),
          );
        count++;
        return item;
      };
      if (!dark)
        metrics.push(
          w +
            "×" +
            h +
            " 侧栏/标题/编辑/预览 " +
            ["aside", "header", ".builder", ".preview"]
              .map((c) =>
                Math.round(
                  get(c)!.getBoundingClientRect()[
                    c === "header" ? "height" : "width"
                  ],
                ),
              )
              .join("/"),
        );
      for (const c of [
        "header",
        ".workspace",
        "main",
        ".workflow",
        ".header-actions",
      ]) {
        const el = get(c)!;
        if (el.scrollWidth > el.clientWidth + 2)
          issues.add(
            w + " " + c + " 水平溢出 " + (el.scrollWidth - el.clientWidth),
          );
      }
      await probe(".window-buttons button:last-child");
      await probe(".copy");
      (await probe(".draft-trigger")).click();
      await draw();
      await probe("#draft-name");
      const button = [
        ...doc.querySelectorAll<HTMLButtonElement>(".modal button"),
      ].find((b) => b.textContent?.includes("保存当前草稿"));
      if (!button) throw Error("缺少保存按钮");
      button.dataset.checkSave = "true";
      await probe("[data-check-save]");
      (await probe(".modal button[aria-label^=关闭]")).click();
      await draw();
      if (get(".modal")) throw Error("关闭后仍有弹窗");
      if (desktop) {
        // 只点开和取消，断言在真实 Portal 中可以命中底部操作，不向系统写入任何内容。
        const click = async (selector: string) => {
          const button = await probe(selector);
          button.focus();
          button.click();
          await draw();
        };
        const nav = (title: string) =>
          click('aside .nav[aria-label^="' + title + '"]');
        const checkPage = (title: string) => {
          for (const el of doc.querySelectorAll<HTMLElement>(
            "main,header,.settings-content,.settings-card,.setting-row,.setting-stack,.setting-rule-fields,.setting-rule-mappings,.material-row,.backup-options,.backup-item,.modal,.zen-panel,.ticket,.ticket-list,.library-page,.record,.page",
          )) {
            if (el.scrollWidth > el.clientWidth + 2)
              issues.add(
                [
                  w,
                  h,
                  density,
                  title,
                  el.className,
                  "横向溢出",
                  el.scrollWidth - el.clientWidth,
                ].join(" "),
              );
          }
        };
        for (const [page, selector] of [
          ["提示词库", ".library-records .record button"],
          ["复制历史", ".page .search input"],
          ["我的禅道", ".zen-panel .ticket-copy"],
        ]) {
          await nav(page);
          await probe(selector);
          checkPage(page);
        }
        await nav("设置");
        for (const page of ["通用", "禅道连接", "项目规则", "关于", "数据"]) {
          await nav(page);
          checkPage(page);
          await probe(".settings-content button");
          if (
            page === "通用" &&
            doc.querySelectorAll(".interface-choice").length !== 2
          )
            throw Error("通用设置缺少界面缩放或启动页面");
          // 短标题可能被全宽下拉框挤到第二行，却不产生横向滚动。各设置分组分别核对文本行数。
          for (const label of doc.querySelectorAll(
            ".settings-card .setting-row strong,.settings-card .field-name",
          )) {
            const name = label.textContent?.trim() ?? "";
            if (name.length > 10 || !name) continue;
            if (
              label.getBoundingClientRect().height >
              parseFloat(doc.defaultView!.getComputedStyle(label).lineHeight) +
                2
            )
              issues.add([w, h, density, page, name, "标签换行"].join(" "));
          }
          if (page === "关于") {
            await click(".setting-row.links button");
            await probe(".modal .buttons .primary");
            checkPage("版本变化");
            await click('.modal button[aria-label="关闭"]');
          }
        }
        await click(".backup-path");
        await probe('[aria-label="复制备份目录路径"]');
        checkPage("长路径");
        await click('[aria-label="本机安全备份"] > .setting-row > button');
        await probe(".modal .buttons .primary");
        await click(".modal .buttons [data-initial-focus]");
        await click(".backup-item button.btn");
        await probe(".modal .buttons .danger");
        checkPage("双库恢复");
        await click(".modal .buttons [data-initial-focus]");
        const menu = await probe('.backup-item [aria-haspopup="menu"]');
        menu.focus();
        menu.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }),
        );
        await draw();
        await click('.menu [role="menuitem"].danger');
        await probe(".modal .buttons .danger");
        await click(".modal .buttons [data-initial-focus]");
        await nav("返回");
        await nav("快捷组合");
      }
    }
    report.textContent = "已检查 " + count + " 个操作";
  }
  report.textContent =
    "完成 " +
    count +
    " 个操作，异常 " +
    issues.size +
    "\n" +
    [...issues, ...metrics].join("\n");
}
frame.addEventListener(
  "load",
  () =>
    void check().catch((e) => {
      report.textContent = String(e);
    }),
  { once: true },
);
if (
  frame.contentDocument?.querySelector("#root") &&
  frame.contentDocument.readyState === "complete"
)
  frame.dispatchEvent(new Event("load"));
export {};
