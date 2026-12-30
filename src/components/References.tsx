/**
 * 提示词编辑器、补充描述、实时预览和历史共用文件引用。只展示和定位，绝不下载、上传或执行外部文本。
 * @author ahui
 */
import { flushSync } from "react-dom";
import { showCaret } from "./ui/preview-position";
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
  guardLayerEscape,
  guardMenuAction,
  openContextMenu,
} from "./ui/menu-keys";
import { rowLabels } from "./ui/row-labels";
import {
  FolderOpen,
  FileText,
  Copy,
  RefreshCw,
  Unlink,
  FileImage,
  Replace,
  Pencil,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  type MaterialKind,
  chooseMaterials,
  descriptions,
  insertReferences,
  pathsIn,
  replaceReference,
  type FileState,
} from "../lib/references";
import { useReferences } from "../hooks/useReferences";
import { useListFocus } from "../hooks/useRowAnchor";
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
  reconnect = false,
  disabled,
  workbench = false,
}: {
  area?: RefObject<HTMLTextAreaElement>;
  value?: string;
  change: (value: string) => void;
  kind?: MaterialKind;
  /** 失效字段沿用原按钮和原生单选，不重复创建文件选择入口。 */
  reconnect?: boolean;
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
      // 和模板变量插入一致。系统选择器完成时 React 可能还在批处理，下一帧并不保证受控值已经更新。
      // 在同一次用户操作内提交正文并定位。后续输入无需再等待一帧，也不能把焦点从另一栏拉回来。
      flushSync(() => change(result.text));
      if (
        !node.isConnected ||
        area?.current !== node ||
        node.value !== result.text ||
        node.closest("[hidden]")
      )
        return;
      const active = document.activeElement;
      if (
        active === button.current ||
        active === document.body ||
        active === node
      ) {
        node.focus({ preventScroll: true });
        showCaret(node, result.caret);
      } else node.setSelectionRange(result.caret, result.caret);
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
          (reconnect ? "重新关联资料。" : "选择本地资料。") +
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
          // 系统窗口取消后保留键盘入口。提交互斥由 pick 的同步锁负责，不通过失焦防重。
          disabled={disabled}
          aria-disabled={pending || undefined}
          aria-busy={pending}
          onMouseDown={(event) => event.preventDefault()}
          onClick={pick}
        >
          {reconnect ? "重新关联资料" : "选择本地资料"}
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

/** 标签只取末级名称，重新关联、定位和移除始终按完整原路径处理。 */
function fileName(path: string) {
  return path.split(/[\\/]/).at(-1) || path;
}

type LinkProps = {
  /** 仅同名索引项才附加可见顺序。原文里的可点击链接已经显示完整路径。 */
  rowLabel?: string;
  kind?: MaterialKind;
  /** 输入内容和来源分开比较，同一正文换字段也必须丢弃在途选择结果。 */
  context?: string;
  sourceKey?: string;
  path: string;
  state: FileState;
  /** 批次失败与从未检查分开显示。超限时只有改变可见范围才可能恢复。 */
  failed?: boolean;
  limited?: boolean;
  refresh: () => void;
  replace?: (path: string) => void;
  /** 正文属于已保存模板时只打开对应编辑器，不能绕开保存和关联影响确认。 */
  editSource?: () => void;
  inline?: boolean;
};
/** 默认定位，直接打开仅出现在右键菜单中，菜单也支持 Shift + F10。 */
export function ReferenceLink({
  path,
  rowLabel,
  context,
  sourceKey,
  state,
  failed,
  limited,
  refresh,
  replace,
  editSource,
  inline,
  kind,
}: LinkProps) {
  const missing = ["missing", "denied", "unsupported"].includes(state);
  const status =
    state === "unknown"
      ? isTauri()
        ? failed
          ? "检查失败"
          : "尚未检查"
        : "桌面端可检查"
      : descriptions[state];
  const remedy = replace
    ? "重新关联资料"
    : editSource
      ? "编辑提示词中的路径"
      : "此处只读，请在原输入框修正路径，或右键复制路径";
  const action = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pathEpoch = useRef(0);
  // 行内预览按文字位置复用组件，原位置有可能先换路径再换回。每次替换都撤销旧复制。
  useLayoutEffect(
    () => () => {
      pathEpoch.current++;
    },
    [path, kind, context, sourceKey],
  );
  // 路径复制、系统定位与重新关联使用同一个入口身份。迟到的失败也不能替新字段触发重查。
  const current = (request: number) =>
    request === pathEpoch.current &&
    !!trigger.current?.isConnected &&
    !trigger.current.closest("[hidden]");
  const copyPath = async () => {
    if (action.current) return;
    action.current = true;
    const request = pathEpoch.current;
    try {
      await writeClipboardText(path, () => current(request));
      if (current(request)) toast.success("已复制路径");
    } catch {
      if (current(request)) toast.error("复制失败，请检查剪贴板权限");
    } finally {
      action.current = false;
    }
  };
  const replaceNow = useRef(replace);
  useLayoutEffect(() => {
    replaceNow.current = replace;
    return () => {
      replaceNow.current = undefined;
    };
  }, [replace]);
  const name = fileName(path);
  const duplicate = !!rowLabel && rowLabel !== name;
  const hint =
    missing && replace
      ? "重新关联资料"
      : missing || state === "locationOnly" || state === "unknown"
        ? status
        : "";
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
    const request = pathEpoch.current;
    try {
      await invoke("open_reference", { path, direct });
    } catch (err) {
      if (current(request)) {
        toast.error(message(err));
        refresh();
      }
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
      if (selection && current(request) && replaceNow.current) {
        if (kind && selection.kind !== kind)
          return toast.error(kind === "folder" ? "请选择文件夹" : "请选择文件");
        // 在同一位置还原了文件时，原文无需改写。已有的窗口回焦检查和此处重查会合并。
        if (selection.path === path) refresh();
        else replaceNow.current(selection.path);
      }
    } catch (err) {
      if (current(request)) toast.error(message(err));
    } finally {
      action.current = false;
    }
  };
  return (
    <Menu.Root>
      <HoverTip
        content={
          (duplicate ? path + " · " : "") +
          status +
          " · " +
          (missing ? remedy + "，右键更多操作" : "点击定位，右键更多操作")
        }
      >
        <Menu.Trigger asChild>
          <button
            ref={trigger}
            aria-label={
              duplicate
                ? [rowLabel, hint].filter(Boolean).join(" · ")
                : undefined
            }
            aria-haspopup="menu"
            aria-keyshortcuts="Shift+F10 ContextMenu"
            onKeyDown={openContextMenu}
            type="button"
            className={
              "file-link " +
              (inline ? "inline-reference " : "") +
              (missing ? "danger" : "")
            }
            onClick={() => {
              if (!missing) void open(false);
              else if (replace) void reconnect();
              else if (editSource) editSource();
              else toast.info(remedy);
            }}
          >
            {!inline && <Icon />}
            {inline ? (
              path
            ) : (
              <>
                <span className="truncate">{name}</span>
                {hint && <small>{hint}</small>}
              </>
            )}
          </button>
        </Menu.Trigger>
      </HoverTip>
      <Menu.Portal>
        <Menu.Content
          className="menu file-menu"
          collisionPadding={8}
          onEscapeKeyDown={guardLayerEscape}
          onKeyDownCapture={guardMenuAction}
        >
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
          <Menu.Item disabled={!isTauri() || limited} onSelect={refresh}>
            <RefreshCw />
            重新检查
          </Menu.Item>
          {editSource && (
            <Menu.Item onSelect={editSource}>
              <Pencil />
              编辑提示词中的路径
            </Menu.Item>
          )}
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
  const { paths, states, refresh, error, pending, limited } =
    useReferences(text);
  const list = useRef<HTMLDivElement>(null);
  const focusAfterChange = useListFocus();
  if (!paths.length) return null;
  const rows = paths.map((path) => ({ path, name: fileName(path) }));
  const label = rowLabels(rows);
  const replace = (path: string, value: string) => {
    const next = replaceReference(text, path, value);
    if (next === text) return;
    const active = document.activeElement;
    // 菜单收起、系统选择器返回和失效项直接重连可能先后移除原触发点。
    // 回到对应输入时以列表前的编辑控件为准，不能跨到另一个说明栏。用户已切走则保持新焦点。
    if (
      active === document.body ||
      list.current?.contains(active) ||
      active?.closest(".file-menu")
    ) {
      const field = list.current?.previousElementSibling;
      focusAfterChange(() => {
        // 重连可与既存路径重合。按更新后的完整路径找回去重项，不能沿用旧序号或文件名。
        const position = value ? pathsIn(next).indexOf(value) : -1;
        const target = list.current?.querySelectorAll<HTMLButtonElement>(
          ".file-chips button.file-link",
        )[position];
        return (
          target ??
          (field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement
            ? field
            : null)
        );
      });
    }
    change(next);
  };
  return (
    <div ref={list} className="file-list">
      <div className="flex items-center gap-1">
        <strong>本地引用 · {paths.length}</strong>
        <HelpTip title="文件引用怎么用">
          点击定位文件，右键可打开文件、复制路径或重新关联。移除引用不会删除文件。复制给
          Agent 的是路径文字，不包含文件内容。
        </HelpTip>
        <IconButton
          className="icon ml-auto"
          title="检查文件状态"
          aria-busy={pending}
          disabled={!isTauri() || limited}
          disabledHint={limited ? error : "请在桌面端检查本地文件"}
          onClick={refresh}
        >
          <RefreshCw className={pending ? "animate-spin" : undefined} />
        </IconButton>
      </div>
      {error && (
        <p className="danger text-caption break-words" role="status">
          {error}
        </p>
      )}
      <div className="scroll file-chips">
        {rows.map((row) => (
          <ReferenceLink
            key={row.path}
            rowLabel={label(row)}
            context={text}
            kind={kind}
            path={row.path}
            state={states.get(row.path) ?? "unknown"}
            failed={!!error}
            limited={limited}
            refresh={refresh}
            replace={(value) => replace(row.path, value)}
          />
        ))}
      </div>
    </div>
  );
}
