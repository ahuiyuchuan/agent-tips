/**
 * 开发服务 /tests/tooltip-motion-check.html。仅在隔离的默认库中运行。
 * 用合成指针穿过真实侧栏，每个绘制帧都检查 Portal，而非等动画结束才看 DOM。
 * 只输出尺寸与计数，不记录模板内容。此入口不被正式应用引用。
 * @author ahui
 */
const frame = () =>
  new Promise<number>((resolve) => requestAnimationFrame(resolve));
const dwell = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const report = document.createElement("pre");
report.style.cssText =
  "position:fixed;bottom:12px;right:12px;background:Canvas;color:CanvasText;padding:10px;z-index:200;pointer-events:none";
document.body.append(report);

/** 不合成点击，移动时让 React 根据 relatedTarget 产生完整的进入、离开序列。 */
async function check() {
  const group = '[aria-label="快捷追问列表"]';
  const more = group + " .combo .icon";
  for (let i = 0; i < 240 && !document.querySelector(more); i++) await frame();
  const rows = Array.from(document.querySelectorAll<HTMLElement>(more));
  const heading = (label: string) =>
    document.querySelector<HTMLElement>('button[aria-label="' + label + '"]')!;
  const manage = heading("管理快捷追问");
  const create = heading("新建快捷追问");
  const help = heading("怎样自定义快捷追问");
  const summary = document.querySelector<HTMLElement>(group + " .nav")!;
  if (rows.length < 3 || !create || !manage || !help || !summary)
    throw Error("需要展开侧栏并保留默认快捷追问");
  const tips = ".hover-tip,.help-card";
  const wrappers = () =>
    document.querySelectorAll("[data-radix-popper-content-wrapper]").length;
  const baseline = wrappers();
  let previous: Element = document.body;
  let moves = 0,
    frames = 0,
    seen = 0,
    empty = 0,
    closed = 0,
    maximum = 0,
    sample = "",
    animating = 0,
    id = 0;
  const move = (target: Element) => {
    const send = (el: Element, type: string, relatedTarget: Element | null) =>
      el.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerType: "mouse",
          relatedTarget,
        }),
      );
    send(previous, "pointerout", target);
    send(target, "pointerover", previous);
    send(target, "pointermove", null);
    previous = target;
    moves++;
  };
  // 与卸载解耦，同时观察已关闭但仍有像素的元素，以及不同实例同时出现的情况。
  const observe = () => {
    frames++;
    let count = 0;
    for (const node of document.querySelectorAll<HTMLElement>(tips)) {
      const rect = node.getBoundingClientRect(),
        style = getComputedStyle(node);
      const opacity = Number(style.opacity);
      if (
        !rect.width ||
        !rect.height ||
        rect.bottom <= 0 ||
        rect.right <= 0 ||
        style.visibility === "hidden" ||
        opacity === 0
      )
        continue;
      count++;
      seen++;
      if (opacity < 1) animating++;
      if (node.dataset.state === "closed") closed++;
      if (!node.textContent?.trim()) {
        empty++;
        if (!sample)
          sample = [
            rect.width + "×" + rect.height,
            node.dataset.state,
            style.animationName,
            opacity.toFixed(2),
            node.getAnimations()[0]?.playState,
          ].join(" ");
      }
    }
    maximum = Math.max(maximum, count);
    id = requestAnimationFrame(observe);
  };
  const only = (text: string) => {
    const nodes = document.querySelectorAll<HTMLElement>(tips);
    return (
      nodes.length === 1 &&
      nodes[0].innerText.trim() === text &&
      nodes[0].dataset.state !== "closed"
    );
  };
  let correct = true;
  observe();
  try {
    move(rows[0]);
    await dwell(180);
    correct = only("更多操作");
    // 既测停稳后滑动，也测未停稳就换行、反向、跨过长摘要以及重复进出同一个按钮。
    for (const ms of [4, 9, 17, 27, 7]) {
      for (const el of [
        ...rows,
        create,
        manage,
        help,
        manage,
        create,
        ...rows.slice().reverse(),
        summary,
        rows[0],
        document.body,
        rows[0],
        document.body,
      ]) {
        move(el);
        await dwell(ms);
      }
    }
    move(help);
    await dwell(365);
    correct = correct && !!document.querySelector(".help-card");
    move(manage);
    await dwell(175);
    correct = correct && only("管理快捷追问");
    move(document.body);
    await dwell(350);
  } finally {
    cancelAnimationFrame(id);
  }
  const residual = document.querySelectorAll(tips).length;
  const delta = wrappers() - baseline;
  const pass =
    correct &&
    seen > 0 &&
    !empty &&
    !closed &&
    maximum === 1 &&
    !residual &&
    !delta;
  report.textContent = [
    (pass ? "PASS" : "FAIL") +
      "  " +
      innerWidth +
      "×" +
      innerHeight +
      "  移动 " +
      moves +
      "  采样帧 " +
      frames +
      "  渐变 " +
      animating,
    "空白 " +
      empty +
      "  关闭仍可见 " +
      closed +
      "  同帧最多 " +
      maximum +
      "  残留 " +
      residual +
      "  定位容器增量 " +
      delta,
    "停留目标正确 " + correct + "  " + sample,
  ].join("\n");
  report.dataset.result = pass ? "passed" : "failed";
}
void check().catch((error) => {
  report.textContent = String(error);
  report.dataset.result = "error";
});
export {};
