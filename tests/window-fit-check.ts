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
      [1280, 720],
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
        // 真实布局才能发现卡片外边距导致的手柄偏移。按当前密度检查标题和每一行，
        // 用相邻元素的位置差消除弹窗滚动的影响，允许半个逻辑像素的取整误差。
        const checkManager = async (name: string) => {
          const heading = ".organization-list-heading";
          await probe(heading + " > .btn");
          checkPage(name);
          const gap = parseFloat(
            doc
              .defaultView!.getComputedStyle(doc.documentElement)
              .getPropertyValue("--panel-gap"),
          );
          let bottom = get(heading)!.getBoundingClientRect().bottom;
          const cards = doc.querySelectorAll(".organization-row");
          if (!cards.length || !Number.isFinite(gap))
            throw Error(name + "缺少样例或间距变量");
          for (const card of cards) {
            // 流程可能同名。每个阶段入口必须报出所属行，避免键盘操作时选到其他流程。
            if (name === "管理流程") {
              const label = card.getAttribute("aria-label");
              const stages = card.querySelector(
                'button[aria-label^="管理阶段 · "]',
              );
              if (
                !label?.trim() ||
                stages?.getAttribute("aria-label") !== "管理阶段 · " + label
              )
                throw Error("管理阶段入口与所属流程不符");
            }
            const box = card.getBoundingClientRect();
            if (Math.abs(box.top - bottom - gap) > 0.5)
              issues.add(
                [w, h, density, name, "行间距", box.top - bottom].join(" "),
              );
            bottom = box.bottom;
            const handle = card
              .closest(".sort-row")
              ?.querySelector(".sort-handle");
            if (!handle) continue;
            const rect = handle.getBoundingClientRect();
            if (
              Math.abs(rect.top + rect.height / 2 - box.top - box.height / 2) >
              0.5
            )
              issues.add([w, h, density, name, "手柄偏移"].join(" "));
          }
        };
        // 只测整行的 scrollWidth 不会发现标题压在相邻列上。分别测量文字裁切、
        // 短标题右侧实际命中元素，以及选中后操作区出现时各列的边界。
        const checkTickets = async (root: string) => {
          const rows = doc.querySelectorAll<HTMLElement>(root + " .ticket");
          if (rows.length < 3) throw Error(root + " 缺少工单样例");
          const short = rows[1];
          const cell = short.querySelector(".ticket-title-cell")!;
          const title = cell.querySelector(".ticket-link")!;
          short.scrollIntoView({ block: "center" });
          await draw();
          const rect = title.getBoundingClientRect();
          const right = cell.getBoundingClientRect().right;
          const blank = doc.elementFromPoint(
            (rect.right + right) / 2,
            rect.top + rect.height / 2,
          );
          if (
            rect.right >= right ||
            !blank ||
            !cell.contains(blank) ||
            blank.closest("button")
          )
            throw Error(w + " " + root + " 短标题空白被占用");
          for (const checked of [true, false]) {
            (blank as HTMLElement).click();
            await draw();
            if (short.dataset.checked !== String(checked))
              throw Error(root + " 空白点击没有切换选择");
            for (const index of [0, 2]) {
              const link =
                rows[index].querySelector<HTMLElement>(".ticket-link")!;
              const box = link
                .closest(".ticket-title-cell")!
                .getBoundingClientRect();
              const style = doc.defaultView!.getComputedStyle(link);
              if (
                link.clientWidth < 1 ||
                link.scrollWidth <= link.clientWidth ||
                style.textOverflow !== "ellipsis" ||
                style.overflowX !== "hidden" ||
                link.getBoundingClientRect().right > box.right + 0.5
              )
                issues.add(
                  [w, density, root, index, checked, "标题截断异常"].join(" "),
                );
            }
          }
        };
        await click(".zen-top button:first-of-type");
        await checkTickets(".zen-popover");
        // 已选数量会占用标题栏空间。收起弹层后，窗口控制仍须和标题同一行。
        await click(".zen-popover .ticket input");
        await click('.zen-access [aria-label="关闭禅道选择"]');
        const titleBox = get(".header-title")!.getBoundingClientRect();
        const controlsBox = get(".window-buttons")!.getBoundingClientRect();
        if (
          controlsBox.top >= titleBox.bottom ||
          controlsBox.bottom <= titleBox.top
        )
          issues.add([w, density, "已选工单后窗口按钮换行"].join(" "));
        await click(".zen-selected");
        await click(".zen-popover .ticket input");
        await click('.zen-access [aria-label="关闭禅道选择"]');
        await click(".workflow > .btn");
        await checkManager("管理流程");
        await click('.organization-row button[aria-label^="管理阶段 · "]');
        await checkManager("管理阶段");
        await click('.modal button[aria-label="关闭"]');
        for (const [page, selector] of [
          ["提示词库", ".library-records .record button"],
          ["复制历史", ".page .search input"],
          ["我的禅道", ".zen-panel .ticket-copy"],
        ]) {
          await nav(page);
          await probe(selector);
          checkPage(page);
          if (page === "我的禅道") await checkTickets(".zen-panel");
          if (page === "提示词库") {
            await click(".search-toolbar .buttons > .btn:first-child");
            await checkManager("管理分类");
            await click('.modal button[aria-label="关闭"]');
            await click("header .btn.primary");
            const name = await probe("#prompt-name");
            const form = name.closest("form")!;
            // 禁用保存时，读屏提示即使只多出 1px 也会让可滚动表单出现横向滚动条。
            if (form.scrollWidth > form.clientWidth)
              issues.add([w, h, density, "新建提示词表单横向溢出"].join(" "));
            // 外框与字段层都要容纳左右描边，不能靠裁切滚动条掩盖溢出。页脚要容纳主按钮焦点环。
            const fields = name.closest(".scroll")!;
            const save = form.querySelector(".buttons .primary")!;
            const fieldBox = fields.getBoundingClientRect();
            const formBox = form.getBoundingClientRect();
            const saveBox = save.getBoundingClientRect();
            const fieldLeft = name.getBoundingClientRect().left;
            if (
              fields.scrollWidth > fields.clientWidth ||
              fieldLeft - Math.max(fieldBox.left, formBox.left) < 3 - 0.5 ||
              formBox.right - saveBox.right < 4 - 0.5 ||
              formBox.bottom - saveBox.bottom < 4 - 0.5
            )
              issues.add([w, h, density, "编辑区焦点框空间不足"].join(" "));
            const offset =
              name.getBoundingClientRect().top -
              get("#prompt-category")!.getBoundingClientRect().top;
            if (Math.abs(offset) > 0.5)
              issues.add([w, h, density, "名称与分类未对齐", offset].join(" "));
            await click('.modal button[aria-label="关闭"]');
            if (get(".modal")) throw Error("空白新建提示词未直接关闭");
          }
        }
        await nav("设置");
        for (const page of ["通用", "任务来源", "项目规则", "关于", "数据"]) {
          await nav(page);
          checkPage(page);
          await probe(".settings-content button");
          if (
            page === "通用" &&
            (doc.querySelectorAll('.segments-sm[aria-label="界面缩放"] button')
              .length !== 4 ||
              doc.querySelectorAll(".settings-card .segments-sm").length !==
                3 ||
              doc.querySelectorAll('.interface-choice[aria-label="启动页面"]')
                .length !== 1)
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
            await click('.setting-row.links [aria-haspopup="dialog"]');
            await probe(".modal .buttons .primary");
            checkPage("近期更新");
            await click(".modal .buttons .primary");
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
        // 改名与删除都在原行，取消后应回到原按钮。只验证默认值和确认层，不写入或移除备份。
        const rename = '.backup-item button[aria-label^="修改名称 · "]';
        await click(rename);
        const name = await probe("#backup-name");
        if (
          doc.activeElement !== name ||
          !get('.backup-item button[aria-label="保存名称"]:disabled')
        )
          throw Error("备份改名未聚焦或允许原样保存");
        checkPage("备份改名");
        await click('.backup-item button[aria-label="取消改名"]');
        if (get("#backup-name") || doc.activeElement !== get(rename))
          throw Error("取消改名未回到原备份");
        await click('.backup-item button.danger[aria-label^="删除备份 · "]');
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
