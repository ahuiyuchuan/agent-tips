/**
 * 单条场景预览只接收当前记录，不读取工作台变量或面板的批量说明。
 * @author ahui
 */
import { TicketReview } from "./TicketList";
import { NoteField } from "../References";
import { useUnsaved } from "../../hooks/useUnsaved";
import { useState } from "react";
import { useCopyGuard } from "../../hooks/useCopyGuard";
import { Copy } from "lucide-react";
import { Modal } from "../ui";
import { HoverTip } from "../ui/HoverTip";
import { PromptFields } from "../PromptFields";
import { isPassivePreview, Preview } from "../Composer";
import { Select } from "../ui/select";
import { linkKey, type Library } from "../../lib/prompts";
import {
  reconcile,
  removedTicket,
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
  /** 回执只对应本次填写，后改内容保留在原窗口。 */
  matches?: () => boolean,
  /** 按生成区间限定实际检查范围，不从工单标题或在线正文推断本机路径。 */
  source?: {
    segments: ReturnType<typeof renderBatch>["segments"];
    fieldPrefix?: string;
  },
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
  ticket,
  close,
  copy,
  copyFeedback,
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
  associate: (items: Ticket[], done?: () => void, omitted?: string[]) => void;
  busy: boolean;
  copyFeedback?: React.ReactNode;
}) {
  const [manual, setManual] = useState("");
  const [discard, setDiscard] = useState(false);
  const [invalidField, setInvalidField] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  // 独立窗口内的确认只更新这一条的场景依据，不提前修改面板或工作台的确认状态和备注。
  const [t, acceptTicket] = useState(ticket);
  const current = z.data ? reconcile([t], z.data)[0] : undefined;
  // 调用方已按会话和工单完整身份核实当前行。独立窗口只承接打开时的这一份说明。
  const [initialNote] = useState(t.note ?? "");
  const [note, setNote] = useState(initialNote);
  const copyGuard = useCopyGuard([values, note, manual, t]);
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
    !current ||
    z.restricted ||
    !!current.warning ||
    z.expired ||
    z.busy ||
    !!z.error;
  // 套用仍需通过原来的场景检查。复制可引导用户回到出错字段，不能据此放行实际写入。
  const blocked = busy || stale || !option || result.conflict;
  const copyDisabled =
    blocked || (!!result.errors.length && !result.editableIssue);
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
  // 单项说明没有复制语义。完整场景从标题或表单触发快捷键，也要核对当前工单和遗漏字段。
  const copyCurrent = () => {
    if (copyDisabled || !option || discard || action === "note") return;
    if (result.errors.length || result.missing.length) {
      setInvalidField(result.editableIssue);
      if (result.editableIssue)
        document.getElementById("single-" + result.editableIssue)?.focus();
      return;
    }
    copy(option.name, result.text, batch.items, close, passive, copyGuard(), {
      segments: result.segments,
      fieldPrefix: "single-",
    });
  };
  // 保留用户本次填写，权限恢复前不展示工单、来源推荐及生成的标题或链接。
  const masked = z.restricted || removedTicket(current);
  // 仅关联无需通过模板校验，复制与套用另行核对场景。真实失效原因优先于普通操作提示。
  const unavailable = busy
    ? "正在处理上一项操作"
    : z.busy
      ? "正在核实工单，请稍候"
      : stale
        ? z.error ||
          (masked ? "请重新核实工单" : current?.warning || "列表不可用")
        : "";
  const sceneReason =
    unavailable ||
    (!option
      ? "请先选择适用场景"
      : (result.errors[0] ??
        (result.conflict ? "组合同时包含分析和修改要求，请更换场景" : "")));
  const text = masked ? "工单" : names[t.kind] + " #" + t.id;
  return (
    <Modal
      title={text + (action === "note" ? " · 单项说明" : " · 使用场景")}
      close={cancel}
      locked={busy}
      onCopyShortcut={action === "note" ? undefined : copyCurrent}
      wide
    >
      <div className="scroll shortcut-content">
        {masked ? (
          <p className="danger">工单内容已隐藏，填写仍保留。</p>
        ) : (
          <>
            <strong className="block break-words">{t.title}</strong>
            <p className="text-caption muted mt-1">
              {[t.project, t.product, t.execution]
                .filter(Boolean)
                .join(" / ") || "归属未提供"}{" "}
              ·{" "}
              {match.choices.length
                ? "建议核实 " + match.choices.map((r) => r.name).join(" / ")
                : "未匹配项目，请核实使用场景"}
            </p>
          </>
        )}
        {current && !z.restricted && !z.error && (
          <TicketReview
            items={[current]}
            disabled={busy || z.busy || z.expired}
            more={() => void z.load("more")}
            accept={([latest]) => {
              // 认可当前工单的归属和标题不等于改用新推荐。保留可见场景，用户仍可主动切换。
              if (option) setManual(option.key);
              acceptTicket(latest);
            }}
          />
        )}
        {action !== "note" && (
          <>
            <Select
              label="单条使用场景"
              className="mt-3"
              value={option?.key ?? ""}
              options={options.map((o) => [o.key, o.name])}
              placeholder="请手动选择使用场景"
              onChange={(key) => {
                setInvalidField(undefined);
                setManual(key);
              }}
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
        <NoteField
          label="本条补充说明"
          placeholder="本条补充说明（选填）"
          value={note}
          change={setNote}
        />
        {!masked && action !== "note" && option && (
          <div className="shortcut-preview">
            <Preview
              text={result.text}
              segments={result.segments}
              passive={passive}
              blockHint={sceneReason}
              copyBlock={({ name, text, segments }) => {
                // 单段未覆盖全部填写，不关闭预览，也不解除放弃输入保护。
                copy(name, text, batch.items, undefined, passive, copyGuard(), {
                  segments,
                  fieldPrefix: "single-",
                });
              }}
            />
          </div>
        )}
      </div>
      {copyFeedback}
      <div className="buttons mt-3">
        <span role="status" className="mr-auto text-caption muted">
          {stale && (!z.busy || masked)
            ? z.error ||
              (masked ? "请重新核实工单" : current?.warning || "列表不可用")
            : action === "note"
              ? "保存后加入面板已选"
              : result.conflict
                ? "组合存在分析与修改冲突，请更换"
                : (result.errors[0] ??
                  (result.missing.length
                    ? "请填写" + result.missing.join("、")
                    : "只使用这一条工单"))}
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
                unavailable || "保留工作台输入，将工单和单项说明追加到预览末尾"
              }
            >
              <button
                className="btn"
                disabled={busy || stale}
                onClick={() =>
                  associate(
                    batch.items,
                    close,
                    Object.keys(values).filter((key) => values[key].trim()),
                  )
                }
              >
                仅关联工单
              </button>
            </HoverTip>
            <HoverTip
              content={
                sceneReason ||
                "将场景、工单和填写内容带入工作台，核实变量后再复制"
              }
            >
              <button
                className="btn"
                disabled={blocked || !!result.errors.length}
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
                sceneReason ||
                (result.missing.length
                  ? "请先填写必填内容"
                  : "直接复制这一条的预览，保留工作台内容")
              }
            >
              <button
                disabled={copyDisabled}
                className="btn primary"
                onClick={copyCurrent}
              >
                <Copy />
                复制本条
              </button>
            </HoverTip>
          </>
        )}
      </div>
      {discard && (
        <Modal
          confirmation="danger"
          title="放弃本条填写内容？"
          close={() => setDiscard(false)}
        >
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
