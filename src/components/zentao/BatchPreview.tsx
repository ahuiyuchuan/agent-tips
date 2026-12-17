/**
 * 批量预览只消费面板选择，填写字段与工作台相互隔离。合并复制始终需要明确确认。
 * @author ahui
 */
import { useState } from "react";
import { Copy } from "lucide-react";
import { Modal } from "../ui";
import { SegmentedControl } from "../ui/segmented-control";
import { PromptFields } from "../PromptFields";
import { Preview } from "../Composer";
import { linkKey, notesKey, type Prompt } from "../../lib/prompts";
import { renderBatch, type Batch, type Kind } from "../../lib/zentao";
import type { TicketCopy } from "./TicketPrompt";
import type { Zen } from "../../hooks/useZentao";

/** 打开后以当时的列表代次为准，刷新、失效、权限变化时不可继续复制旧预览。 */
export function BatchPreview({
  batch,
  primary,
  library,
  zen,
  copy,
  close,
  busy,
}: {
  batch: Batch;
  primary: Prompt[];
  library: Prompt[];
  zen: Zen;
  copy: TicketCopy;
  close: () => void;
  busy: boolean;
}) {
  const [mode, setMode] = useState<Kind | "all">(
    batch.secondary.length ? "task" : "all",
  );
  const [invalidField, setInvalidField] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});

  const [confirm, setConfirm] = useState<"discard" | "merge">();
  const result = renderBatch(
    primary,
    { ...values, [notesKey]: zen.supplement },
    batch,
    library,
    mode,
  );
  const selected = batch.items.filter((t) => mode === "all" || mode === t.kind);
  const stale =
    !zen.data ||
    batch.items.some((t) => t.warning) ||
    zen.expired ||
    zen.busy ||
    !!zen.error;
  const blocked =
    busy ||
    stale ||
    !!result.errors.length ||
    result.conflict ||
    !result.text.trim();
  const cancel = () => {
    if (busy) return;
    if (Object.values(values).some(Boolean)) setConfirm("discard");
    else close();
  };
  const submit = () => {
    if (blocked) return;
    if (result.missing.length) {
      setInvalidField(result.missing[0]);
      document.getElementById("batch-" + result.missing[0])?.focus();
      return;
    }
    if (batch.secondary.length && mode === "all" && !confirm) {
      setConfirm("merge");
      return;
    }
    setConfirm(undefined);
    const title =
      batch.secondary.length && mode === "all"
        ? "任务与 Bug"
        : selected[0].kind === "task"
          ? "禅道任务"
          : "禅道 Bug";
    copy(title + " · " + selected.length + " 条", result.text, selected);
  };
  return (
    <Modal title="已选工单预览" wide close={cancel}>
      {!!batch.secondary.length && (
        <SegmentedControl
          label="批量预览分组"
          className="stage-list self-start mb-2"
          value={mode}
          onValueChange={setMode}
          items={[
            { value: "task", label: "任务" },
            { value: "bug", label: "Bug" },
            { value: "all", label: "合并" },
          ]}
        />
      )}
      <div className="scroll shortcut-content">
        <PromptFields
          prefix="batch-"
          invalidField={invalidField}
          values={values}
          setField={(k, v) => {
            if (k === invalidField && v.trim()) setInvalidField(undefined);
            setValues((old) => ({ ...old, [k]: v }));
          }}
          result={{
            ...result,
            fields: result.fields.filter((k) => k !== linkKey),
          }}
        />
        <div className="shortcut-preview">
          <Preview text={result.text} segments={result.segments} />
        </div>
      </div>
      <div className="buttons mt-3">
        <span className="mr-auto text-caption muted" role="status">
          {stale
            ? zen.busy
              ? "正在核实工单…"
              : zen.error ||
                (zen.expired ? "正在自动核实工单…" : "工单发生变化，请返回核实")
            : (result.errors[0] ??
              (result.conflict
                ? "组合存在分析与修改冲突，请更换"
                : result.missing.length
                  ? "请填写" + result.missing.join("、")
                  : "仅复制当前分组，不会修改工作台"))}
        </span>
        {zen.error && (
          <button
            className="btn"
            disabled={busy || zen.busy}
            onClick={() => zen.load("refresh")}
          >
            刷新核实
          </button>
        )}
        <button className="btn" onClick={cancel}>
          返回选择
        </button>
        <button className="btn primary" disabled={blocked} onClick={submit}>
          <Copy />
          复制预览 · {selected.length} 条
        </button>
      </div>
      {confirm && (
        <Modal
          title={
            confirm === "merge"
              ? "合并复制任务和 Bug？"
              : "放弃预览中填写的变量？"
          }
          close={() => setConfirm(undefined)}
        >
          <p className="muted mb-4">
            {confirm === "merge"
              ? "将同时复制两组内容，请确认处理范围。"
              : "面板勾选、单项说明和整批说明都会保留。"}
          </p>
          <div className="buttons">
            <button
              data-initial-focus
              className="btn"
              onClick={() => setConfirm(undefined)}
            >
              取消
            </button>
            <button
              className="btn inverse"
              disabled={confirm === "merge" && blocked}
              onClick={confirm === "merge" ? submit : close}
            >
              {confirm === "merge" ? "合并复制" : "放弃填写"}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
