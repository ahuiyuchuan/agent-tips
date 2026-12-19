/**
 * 提示词编辑器、补充描述、实时预览和历史共用文件引用。只展示和定位，绝不下载、上传或执行外部文本。
 * @author ahui
 */
import { writeClipboardText } from "../lib/clipboard";
import { useRef, useLayoutEffect, type RefObject } from "react";
import * as Menu from "@radix-ui/react-context-menu";
import {
  Paperclip,
  FolderOpen,
  FileText,
  Copy,
  RefreshCw,
  Unlink,
  FileImage,
  Replace,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  chooseFiles,
  descriptions,
  insertReferences,
  replaceReference,
  type FileState,
} from "../lib/references";
import { useReferences } from "../hooks/useReferences";
import { IconButton, HoverTip } from "./ui/HoverTip";
import { HelpTip } from "./ui/HelpTip";
const message = (error: unknown) =>
  typeof error === "string" ? error : "无法访问文件，请检查路径或权限";

/** 只在文件选择成功时改变文本。弹窗打开期间若来源发生变化，不把旧光标应用到新正文。 */
export function InsertFiles({
  area,
  change,
}: {
  area: RefObject<HTMLTextAreaElement>;
  change: (value: string) => void;
}) {
  const busy = useRef(false);
  const insert = async () => {
    const node = area.current;
    if (!node || busy.current) return;
    const { value, selectionStart, selectionEnd } = node;
    busy.current = true;
    try {
      const paths = await chooseFiles(true);
      if (!paths.length || !node.isConnected) return;
      if (node.value !== value) {
        toast.info("正文已变化，请重新选择插入位置");
        return;
      }
      const result = insertReferences(
        value,
        selectionStart,
        selectionEnd,
        paths,
      );
      change(result.text);
      requestAnimationFrame(() => {
        if (!node.isConnected || node.value !== result.text) return;
        node.focus();
        node.setSelectionRange(result.caret, result.caret);
      });
    } catch (err) {
      toast.error(message(err));
    } finally {
      busy.current = false;
    }
  };
  return (
    <HoverTip content="在光标处插入本地路径，不上传文件">
      <button
        className="mini"
        type="button"
        // 文件选择前保留 textarea 的原始选区，选择器关闭后才能替换正确范围。
        onMouseDown={(event) => event.preventDefault()}
        onClick={insert}
      >
        <Paperclip />
        插入文件或图片
      </button>
    </HoverTip>
  );
}

