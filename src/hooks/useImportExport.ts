/**
 * 文件选择、拖入、手动粘贴和行分享的统一入口。只在用户明确操作后接触文件及剪贴板，
 * 正常输入框的粘贴不经过此处。通过单次互斥避免连续拖入覆盖未提交的预览。
 * @author ahui
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { toast } from "sonner";
import {
  buildBackup,
  buildShare,
  checkPackageSize,
  parsePackage,
  encodePackage,
  shareReview,
  type Selection,
  type Transfer,
  type TransferMode,
} from "../lib/packages";
import type { Library } from "../lib/prompts";
import { writeClipboardText } from "../lib/clipboard";

const supported = (name: string) =>
  /\.agenttips(?:-backup)?\.json$/i.test(name);
export const reason = (err: unknown) =>
  typeof err === "string"
    ? err
    : err instanceof Error && err.name === "Error"
      ? err.message
      : "操作失败，请检查权限、文件格式和可用空间。";
/** 调试页只读取显式选择或拖入的文件，UTF-8 解码错误不替换为乱码。 */
export async function readLocal(file: File) {
  if (!supported(file.name)) throw Error("请选择 Agent Tips 分享或备份文件。");
  const personal = /-backup\.json$/i.test(file.name);
  checkPackageSize(file.size, personal);
  const bytes = await file.arrayBuffer();
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Error("文件编码错误，请使用 UTF-8。");
  }
  if (
    bytes.byteLength !== file.size ||
    (parsePackage(raw).type === "backup") !== personal
  )
    throw Error("文件已变化或类型与扩展名不符，请重新选择。");
  return raw;
}
/** 文件选择和拖入共用一份只读复核逻辑。取消选择不替换已有预览。 */
export async function openPackage(input: File | string | null) {
  if (input !== null && typeof input !== "string") {
    return { raw: await readLocal(input), reread: () => readLocal(input) };
  }
  const read = (path: string | null) =>
    invoke<[string, string] | null>("read_package", { path });
  const selected = await read(input);
  if (!selected) return null;
  const [raw, path] = selected;
  return {
    raw,
    reread: async () => {
      const result = await read(path);
      if (!result) throw Error("请重新选择备份文件。");
      return result[0];
    },
  };
}
/** 系统保存取消返回 false。调试页使用下载，不将保存请求发到网络。 */
export async function saveLocal(name: string, body: string) {
  if (isTauri()) return invoke<boolean>("save_package", { name, body });
  const address = URL.createObjectURL(
    new Blob([body], { type: "application/json;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = address;
  a.download = name;
  try {
    a.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(address), 30000);
  }
  return true;
}
/**
 * 恢复可能移除整条项目规则，安全副本必须能独立找回原资料，不能沿用个人导出的默认勾选项。
 * @param data 恢复前的本机库，包含将被替换的历史和规则。
 * @returns 桌面端的安全副本路径或浏览器本地存储键。
 * @throws 编码校验、写入或回读失败时拒绝恢复，保留原库。
 */
export async function safetyBackup(data: Library) {
  const body = encodePackage(buildBackup(data, true, true, true));
  if (isTauri()) return invoke<string>("safety_backup", { body });
  const key = "agent-tips.safety." + crypto.randomUUID();
  localStorage.setItem(key, body);
  if (localStorage.getItem(key) !== body)
    throw Error("安全备份校验失败，未恢复。");
  return key;
}
/**
 * 传输预览和原选择使用不同阅读位置。在弹窗内部换步时焦点跟随摘要或返回目标，
 * 不对用户正在填写的路径变量、冲突决定或文件重试重新定位。
 * @param preview 当前已呈现可复核的导入或分享内容。
 * @param busy 读文件及解除控件锁定期间须等原操作结束，不能聚焦禁用项。
 * @returns 正文、返回焦点和分享选择位置。仅在同一次传输内保留，关闭后不持久化。
 */
export function useTransferStep(preview: boolean, busy: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previous = useRef(preview);
  const position = useRef({ outer: 0, list: 0 });
  const remember = () => {
    const panel = body.current;
    if (panel)
      position.current = {
        outer: panel.scrollTop,
        list: panel.querySelector(".transfer-list")?.scrollTop ?? 0,
      };
  };
  useLayoutEffect(() => {
    const panel = body.current;
    if (!panel || busy || previous.current === preview) return;
    previous.current = preview;
    if (preview) {
      panel.scrollTop = 0;
      panel
        .querySelector<HTMLElement>(".transfer-summary")
        ?.focus({ preventScroll: true });
      return;
    }
    panel.scrollTop = position.current.outer;
    const list = panel.querySelector(".transfer-list");
    if (list) list.scrollTop = position.current.list;
    const target =
      panel.querySelector<HTMLTextAreaElement>("textarea:not([readonly])") ??
      back.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [preview, busy]);
  return { body, back, remember };
}

/**
 * 分享与导入共用传输入口。切换页面仅取消待处理的直接复制，不影响用户已确认的文件操作。
 * @param data 当前工作台可供分享的模板与组合。
 * @param busy 存在尚未完成的写入或传输时禁止重入。
 * @param page 当前可见页面或页签的名称，仅用来辨别发起分享时的操作范围。
 * @returns 文件拖入和传输面板状态，以及分享、导入和恢复入口。
 */
export function useImportExport(data: Library, busy: boolean, page: string) {
  const [transfer, setTransfer] = useState<Transfer>();
  const [drag, setDrag] = useState(false);
  const pending = useRef(false);
  const state = useRef(false);
  state.current = busy || !!transfer;
  // 已交给系统的写入无法撤销；切页后即使回到原处，也不能继续降级复制或弹出旧预览。
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current++;
    },
    [data, page],
  );
  const open = (mode: TransferMode) => setTransfer({ mode });
  /** 本机列表只提供已读取的个人安全副本。格式、恢复范围和覆盖确认仍由恢复面板统一处理。 */
  const previewPersonal = (raw: string, reread: () => Promise<string>) => {
    if (pending.current || transfer)
      throw Error("请先完成正在处理的分享或导入。");
    setTransfer({ mode: "restore", raw, reread });
  };
  const share = async (selection: Selection, file = false) => {
    if (pending.current || state.current) return;
    pending.current = true;
    try {
      const pack = buildShare(data, selection);
      const raw = encodePackage(pack);
      const check = shareReview(pack);
      if (
        file ||
        raw.length > 6000 ||
        check.files.length ||
        check.risks.length
      ) {
        setTransfer({ mode: "export", selection, file });
        return;
      }
      const request = generation.current;
      const valid = () => generation.current === request && !state.current;
      try {
        await writeClipboardText(raw, valid);
        if (valid()) toast.success("已复制可导入的分享内容");
      } catch {
        if (!valid()) return;
        setTransfer({
          mode: "export",
          selection,
          error: "剪贴板不可用，可重试、手动复制或导出文件。",
        });
      }
    } catch (e) {
      toast.error(reason(e));
    } finally {
      pending.current = false;
    }
  };
  /**
   * 将工作台当前顺序作为临时组合打开分享预览，复用依赖收集和风险检查。
   * 快照只存在于当前 Dialog 状态，关闭后不会写入用户组合库。
   * @param ids 当前工作台顺序，第一项为主提示词。
   * @param name 预填的分享名称，用户可在预览中修改。
   * @param file 初始高亮文件导出操作。
   */
  const shareWorkspace = (ids: string[], name: string, file = false) => {
    if (!ids.length || pending.current || state.current) return;
    const id = "workspace-" + crypto.randomUUID();
    setTransfer({
      mode: "export",
      selection: { prompts: [], combos: [id], shortcuts: [] },
      // 与名称建议相同，UTF-16 截断不能保留半个补充平面字符。
      snapshot: {
        id,
        name: name.slice(0, 80).replace(/[\uD800-\uDBFF]$/, ""),
        ids: [...ids],
      },
      file,
    });
  };
  useEffect(() => {
    let active = true;
    const drop = async (input: File | string) => {
      setDrag(false);
      if (
        pending.current ||
        state.current ||
        document.querySelector("[role=dialog],[role=menu],[role=listbox]")
      ) {
        toast.info("请先结束当前菜单或弹窗，再导入分享文件。");
        return;
      }
      pending.current = true;
      try {
        const opened = await openPackage(input);
        if (!opened) return;
        if (!active || state.current || document.querySelector("[role=dialog]"))
          return;
        const name = typeof input === "string" ? input : input.name;
        setTransfer({
          mode: /-backup\.json$/i.test(name) ? "restore" : "import",
          ...opened,
        });
      } catch (e) {
        if (active) toast.error(reason(e));
      } finally {
        pending.current = false;
      }
    };
    const handle = (files: (File | string)[]) => {
      setDrag(false);
      const packs = files.filter((f) =>
        supported(typeof f === "string" ? f : f.name),
      );
      if (!packs.length) return;
      if (files.length !== 1) {
        toast.info("请一次拖入一个分享或备份文件");
        return;
      }
      void drop(packs[0]);
    };
    const over = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      const items = Array.from(e.dataTransfer?.items ?? []);
      const hasPackage =
        files.some((file) => supported(file.name)) ||
        items.some(
          (item) =>
            item.kind === "file" && supported(item.getAsFile()?.name ?? ""),
        );
      if (hasPackage) {
        e.preventDefault();
        setDrag(true);
      }
    };
    const leave = () => setDrag(false);
    const dropped = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.some((file) => supported(file.name))) return;
      e.preventDefault();
      handle(files);
    };
    if (isTauri()) {
      // Tauri 原生拖入会拦截 WebView 的 DOM drop，不能仅依赖浏览器事件。
      let off: (() => void) | undefined;
      try {
        void getCurrentWebview()
          .onDragDropEvent(({ payload: p }) => {
            if (!active) return;
            if (p.type === "enter") setDrag(p.paths.some(supported));
            if (p.type === "leave") leave();
            if (p.type === "drop") handle(p.paths);
          })
          .then((fn) => {
            if (active) off = fn;
            else fn();
          })
          .catch(() => {});
      } catch {
        /* 非桌面测试容器没有 WebView，仍可通过显式导入入口处理。 */
      }
      return () => {
        active = false;
        off?.();
      };
    }
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", dropped);
    return () => {
      active = false;
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", dropped);
    };
  }, []);
  return {
    transfer,
    open,
    previewPersonal,
    share,
    shareWorkspace,
    drag,
    close: () => setTransfer(undefined),
  };
}
