/**
 * 批量预览只消费面板选择，填写字段与工作台相互隔离。合并复制始终需要明确确认。
 * @author ahui
 */
import { TicketReview } from "./TicketList";
import { HoverTip } from "../ui/HoverTip";
import { useUnsaved } from "../../hooks/useUnsaved";
import { useState } from "react";
import { useCopyGuard } from "../../hooks/useCopyGuard";
import { Copy } from "lucide-react";
import { Modal } from "../ui";
import { SegmentedControl } from "../ui/segmented-control";
import { PromptFields } from "../PromptFields";
import { isPassivePreview, Preview } from "../Composer";
import { linkKey, notesKey, type Prompt } from "../../lib/prompts";
import {
  removedTicket,
  renderBatch,
  type Batch,
  type Kind,
} from "../../lib/zentao";
import type { TicketCopy } from "./TicketPrompt";
import type { Zen } from "../../hooks/useZentao";

/** 打开后以当时的列表代次为准，刷新、失效、权限变化时不可继续复制旧预览。 */
export function BatchPreview({
  batch,
  primary,
  library,
  zen,
  copy,
  copyFeedback,
  scopeReview,
  recommendationChanged,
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
  /** 范围变化后保留当前勾选入口，允许重新核对或取消。确认工单不能代替确认业务范围。 */
  scopeReview?: { confirmed: boolean; control: React.ReactNode };
  /** 提示打开预览后项目推荐已变，返回才会展示新的候选。 */
  recommendationChanged?: boolean;
  copyFeedback?: React.ReactNode;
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
  // 选择「合并」后正文可能同时来自任务和 Bug 两组，不能只读取 primary。
  const passive = isPassivePreview(result.segments, library);
  const selected = batch.items.filter((t) => mode === "all" || mode === t.kind);
  const pendingScope = scopeReview && !scopeReview.confirmed;
  const stale =
    !zen.data ||
    zen.restricted ||
    pendingScope ||
    batch.items.some((t) => t.warning) ||
    zen.expired ||
    zen.busy ||
    !!zen.error;
  // 正文、按钮和读屏只给出当前阻塞动作的原因，刷新中用现有忙碌语义，不增加进度行。
  const staleReason =
    zen.error ||
    (zen.restricted
      ? "请重新核实工单"
      : batch.items.some(removedTicket)
        ? "工单已移出，请返回选择核实"
        : batch.items.find((t) => t.warning)?.warning ||
          (pendingScope ? "请核实合并范围" : "请先核实已选工单变化"));
  const copyHint = busy
    ? "正在处理上一项操作"
    : zen.busy
      ? "正在核实工单，请稍候"
      : stale
        ? staleReason
        : (result.errors[0] ??
          (result.conflict ? "组合存在分析与修改冲突，请更换" : ""));
  const blocked =
    busy ||
    stale ||
    (!!result.errors.length && !result.editableIssue) ||
    result.conflict ||
    !result.text.trim();
  // 仅当所有填写都实际参与本次完整结果时，成功复制才能解除放弃保护。
  // 单独复制某组、切组后隐藏的字段和后来改过的内容仍需用户确认。
  const [copied, setCopied] = useState<string>();
  const stamp = JSON.stringify([
    mode,
    values,
    result.text,
    batch.items.map((t) => [t.kind, t.id, t.link, t.warning]),
  ]);
  const copyGuard = useCopyGuard([stamp]);
  const filled = Object.keys(values).filter((key) => values[key].trim());
  const covered =
    mode === "all" &&
    filled.every((key) =>
      result.segments.some(
        (s) =>
          s.field === key && result.text.slice(s.start, s.end) === values[key],
      ),
    );
  const dirty = !!filled.length && (!covered || stamp !== copied);
  useUnsaved(dirty, "工单预览");
  const cancel = () => {
    if (busy) return;
    if (dirty) setConfirm("discard");
    else close();
  };
  const submit = () => {
    if (blocked) return;
    // 首错定位不代表通过校验。必须先修复资料类型，再确认跨组范围和执行复制。
    if (result.errors.length || result.missing.length) {
      setInvalidField(result.editableIssue);
      if (result.editableIssue)
        document.getElementById("batch-" + result.editableIssue)?.focus();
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
    copy(
      title + " · " + selected.length + " 条",
      result.text,
      selected,
      () => {
        if (covered) setCopied(stamp);
      },
      passive,
      copyGuard(),
      { segments: result.segments, fieldPrefix: "batch-" },
    );
  };
  return (
    <Modal
      title="已选工单预览"
      wide
      close={cancel}
      locked={busy}
      onCopyShortcut={() => {
        if (!confirm) submit();
      }}
    >
      {!!batch.secondary.length && (
        <SegmentedControl
          label="批量预览分组"
          className="stage-list self-start mb-2"
          value={mode}
          onValueChange={(next) => {
            setInvalidField(undefined);
            setMode(next);
          }}
          items={[
            { value: "task", label: "任务" },
            { value: "bug", label: "Bug" },
            { value: "all", label: "合并" },
          ]}
        />
      )}
      <div className="scroll shortcut-content">
        {zen.data && !zen.restricted && !zen.error && (
          <>
            <TicketReview
              items={batch.items}
              disabled={busy || zen.busy || zen.expired}
              accept={zen.setSelected}
              more={() => void zen.load("more")}
            />
            {!batch.items.some((t) => t.warning) && (
              <>
                {recommendationChanged && (
                  <p className="muted text-caption">
                    项目推荐有变化，预览仍用原场景。返回选择可更换。
                  </p>
                )}
                {scopeReview?.control}
              </>
            )}
          </>
        )}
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
          {zen.restricted || selected.some(removedTicket) ? (
            <p className="danger">工单内容已隐藏，填写仍保留。</p>
          ) : (
            <Preview
              text={result.text}
              segments={result.segments}
              passive={passive}
              blockHint={copyHint}
              copyBlock={({ name, text, segments }) => {
                // 单段未覆盖全部填写，不关闭预览，也不解除放弃输入保护。
                copy(name, text, selected, undefined, passive, copyGuard(), {
                  segments,
                  fieldPrefix: "batch-",
                });
              }}
            />
          )}
        </div>
      </div>
      {copyFeedback}
      <div className="buttons mt-3">
        <span className="mr-auto text-caption muted" role="status">
          {stale && (!zen.busy || zen.restricted)
            ? staleReason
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
        <HoverTip
          content={
            copyHint ||
            (batch.secondary.length && mode === "all"
              ? "确认后一起复制任务和 Bug 两组，不改变工作台"
              : "直接复制当前预览，不改变工作台")
          }
        >
          <button className="btn primary" disabled={blocked} onClick={submit}>
            <Copy />
            复制预览 · {selected.length} 条
          </button>
        </HoverTip>
      </div>
      {confirm && (
        <Modal
          confirmation={confirm === "merge" ? "info" : "danger"}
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
              className={confirm === "merge" ? "btn primary" : "btn danger"}
              disabled={
                confirm === "merge" && (blocked || !!result.editableIssue)
              }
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