type LinkProps = {
  path: string;
  state: FileState;
  refresh: () => void;
  replace?: (path: string) => void;
  inline?: boolean;
};
/** 默认定位，直接打开仅出现在右键菜单中，菜单也支持 Shift + F10。 */
export function ReferenceLink({
  path,
  state,
  refresh,
  replace,
  inline,
}: LinkProps) {
  const missing = ["missing", "denied", "unsupported"].includes(state);
  const status =
    state === "unknown"
      ? isTauri()
        ? "尚未核实"
        : "桌面端可检查"
      : descriptions[state];
  const action = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pathEpoch = useRef(0);
  // 行内预览按文字位置复用组件，原位置有可能先换路径再换回。每次替换都撤销旧复制。
  useLayoutEffect(
    () => () => {
      pathEpoch.current++;
    },
    [path],
  );
  const copyPath = async () => {
    const request = pathEpoch.current;
    const valid = () =>
      request === pathEpoch.current &&
      !!trigger.current?.isConnected &&
      !trigger.current.closest("[hidden]");
    try {
      await writeClipboardText(path, valid);
      if (valid()) toast.success("已复制路径");
    } catch {
      if (valid()) toast.error("复制失败，请检查剪贴板权限");
    }
  };
  const replaceNow = useRef(replace);
  useLayoutEffect(() => {
    replaceNow.current = replace;
    return () => {
      replaceNow.current = undefined;
    };
  }, [replace]);
  const name = path.split(/[\\/]/).at(-1) || path;
  const Icon = missing
    ? TriangleAlert
    : state === "folder"
      ? FolderOpen
      : /\.(png|jpe?g|gif|webp|bmp|avif|ico|tiff?)$/i.test(name)
        ? FileImage
        : FileText;
  const open = async (direct: boolean) => {
    if (!isTauri()) {
      toast.info("请在桌面端打开本地文件");
      return;
    }
    if (action.current) return;
    action.current = true;
    try {
      await invoke("open_reference", { path, direct });
    } catch (err) {
      toast.error(message(err));
      refresh();
    } finally {
      action.current = false;
    }
  };
  const reconnect = async () => {
    if (action.current) return;
    action.current = true;
    try {
      const [file] = await chooseFiles(false);
      if (file) replaceNow.current?.(file);
    } catch (err) {
      toast.error(message(err));
    } finally {
      action.current = false;
    }
  };
  return (
    <Menu.Root>
      <HoverTip
        content={
          status +
          " · " +
          (missing ? "右键查看更多操作" : "点击定位，右键更多操作")
        }
      >
        <Menu.Trigger asChild>
          <button
            ref={trigger}
            type="button"
            className={
              "file-link " +
              (inline ? "inline-reference " : "") +
              (missing ? "danger" : "")
            }
            onClick={() => open(false)}
          >
            {!inline && <Icon />}
            {inline ? (
              path
            ) : (
              <>
                <span className="truncate">{name}</span>
                {(missing ||
                  state === "locationOnly" ||
                  state === "unknown") && <small>{status}</small>}
              </>
            )}
          </button>
        </Menu.Trigger>
      </HoverTip>
      <Menu.Portal>
        <Menu.Content className="menu file-menu" collisionPadding={8}>
          <Menu.Label className="muted text-caption p-2 break-all path-label">
            {path}
            <br />
            {status}
          </Menu.Label>
          <Menu.Item
            onSelect={() => open(false)}
            disabled={!isTauri() || missing}
          >
            <FolderOpen />
            {state === "folder" ? "打开文件夹" : "打开所在文件夹"}
          </Menu.Item>
          {state !== "folder" && (
            <Menu.Item disabled={state !== "file"} onSelect={() => open(true)}>
              <FileText />
              打开文件
            </Menu.Item>
          )}
          <Menu.Item onSelect={copyPath}>
            <Copy />
            复制路径
          </Menu.Item>
          <Menu.Item disabled={!isTauri()} onSelect={refresh}>
            <RefreshCw />
            重新检查
          </Menu.Item>
          {replace && (
            <>
              <Menu.Item disabled={!isTauri()} onSelect={reconnect}>
                <Replace />
                重新关联文件
              </Menu.Item>
              <Menu.Item className="danger" onSelect={() => replace("")}>
                <Unlink />
                移除引用
              </Menu.Item>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** 编辑区的引用索引，直接从正文推导，无旧库迁移和失效副本。 */
export function ReferenceList({
  text,
  change,
}: {
  text: string;
  change: (value: string) => void;
}) {
  const { paths, states, refresh } = useReferences(text);
  if (!paths.length) return null;
  return (
    <div className="file-list">
      <div className="flex items-center gap-1">
        <strong>本地引用 · {paths.length}</strong>
        <HelpTip title="文件引用怎么用">
          点击定位文件，右键可打开文件、复制路径或重新关联。移除引用不会删除文件。复制给
          Agent 的是路径文字，不包含文件内容。
        </HelpTip>
        <IconButton
          className="icon ml-auto"
          title="检查文件状态"
          disabled={!isTauri()}
          disabledHint="请在桌面端检查本地文件"
          onClick={refresh}
        >
          <RefreshCw />
        </IconButton>
      </div>
      <div className="scroll file-chips">
        {paths.map((path) => (
          <ReferenceLink
            key={path}
            path={path}
            state={states.get(path) ?? "unknown"}
            refresh={refresh}
            replace={(value) => change(replaceReference(text, path, value))}
          />
        ))}
      </div>
    </div>
  );
}

/** 文档路径变量只存原始路径，包围符由外层模板决定。也允许直接输入目录。 */
export function PathField({
  id,
  name,
  value,
  change,
  required = false,
  invalid = false,
}: {
  id: string;
  name: string;
  value: string;
  change: (value: string) => void;
  required?: boolean;
  invalid?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const pick = async () => {
    try {
      const [file] = await chooseFiles(false);
      if (file && input.current) {
        if (input.current.value === value) change(file);
        else toast.info("路径已变化，请重新选择文件");
      }
    } catch (err) {
      toast.error(message(err));
    }
  };
  return (
    <>
      <div className="flex items-center gap-2">
        <input
          ref={input}
          className="field"
          id={id}
          aria-required={required}
          aria-invalid={invalid}
          placeholder={"请输入" + name}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
        {!name.includes("目录") && (
          <IconButton title="选择本地文件" aria-label="选择文件" onClick={pick}>
            <FolderOpen />
          </IconButton>
        )}
      </div>
      <ReferenceList text={value} change={change} />
    </>
  );
}
