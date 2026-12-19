/**
 * 文件选择、拖入、手动粘贴和行分享的统一入口。只在用户明确操作后接触文件及剪贴板，
 * 正常输入框的粘贴不经过此处。通过单次互斥避免连续拖入覆盖未提交的预览。
 * @author ahui
 */
import { useEffect, useRef, useState } from "react";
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
export function useImportExport(data: Library, busy: boolean) {
  const [transfer, setTransfer] = useState<Transfer>();
  const [drag, setDrag] = useState(false);
  const pending = useRef(false);
  const state = useRef(false);
  state.current = busy || !!transfer;
  const open = (mode: TransferMode) => setTransfer({ mode });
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
      try {
        await navigator.clipboard.writeText(raw);
        toast.success("已复制可导入的分享内容");
      } catch {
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
      snapshot: { id, name: name.slice(0, 80), ids: [...ids] },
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
        const raw =
          typeof input === "string"
            ? await invoke<string>("read_package", { path: input })
            : await readLocal(input);
        if (!active || state.current || document.querySelector("[role=dialog]"))
          return;
        const name = typeof input === "string" ? input : input.name;
        setTransfer({
          mode: /-backup\.json$/i.test(name) ? "restore" : "import",
          raw,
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
    share,
    shareWorkspace,
    drag,
    close: () => setTransfer(undefined),
  };
}
