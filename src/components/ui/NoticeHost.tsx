/**
 * 全窗口只保留一处普通提示宿主。按实际标题区高度定位右上角，避免遮住系统按钮和抽屉关闭入口。
 * @author ahui
 */
import { useLayoutEffect, useRef } from "react";
import { toast, Toaster } from "sonner";

/**
 * @param props.dark 当前实际配色，跟随系统时已折算为明暗模式。
 * @param props.recoveryBar 当前需要用户决定是否补记的操作区。显示时结束上一笔无操作的成功提示。
 * @param props.workspace 是否在工作台。切换页面后重新观察当前窗口标题。
 */
export function NoticeHost({
  dark,
  workspace,
  recoveryBar,
}: {
  dark: boolean;
  workspace: boolean;
  recoveryBar?: HTMLElement | null;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    let layer: HTMLElement | undefined;
    let header: HTMLElement | null = null;
    let toolbar: HTMLElement | null = null;
    let region: HTMLElement | undefined;
    const measure = () => {
      const bottom = header?.getBoundingClientRect().bottom ?? 0;
      // 只避让上方操作，底部复制区、页脚和页面滚动不再改变通知的位置。
      let top = bottom;
      for (const area of [toolbar, region, recoveryBar]) {
        if (!area?.isConnected || (layer && !layer.contains(area))) continue;
        const rect = area.getBoundingClientRect();
        if (rect.bottom > top && rect.bottom < window.innerHeight / 2)
          top = rect.bottom;
      }
      // 本地和在线页签下各有一排操作。切换页签不一定卸载旧列表，只以当前显示的工具栏为准。
      // 短窗口也要能在复制分享内容后立即导出，为通知本身留下实际高度和间距。
      let gap: number | undefined;
      if (!layer && host.firstElementChild) {
        // 短窗口滚到预览时，标题可能位于下半屏。优先保留操作区，空间不足时缩短通知间距。
        const tools = document
          .querySelector(
            workspace
              ? ".preview-head"
              : ".library-pane:not([hidden]) .search-toolbar",
          )
          ?.getBoundingClientRect();
        const card = host.querySelector<HTMLElement>(
          ".ui-toast[data-front=true]",
        );
        const available = window.innerHeight - (card?.offsetHeight ?? 0);
        if (tools && tools.bottom > top && tools.bottom <= available) {
          top = tools.bottom;
          gap = available - top;
        } else if (
          workspace &&
          (!tools || tools.top >= window.innerHeight / 2)
        ) {
          for (const row of document.querySelectorAll(
            ".builder .field-heading, .task-context > :first-child",
          )) {
            const rect = row.getBoundingClientRect();
            if (rect.bottom > top && rect.bottom < window.innerHeight / 2)
              top = rect.bottom;
          }
        }
      }
      host.style.setProperty(
        "--notice-top",
        gap === undefined
          ? `calc(${top}px + var(--panel-gap))`
          : `calc(${top}px + min(var(--panel-gap), ${gap}px))`,
      );
    };
    const sizes =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    // 用户已开始浏览下一批记录时，上一项的短成功不能盖住滚到下方的下一行。
    // 只处理无后续动作的成功，始终保留需要用户决定的查看、撤销和重试。
    const finishSuccess = () => {
      // Sonner 通过两次 requestAnimationFrame 分发和应用关闭。滚动后首帧也必须能命中新露出的行。
      // 仅标记正在退出的无动作成功节点，销毁和计时仍由 Sonner 负责，不拦截其他类型的交互。
      for (const item of host.querySelectorAll<HTMLElement>(
        '.ui-toast[data-type="success"]:not(:has([data-action],[data-cancel]))',
      )) {
        item.dataset.retiring = "";
      }
      for (const item of toast.getToasts()) {
        if (
          "type" in item &&
          item.type === "success" &&
          !item.action &&
          !item.cancel
        )
          toast.dismiss(item.id);
      }
    };
    // 开始下一次真实输入后，上一笔普通成功已经失去上下文。避免短窗口里键入说明时，
    // 提示仍盖住同一行的修复入口。原生核选、脚本恢复值和只读查看不缩短提示的默认时长。
    const onInput = (event: Event) => {
      if (
        !host.firstElementChild ||
        !(event.target instanceof HTMLElement) ||
        host.contains(event.target)
      )
        return;
      if (
        event.target.matches(
          "textarea,input:not([type]),input[type=text],input[type=search],input[type=url],input[type=password],[contenteditable=true]",
        )
      )
        finishSuccess();
    };
    const onFocus = () => {
      const next =
        document.activeElement?.closest<HTMLElement>("[data-notice-region]") ??
        undefined;
      if (region === next) return;
      if (region) {
        sizes?.unobserve(region);
        // 操作已离开原记录区。不要让上一笔的普通成功在退场时滑过刚打开的编辑框。
        finishSuccess();
      }
      region = next;
      if (region) sizes?.observe(region);
      measure();
    };
    const onListScroll = (event: Event) => {
      if (!host.firstElementChild || !(event.target instanceof HTMLElement))
        return;
      // 切到下一段继续填写时，上一笔短成功不跟随滚动盖住新字段。保留撤销、错误和重试。
      if (event.target.matches(".library-records, .workspace, .builder"))
        finishSuccess();
      if (
        (region && event.target.contains(region)) ||
        (workspace && event.target.matches(".workspace"))
      )
        measure();
    };
    const sync = () => {
      const top = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.modal[role="dialog"],.source-panel[role="dialog"]',
        ),
      ).at(-1);
      // 来源抽屉覆盖窗口标题栏，嵌套弹窗关闭后重新取当前层，避免继续观察已卸载的元素。
      const next =
        top?.querySelector<HTMLElement>(":scope > .source-panel-head") ??
        document.querySelector("header");
      // 右侧弹窗关闭入口和工作台阶段选择都位于标题下方，不能被新通知挡住。
      const actions = top
        ? top.querySelector<HTMLElement>(
            ":scope > .dialog-header > :first-child",
          )
        : document.querySelector<HTMLElement>(".workflow, .library-tabs");
      if (top === layer && header === next && toolbar === actions) return;
      sizes?.disconnect();
      if (recoveryBar) sizes?.observe(recoveryBar);
      if (region) sizes?.observe(region);
      if (top && top !== layer) finishSuccess();
      layer = top;
      header = next;
      toolbar = actions;
      if (toolbar) sizes?.observe(toolbar);
      if (header) sizes?.observe(header);
      measure();
    };
    // Radix 的模态层是 body 的直接子节点。无需观察整个工作台的每次输入和预览渲染。
    const portals = new MutationObserver(sync);
    portals.observe(document.body, { childList: true });
    // 列表回焦后还可能整行滚入视口，此时宿主内可能尚无卡片，滚动已结束但尺寸未变。
    // 各页都在提示入列时按最新位置测量，只观察提示宿主，不监听页面上每次输入或列表渲染。
    const notices = new MutationObserver(() => {
      // 从设置等非工作台页面进入提示词库时，标题与页签可能都已更换。
      sync();
      measure();
    });
    notices.observe(host, { childList: true, subtree: true });
    document.addEventListener("scroll", onListScroll, true);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("input", onInput, true);
    window.addEventListener("resize", measure);
    // 补记出现时结束旧的普通成功，保留仍可撤销或重试的结果。
    if (recoveryBar) {
      finishSuccess();
      sizes?.observe(recoveryBar);
    }
    sync();
    onFocus();
    measure();
    return () => {
      portals.disconnect();
      notices.disconnect();
      sizes?.disconnect();
      document.removeEventListener("scroll", onListScroll, true);
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("input", onInput, true);
      window.removeEventListener("resize", measure);
    };
  }, [recoveryBar, workspace]);
  const offset = { top: "var(--notice-top, 20px)", right: "20px" };
  return (
    <Toaster
      ref={ref}
      theme={dark ? "dark" : "light"}
      position="top-right"
      offset={offset}
      mobileOffset={offset}
      duration={2000}
      closeButton
      containerAriaLabel="操作反馈"
      toastOptions={{ className: "ui-toast", closeButtonAriaLabel: "关闭提示" }}
    />
  );
}
