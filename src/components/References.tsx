/**
 * 提示词编辑器、补充描述、实时预览和历史共用文件引用。只展示和定位，绝不下载、上传或执行外部文本。
 * @author ahui
 */
import { writeClipboardText } from "../lib/clipboard";
import {
  useId,
  useRef,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
import * as Menu from "@radix-ui/react-context-menu";
import {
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
  type MaterialKind,
  chooseMaterials,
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

/** 同一标题操作兼顾资料字段的单值替换与正文的选区插入。输入或目标变化后丢弃旧选择。 */
export function MaterialButton({
  area,
  value,
  change,
  kind,
  disabled,
  workbench = false,
}: {
  area?: RefObject<HTMLTextAreaElement>;
  value?: string;
  change: (value: string) => void;
  kind?: MaterialKind;
  disabled?: boolean;
  /** 仅快捷组合左侧工作台的标题操作使用文字样式。 */
  workbench?: boolean;
}) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const epoch = useRef(0);
  useLayoutEffect(
    () => () => {
      epoch.current++;
    },
    [value, kind, disabled],
  );
  const pick = async () => {
    const node = area?.current;
    if ((area && !node) || busy.current) return;
    const previous = node?.value;
    const start = node?.selectionStart ?? 0;
    const end = node?.selectionEnd ?? 0;
    const request = epoch.current;
    busy.current = true;
    setPending(true);
    try {
      const selections = await chooseMaterials(!!area, kind);
      if (
        !selections.length ||
        epoch.current !== request ||
        !button.current?.isConnected ||
        button.current.closest("[hidden]")
      )
        return;
      if (
        !node &&
        (selections.length !== 1 || (kind && selections[0].kind !== kind))
      ) {
        toast.error(
          kind === "folder"
            ? "请选择文件夹"
            : kind === "file"
              ? "请选择文件"
              : "请选择一项资料",
        );
        return;
      }
      if (!node) {
        change(selections[0].path);
        return;
      }
      if (!node.isConnected || area?.current !== node) return;
      if (
        node.value !== previous ||
        node.selectionStart !== start ||
        node.selectionEnd !== end
      ) {
        toast.info("正文已变化，请重新选择插入位置");
        return;
      }
      const result = insertReferences(
        node.value,
        start,
        end,
        selections.map((item) => item.path),
      );
      change(result.text);
      requestAnimationFrame(() => {
        if (!node.isConnected || node.value !== result.text) return;
        node.focus();
        node.setSelectionRange(result.caret, result.caret);
      });
    } catch (err) {
      // 选择器错误属于一次操作反馈，不在字段标题行追加内容或挤压右侧按钮。
      if (
        request === epoch.current &&
        button.current?.isConnected &&
        !button.current.closest("[hidden]")
      )
        toast.error(message(err));
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  };
  return (
    <>
      <HoverTip
        content={
          "选择本地资料。" +
          (area
            ? "在光标处插入路径，可多选文件"
            : kind === "folder"
              ? "此字段只接受文件夹"
              : kind === "file"
                ? "此字段只接受文件"
                : "在同一窗口中选择文件或文件夹")
        }
      >
        <button
          className={workbench ? "mini" : "btn"}
          type="button"
          ref={button}
          disabled={disabled || pending}
          aria-busy={pending}
          onMouseDown={(event) => event.preventDefault()}
          onClick={pick}
        >
          选择本地资料
        </button>
      </HoverTip>
    </>
  );
}

/** 独立说明栏与工作台共用路径插入方式。只展示用户在本栏填写的引用。 */
export function NoteField({
  label,
  value,
  change,
  placeholder,
  accessibleName,
  rows = 2,
  disabled,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  placeholder: string;
  accessibleName?: string;
  rows?: number;
  disabled?: boolean;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  return (
    <>
      <div className="label field-heading mt-2">
        <label htmlFor={id}>{label}</label>
        <div className="field-actions">
          <MaterialButton
            area={area}
            value={value}
            change={change}
            disabled={disabled}
          />
        </div>
      </div>
      <textarea
        id={id}
        ref={area}
        className="field"
        rows={rows}
        aria-label={accessibleName ?? label}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
      />
      {!disabled && <ReferenceList text={value} change={change} />}
    </>
  );
}

type LinkProps = {
  kind?: MaterialKind;
  context?: string;
  path: string;
  state: FileState;
  refresh: () => void;
  replace?: (path: string) => void;
  inline?: boolean;
};
/** 默认定位，直接打开仅出现在右键菜单中，菜单也支持 Shift + F10。 */
export function ReferenceLink({
  path,
  context,
  state,
  refresh,
  replace,
  inline,
  kind,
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
    [path, kind, context],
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
    const request = pathEpoch.current;
    try {
      const [selection] = await chooseMaterials(false, kind);
      if (
        selection &&
        request === pathEpoch.current &&
        !trigger.current?.closest("[hidden]")
      ) {
        if (kind && selection.kind !== kind)
          return toast.error(kind === "folder" ? "请选择文件夹" : "请选择文件");
        replaceNow.current?.(selection.path);
      }
    } catch (err) {
      if (request === pathEpoch.current) toast.error(message(err));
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
                重新关联资料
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
  kind,
  text,
  change,
}: {
  kind?: MaterialKind;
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
            context={text}
            kind={kind}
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
