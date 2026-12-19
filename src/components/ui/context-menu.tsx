/**
 * 桌面编辑菜单只为可编辑文本或页面选区提供操作。文件和工单的专用菜单优先，其他空白处不弹浏览器菜单。
 * @author ahui
 */
import { writeClipboardText } from "../../lib/clipboard";
import * as Menu from "@radix-ui/react-context-menu";
import {
  ClipboardPaste,
  Copy,
  FilePlus2,
  MessageSquarePlus,
  Scissors,
  TextSelect,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

type Field = HTMLInputElement | HTMLTextAreaElement;
/** 菜单打开时固定用户选择的文字。原生写入和兼容写入之间都要重新确认源内容仍有效。 */
type Target = { text: string; valid: () => boolean } & (
  { field: Field; start: number; end: number } | { field?: undefined }
);

/** 只在用户选择动作时接触剪贴板。密码框只支持粘贴和全选，绝不把密码传给复制或历史。 */
export function TextMenu({
  children,
  saveSelection,
}: {
  children: ReactNode;
  saveSelection?: (text: string, shortcut: boolean) => void;
}) {
  const [target, setTarget] = useState<Target>();
  useEffect(() => {
    const suppress = (event: MouseEvent) => event.preventDefault();
    document.addEventListener("contextmenu", suppress);
    return () => document.removeEventListener("contextmenu", suppress);
  }, []);
  const field = target?.field;
  const copyable = !!target?.text;
  const save = (shortcut: boolean) => {
    if (!target?.valid()) return;
    if (target.text.trim()) saveSelection?.(target.text, shortcut);
  };
  const edit = async (action: "copy" | "cut" | "paste" | "select") => {
    if (!target) return;
    try {
      if (action === "copy") {
        if (target.text) await writeClipboardText(target.text, target.valid);
        return;
      }
      if (!target.field || !target.valid()) return;
      const { field, start, end } = target;
      if (action === "select") {
        field.focus();
        field.select();
        return;
      }
      if (field.readOnly) return;
      const value = field.value;
      const editable = () =>
        target.valid() && !field.readOnly && field.value === value;
      if (action === "cut") {
        if (!target.text) return;
        await writeClipboardText(target.text, editable);
      }
      const input =
        action === "paste" ? await navigator.clipboard.readText() : "";
      if (action === "paste" && !input) {
        toast.info("剪贴板没有文本");
        return;
      }
      // 系统读写可能异步完成，期间切换页面或继续输入不能被旧选区覆盖。
      if (!editable()) {
        toast.info("输入已变化，请重新操作");
        return;
      }
      if (
        field.maxLength >= 0 &&
        value.length - end + start + input.length > field.maxLength
      ) {
        toast.error("超出输入框允许的长度，未修改正文");
        return;
      }
      field.focus({ preventScroll: true });
      field.setRangeText(input, start, end, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } catch {
      // 切换页面或来源后取消旧选区的兼容写入，无需在新页面提醒用户重试旧操作。
      if (target.valid()) toast.error("剪贴板操作失败，请使用键盘快捷键");
    }
  };
  return (
    <Menu.Root
      onOpenChange={(open) => {
        if (!open) setTarget(undefined);
      }}
    >
      <Menu.Trigger
        asChild
        onContextMenu={(event) => {
          if (event.defaultPrevented) return;
          const node = event.target;
          if (
            node instanceof HTMLTextAreaElement ||
            node instanceof HTMLInputElement
          ) {
            if (
              !node.disabled &&
              node.selectionStart !== null &&
              node.selectionEnd !== null
            ) {
              const { selectionStart: start, selectionEnd: end, type } = node;
              // 密码与访问令牌从不进入选区快照。菜单打开后即使控件原地切换类型，也不沿用旧操作。
              const text =
                type === "password" ? "" : node.value.slice(start, end);
              setTarget({
                field: node,
                start,
                end,
                text,
                valid: () =>
                  node.isConnected &&
                  !node.closest("[hidden]") &&
                  !node.disabled &&
                  node.type === type &&
                  node.selectionStart === start &&
                  node.selectionEnd === end &&
                  (type === "password" ||
                    node.value.slice(start, end) === text),
              });
              return;
            }
          } else {
            const selection = window.getSelection();
            if (
              node instanceof Node &&
              selection?.rangeCount &&
              !selection.isCollapsed &&
              selection.getRangeAt(0).intersectsNode(node)
            ) {
              // 菜单获得焦点时浏览器可能收起选区。保留独立范围检查原节点和正文，
              // 同时保留普通文本复制时浏览器处理的换行，不依赖当前焦点或新选区。
              const range = selection.getRangeAt(0).cloneRange();
              const content = range.toString();
              const owner = node instanceof Element ? node : node.parentElement;
              setTarget({
                text: owner?.closest(".preview-text")
                  ? content
                  : selection.toString(),
                valid: () =>
                  node.isConnected &&
                  !owner?.closest("[hidden]") &&
                  !range.collapsed &&
                  range.toString() === content,
              });
              return;
            }
          }
          event.preventDefault();
        }}
      >
        <div className="contents">{children}</div>
      </Menu.Trigger>
      {target && (
        <Menu.Portal>
          <Menu.Content
            className="menu text-menu"
            aria-label="文本操作"
            collisionPadding={8}
          >
            {field && !field.readOnly && field.type !== "password" && (
              <Menu.Item disabled={!copyable} onSelect={() => edit("cut")}>
                <Scissors />
                剪切<kbd>Ctrl + X</kbd>
              </Menu.Item>
            )}
            {field?.type !== "password" && (
              <Menu.Item disabled={!copyable} onSelect={() => edit("copy")}>
                <Copy />
                复制<kbd>Ctrl + C</kbd>
              </Menu.Item>
            )}
            {field && !field.readOnly && (
              <Menu.Item onSelect={() => edit("paste")}>
                <ClipboardPaste />
                粘贴<kbd>Ctrl + V</kbd>
              </Menu.Item>
            )}
            {field && (
              <Menu.Item onSelect={() => edit("select")}>
                <TextSelect />
                全选<kbd>Ctrl + A</kbd>
              </Menu.Item>
            )}
            {copyable && saveSelection && (
              <>
                <Menu.Separator />
                <Menu.Item onSelect={() => save(false)}>
                  <FilePlus2 />
                  保存为提示词
                </Menu.Item>
                <Menu.Item onSelect={() => save(true)}>
                  <MessageSquarePlus />
                  保存为快捷追问
                </Menu.Item>
              </>
            )}
          </Menu.Content>
        </Menu.Portal>
      )}
    </Menu.Root>
  );
}
