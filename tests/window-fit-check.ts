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
  for (const [w, h] of sizes) {
    frame.width = String(w);
    frame.height = String(h);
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
