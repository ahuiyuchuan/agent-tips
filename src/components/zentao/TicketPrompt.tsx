/**
 * 单条场景预览只接收当前记录，不读取工作台变量或面板的批量说明。
 * @author ahui
 */
import { useUnsaved } from "../../hooks/useUnsaved";
import { useState } from "react";
import { Copy } from "lucide-react";
import { Modal } from "../ui";
import { HoverTip } from "../ui/HoverTip";
import { PromptFields } from "../PromptFields";
import { isPassivePreview, Preview } from "../Composer";
import { Select } from "../ui/select";
import { linkKey, type Library } from "../../lib/prompts";
import {
  reconcile,
  mergeTickets,
  names,
  renderBatch,
  type Batch,
  type Ticket,
} from "../../lib/zentao";
import { promptsById, resolveScenario } from "../../lib/scenarios";
import type { Zen } from "../../hooks/useZentao";

export type TicketAction = "scene" | "note" | "add" | "copy" | "associate";
/** 单条、批量和快捷复制共用。passive 由实际输出决定，复制前检查与历史必须继承同一保护。 */
export type TicketCopy = (
  name: string,
  text: string,
  items: Ticket[],
  done?: () => void,
  passive?: boolean,
) => void;
export type Apply = (
  batch: Batch,
  ids: string[],
  quick: boolean,
  supplement?: string,
  inputs?: Record<string, string>,
  onApplied?: () => void,
) => void;

