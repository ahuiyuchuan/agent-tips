/**
 * 桌面编辑菜单只为可编辑文本或页面选区提供操作。文件和工单的专用菜单优先，其他空白处不弹浏览器菜单。
 * @author ahui
 */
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
type Target = { field: Field; start: number; end: number } | { text: string };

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
  const field = target && "field" in target ? target.field : undefined;
  const copyable =
    target &&
    ("text" in target ||
      (target.field.type !== "password" && target.end > target.start));
  const edit = async (action: "copy" | "cut" | "paste" | "select") => {
    if (!target) return;
    try {
      if ("text" in target) {
        await navigator.clipboard.writeText(target.text);
        return;
      }
      const { field, start, end } = target;
      if (!field.isConnected || field.disabled) return;
      if (action === "select") {
        field.focus();
        field.select();
        return;
      }
      const value = field.value;
      if (action !== "paste") {
        if (field.type === "password" || start === end) return;
        await navigator.clipboard.writeText(value.slice(start, end));
        if (action === "copy") return;
      }
      if (field.readOnly) return;
      const input =
        action === "paste" ? await navigator.clipboard.readText() : "";
      if (action === "paste" && !input) {
        toast.info("剪贴板没有文本");
        return;
      }
      // 系统读取可异步完成，期间切换页面或继续输入不能被旧选区覆盖。
      if (!field.isConnected || field.value !== value || field.disabled) {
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
      toast.error("剪贴板操作失败，请使用键盘快捷键");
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
              setTarget({
                field: node,
                start: node.selectionStart,
                end: node.selectionEnd,
              });
              return;
            }
          } else {
            const selection = window.getSelection();
            if (
              node instanceof Node &&
              selection?.rangeCount &&
              !selection.isCollapsed &&
              selection.containsNode(node, true)
            ) {
              setTarget({
                text:
                  node instanceof Element && node.closest(".preview-text")
                    ? selection.getRangeAt(0).toString()
                    : selection.toString(),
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
                <Menu.Item
                  onSelect={() => {
                    if (!target) return;
                    const text =
                      "text" in target
                        ? target.text
                        : target.field.value.slice(target.start, target.end);
                    if (text.trim()) saveSelection(text, false);
                  }}
                >
                  <FilePlus2 />
                  保存为提示词
                </Menu.Item>
                <Menu.Item
                  onSelect={() => {
                    if (!target) return;
                    const text =
                      "text" in target
                        ? target.text
                        : target.field.value.slice(target.start, target.end);
                    if (text.trim()) saveSelection(text, true);
                  }}
                >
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
