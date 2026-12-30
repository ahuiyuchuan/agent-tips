/**
 * 分享、备份及恢复共用一个应用内 Dialog。内部选择、对比和二次确认由对应步骤管理。
 * @author ahui
 */
import { useRef } from "react";
import { Modal } from "../ui";
import { ExportPanel } from "./ExportPanel";
import { ImportPanel, type ImportProps } from "./ImportPanel";

/** 从选取文件到完成写入，只有实际处理期间锁定关闭按钮、Esc 和遮罩。 */
export function TransferDialog(props: ImportProps) {
  const { data, transfer, busy, run, close } = props;
  const requestClose = useRef<() => void>(null);
  const personal = transfer.mode === "backup";
  const title = personal
    ? "创建个人备份"
    : transfer.mode === "restore"
      ? "恢复个人备份"
      : transfer.mode === "export"
        ? "分享提示词及组合"
        : "导入提示词及组合";
  return (
    <Modal
      wide
      title={title}
      close={() => (requestClose.current ?? close)()}
      locked={busy}
    >
      {transfer.mode === "import" || transfer.mode === "restore" ? (
        <ImportPanel {...props} requestClose={requestClose} />
      ) : (
        <ExportPanel {...{ data, transfer, busy, run, close }} />
      )}
    </Modal>
  );
}
