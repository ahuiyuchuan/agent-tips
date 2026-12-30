/**
 * 全窗口只保留一处普通提示宿主。所有页面与弹窗共享底部居中的队列，位置、堆叠和进出动画由 Sonner 管理。
 * @author ahui
 */
import { useLayoutEffect, useRef } from "react";
import { toast, Toaster } from "sonner";

/**
 * @param props.dark 当前实际配色，跟随系统时已折算为明暗模式。
 * @param props.recoveryBar 当前需要用户决定是否补记的操作区。显示时结束上一笔无操作的成功提示。
 */
export function NoticeHost({
  dark,
  recoveryBar,
}: {
  dark: boolean;
  recoveryBar?: HTMLElement | null;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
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
    // 焦点移出记录后结束原行的普通成功。进入通知自身时仍允许选择正文和操作按钮。
    const onFocusOut = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      const region = event.target.closest("[data-notice-region]");
      const next = event.relatedTarget;
      if (
        region &&
        next instanceof Node &&
        !region.contains(next) &&
        !host.contains(next)
      )
        finishSuccess();
    };
    const onListScroll = (event: Event) => {
      if (!host.firstElementChild || !(event.target instanceof HTMLElement))
        return;
      if (event.target.matches(".library-records, .workspace, .builder"))
        finishSuccess();
    };
    // 打开新操作层时只结束上一笔普通成功，不因关闭弹窗或回焦而撤下刚提交的结果。
    const portals = new MutationObserver((records) => {
      if (
        records.some(({ addedNodes }) =>
          Array.from(addedNodes).some(
            (node) =>
              node instanceof HTMLElement &&
              node.matches(
                '.modal[role="dialog"],.source-panel[role="dialog"]',
              ),
          ),
        )
      )
        finishSuccess();
    });
    portals.observe(document.body, { childList: true });
    document.addEventListener("scroll", onListScroll, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("input", onInput, true);
    if (recoveryBar) finishSuccess();
    return () => {
      portals.disconnect();
      document.removeEventListener("scroll", onListScroll, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("input", onInput, true);
    };
  }, [recoveryBar]);
  return (
    // 模态层会禁用背景指针。通知自身接收点击，但不能把按下事件传作弹窗或抽屉的外点，
    // 也不能让关闭提示抢走表单焦点。键盘和通知内部的滑动、重试仍由组件处理。
    <div
      className="contents"
      onPointerDown={(event) => {
        event.stopPropagation();
        if (
          event.target instanceof Element &&
          event.target.closest("[data-close-button]")
        )
          event.preventDefault();
      }}
    >
      <Toaster
        ref={ref}
        theme={dark ? "dark" : "light"}
        position="bottom-center"
        closeButton
        containerAriaLabel="操作反馈"
        toastOptions={{
          duration: 2000,
          unstyled: true,
          closeButtonAriaLabel: "关闭提示",
          classNames: {
            toast: "ui-toast flex w-full items-center",
            content:
              "flex min-w-0 flex-1 flex-col whitespace-pre-line select-text",
            title: "font-medium",
            description: "text-caption",
            icon: "flex shrink-0 items-center justify-center",
            closeButton:
              "absolute flex items-center justify-center rounded-full transition-colors",
            actionButton:
              "shrink-0 px-2 text-caption font-medium transition-colors",
            cancelButton: "shrink-0 px-2 text-caption transition-colors",
          },
        }}
      />
    </div>
  );
}
