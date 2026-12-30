/**
 * 全局搜索、片段过滤和弹层内检索统一使用相同的图标、清除动作和键盘反馈。
 * @author ahui
 */
import { Search, X } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { IconButton } from "./HoverTip";

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  shortcut?: string;
  autoFocus?: boolean;
  inputRef?: React.RefObject<HTMLInputElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/** Esc 优先清空当前关键字，第二次交给所在弹窗。搜索框里的 Enter 不能意外触发外层表单提交。 */
export function SearchInput({
  value,
  onChange,
  placeholder,
  className = "",
  shortcut,
  autoFocus,
  inputRef,
  onKeyDown,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? input;
  const clear = () => {
    onChange("");
    ref.current?.focus({ preventScroll: true });
  };
  return (
    <div className={"search " + className} role="search">
      <Search aria-hidden="true" />
      <input
        ref={ref}
        autoFocus={autoFocus}
        value={value}
        spellCheck={false}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          // 模态框会在捕获阶段拦截带关键词的 Esc，搜索框仍需先执行自身的清空动作。
          if (
            event.key === "Escape" &&
            (event.repeat ||
              event.ctrlKey ||
              event.altKey ||
              event.metaKey ||
              event.shiftKey)
          )
            return;
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            event.preventDefault();
            clear();
            return;
          }
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (
            event.key === "Enter" &&
            !(
              (event.ctrlKey || event.metaKey) &&
              event.currentTarget.closest(".workspace")
            )
          )
            event.preventDefault();
        }}
      />
      {value ? (
        <IconButton title="清空搜索内容" onClick={clear}>
          <X />
        </IconButton>
      ) : (
        shortcut && <kbd>{shortcut}</kbd>
      )}
    </div>
  );
}

/** 使用 React 文本节点高亮关键词，不把正文作为 HTML 执行。 */
export function Highlight({ text, query }: { text: string; query: string }) {
  // 搜索仍匹配完整长文本；避免把大段粘贴内容编译成逐行正则，或因拆分超长关键字抛错。
  if (query.length > 256) return text;
  const words = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!words.length) return text;
  const expression = new RegExp(
    "(" +
      words
        .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|") +
      ")",
    "giu",
  );
  return text
    .split(expression)
    .map((part, index) =>
      words.some(
        (word) => word.toLocaleLowerCase() === part.toLocaleLowerCase(),
      ) ? (
        <mark key={index}>{part}</mark>
      ) : (
        part
      ),
    );
}
