/**
 * 分享、备份及恢复共用一个应用内 Dialog。内部选择、对比和二次确认由对应步骤管理。
 * @author ahui
 */
import type { Library } from "../../lib/prompts";
import type { Transfer } from "../../lib/packages";
import { Modal } from "../ui";
import { ExportPanel, type Job } from "./ExportPanel";
import { ImportPanel } from "./ImportPanel";
export function TransferDialog({
  data,
  transfer,
  busy,
  run,
  close,
  revision,
  save,
  active,
  hasDraft,
  create,
  view,
}: {
  data: Library;
  transfer: Transfer;
  busy: boolean;
  run: Job;
  close: () => void;
  revision: number;
  save: (data: Library, restore: boolean, done: () => void) => void;
  active: string[];
  hasDraft: boolean;
  create: (body: string) => void;
  view: (ids?: string[]) => void;
}) {
  const personal = transfer.mode === "backup";
  const title = personal
    ? "创建个人备份"
    : transfer.mode === "restore"
      ? "恢复个人备份"
      : transfer.mode === "export"
        ? "分享提示词及组合"
        : "导入提示词及组合";
  return (
    <Modal wide title={title} close={close}>
      {transfer.mode === "import" || transfer.mode === "restore" ? (
        <ImportPanel
          {...{
            data,
            transfer,
            busy,
            run,
            close,
            revision,
            save,
            active,
            hasDraft,
            create,
            view,
          }}
        />
      ) : (
        <ExportPanel {...{ data, transfer, busy, run, close }} />
      )}
    </Modal>
  );
}