/** 看到的预览是复制的唯一输入。等待填写期间若刷新了列表，要求重新确认目标。 */
export function TicketPrompt({
  data,
  zen: z,
  ticket: t,
  close,
  copy,
  apply,
  associate,
  busy,
  action,
}: {
  data: Library;
  zen: Zen;
  ticket: Ticket;
  action: TicketAction;
  close: () => void;
  copy: TicketCopy;
  apply: Apply;
  associate: (items: Ticket[], done?: () => void) => void;
  busy: boolean;
}) {
  const [manual, setManual] = useState("");
  const [discard, setDiscard] = useState(false);
  const [invalidField, setInvalidField] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  const current = z.data ? reconcile([t], z.data)[0] : undefined;
  const [initialNote] = useState(
    z.selected.find((i) => i.link === t.link)?.note ?? "",
  );
  const [note, setNote] = useState(initialNote);
  const { options, option, match, uncertain } = resolveScenario(
    data,
    t.kind,
    [t],
    manual,
  );
  const ids = option?.ids ?? [];
  const prompts = promptsById(data.prompts, ids);
  const batch = {
    items: [{ ...t, note }],
    secondary: [],
  };
  const result = renderBatch(prompts, values, batch, data.prompts, "all");
  const passive = isPassivePreview(result.segments, prompts);
  const stale =
    !current || !!current.warning || z.expired || z.busy || !!z.error;
  const blocked =
    busy || stale || !option || !!result.errors.length || result.conflict;
  useUnsaved(
    Object.values(values).some(Boolean) || note !== initialNote,
    "工单说明",
  );
  const cancel = () => {
    if (busy) return;
    if (Object.values(values).some(Boolean) || note !== initialNote)
      setDiscard(true);
    else close();
  };
  const text = names[t.kind] + " #" + t.id;
  return (
    <Modal
      title={text + (action === "note" ? " · 单项说明" : " · 使用场景")}
      close={cancel}
      wide
    >
      <div className="scroll shortcut-content">
        <strong className="block break-words">{t.title}</strong>
        <p className="text-caption muted mt-1">
          {[t.project, t.product, t.execution].filter(Boolean).join(" / ") ||
            "归属未提供"}{" "}
          ·{" "}
          {match.choices.length
            ? "建议核实 " + match.choices.map((r) => r.name).join(" / ")
            : "未匹配项目，请核实使用场景"}
        </p>
        {action !== "note" && (
          <>
            <Select
              label="单条使用场景"
              className="mt-3"
              value={option?.key ?? ""}
              options={options.map((o) => [o.key, o.name])}
              placeholder="请手动选择使用场景"
              onChange={setManual}
            />
            {(ids.length > 1 || uncertain) && (
              <p className="muted text-caption mt-1">
                {uncertain ? "存在多项匹配，未自动套用项目组合。" : ""}
                {prompts.map((p) => p.name).join(" + ")}
              </p>
            )}
            <PromptFields
              prefix="single-"
              invalidField={invalidField}
              values={values}
              setField={(k, v) => {
                if (k === invalidField && v.trim()) setInvalidField(undefined);
                setValues((old) => ({ ...old, [k]: v }));
              }}
              result={{
                ...result,
                fields: result.fields.filter((f) => f !== linkKey),
              }}
            />
          </>
        )}
        <textarea
          className="field mt-3"
          aria-label="本条补充说明"
          placeholder="本条补充说明（选填）"
          value={note}
          rows={2}
          onChange={(e) => setNote(e.target.value)}
        />
        {action !== "note" && option && (
          <div className="shortcut-preview">
            <Preview
              text={result.text}
              segments={result.segments}
              passive={passive}
            />
          </div>
        )}
      </div>
      <div className="buttons mt-3">
        <span role="status" className="mr-auto text-caption muted">
          {stale
            ? z.busy
              ? "正在核实工单…"
              : z.error ||
                (z.expired
                  ? "正在自动核实工单…"
                  : current?.warning
                    ? "工单发生变化，请返回核实"
                    : "列表不可用")
            : action === "note"
              ? "保存后加入面板已选"
              : result.conflict
                ? "组合存在分析与修改冲突，请更换"
                : result.missing.length
                  ? "请填写" + result.missing.join("、")
                  : (result.errors[0] ?? "只使用这一条工单")}
        </span>
        {z.error && (
          <button
            className="btn"
            disabled={busy || z.busy}
            onClick={() => z.load("refresh")}
          >
            刷新核实
          </button>
        )}
        <button className="btn" onClick={cancel}>
          取消
        </button>
        {action === "note" ? (
          <button
            className="btn primary"
            disabled={busy || stale}
            onClick={() => {
              z.setSelected(mergeTickets(z.selected, batch.items));
              z.setShowSelected(true);
              close();
            }}
          >
            保存到已选
          </button>
        ) : (
          <>
            <HoverTip
              content={
                stale
                  ? "请先核实工单变化"
                  : "保留工作台输入，将工单和单项说明追加到预览末尾"
              }
            >
              <button
                className="btn"
                disabled={busy || stale}
                onClick={() => associate(batch.items, close)}
              >
                仅关联工单
              </button>
            </HoverTip>
            <HoverTip
              content={
                stale
                  ? "请先核实工单变化"
                  : !option
                    ? "请先选择适用场景"
                    : "将场景、工单和填写内容带入工作台，核实变量后再复制"
              }
            >
              <button
                className="btn"
                disabled={blocked}
                onClick={() => {
                  apply(
                    batch,
                    ids,
                    false,
                    "",
                    Object.fromEntries(
                      Object.entries(values).filter(([k]) =>
                        result.fields.includes(k),
                      ),
                    ),
                    close,
                  );
                }}
              >
                套用场景
              </button>
            </HoverTip>
            <HoverTip
              content={
                stale
                  ? "请先核实工单变化"
                  : !option
                    ? "请先选择适用场景"
                    : result.missing.length
                      ? "请先填写必填内容"
                      : "直接复制这一条的预览，保留工作台内容"
              }
            >
              <button
                disabled={blocked}
                className="btn primary"
                onClick={() => {
                  if (result.missing.length) {
                    setInvalidField(result.missing[0]);
                    document
                      .getElementById("single-" + result.missing[0])
                      ?.focus();
                    return;
                  }
                  copy(option!.name, result.text, batch.items, close, passive);
                }}
              >
                <Copy />
                复制本条
              </button>
            </HoverTip>
          </>
        )}
      </div>
      {discard && (
        <Modal title="放弃本条填写内容？" close={() => setDiscard(false)}>
          <div className="buttons">
            <button
              data-initial-focus
              className="btn"
              onClick={() => setDiscard(false)}
            >
              继续填写
            </button>
            <button className="btn danger" onClick={close}>
              放弃填写
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
