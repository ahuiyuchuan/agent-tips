/**
 * 快捷追问使用一次性的独立输入，仅按用户主动选择引用匹配的工作台字段，不自动携带附加片段或临时预览。
 * @author ahui
 */
import { useListFocus } from "../hooks/useRowAnchor";
import { TicketReview } from "./zentao/TicketList";
import { useCopyGuard } from "../hooks/useCopyGuard";
import { useUnsaved } from "../hooks/useUnsaved";
import { useLayoutEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import {
  names,
  reviewLinkedTickets,
  needsTicketReview,
  snapshotTicket,
  removedTicket,
  identity,
  type Results,
  type Ticket,
} from "../lib/zentao";
import {
  compose,
  linkKey,
  notesKey,
  normalizeLinks,
  type Prompt,
  type PreviewSourceSegment,
} from "../lib/prompts";
import { FieldLabel, Modal } from "./ui";
import { PromptFields } from "./PromptFields";
import { MaterialButton, ReferenceList } from "./References";
import { Preview } from "./Composer";

/** 只由外层在复制成功后关闭，文件复核和剪贴板错误均可退回继续填写。 */
export function ShortcutDialog({
  prompt,
  shortcut = true,
  list,
  restricted,
  ready,
  refresh,
  refreshing,
  context,
  items,
  busy,
  close,
  copy,
  copyFeedback,
}: {
  prompt: Prompt;
  /** 统一搜索的普通模板也用此表单。称呼以真实追问标记为准，不推断模板用途。 */
  shortcut?: boolean;
  list?: Results;
  restricted: boolean;
  ready: boolean;
  refresh: (action: "refresh" | "more") => void;
  refreshing: boolean;
  context: Record<string, string>;
  items: Ticket[];
  busy: boolean;
  copyFeedback?: React.ReactNode;
  close: () => void;
  copy: (
    text: string,
    remote: boolean,
    matches: () => boolean,
    segments: PreviewSourceSegment[],
  ) => void;
}) {
  const [invalidField, setInvalidField] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [discard, setDiscard] = useState(false);
  const notes = useRef<HTMLTextAreaElement>(null);
  // 仅跟踪用户主动引用且仍在链接框中的那几张工单。额外手填行不参与重核，
  // 同一会话的时间戳更新不会强迫用户先清空整个字段。
  const [quoted, setQuoted] = useState<Ticket[]>([]);
  const setField = (key: string, value: string, fromSource = false) => {
    if (key === linkKey) {
      const links = new Set(normalizeLinks(value).split("\n").map(identity));
      setQuoted((old) =>
        (fromSource ? items : old).filter((t) => links.has(identity(t.link))),
      );
    }
    if (key === invalidField && value.trim()) setInvalidField(undefined);
    setValues((old) => ({ ...old, [key]: value }));
  };
  // 引用后属于本次填写。保留每次核实结果，避免未确认的变化在下一次刷新时被旧快照覆盖。
  useLayoutEffect(() => {
    if (list || restricted)
      setQuoted((previous) =>
        previous.length
          ? reviewLinkedTickets(previous, list, restricted)
          : previous,
      );
  }, [list, restricted]);
  const stale =
    quoted.length > 0 &&
    (!ready || !list || restricted || quoted.some(needsTicketReview));
  // 与纯手填链接分开，只有主动引用且仍保留的工单在失权时才遮蔽。用户的其它变量保持可编辑。
  const masked =
    quoted.length > 0 && (restricted || !list || quoted.some(removedTicket));
  // 已移出和不可展示的引用分别处理，不连带清除其他工单、手填行和空白。
  const discardable = quoted.filter(masked ? removedTicket : snapshotTicket);
  const restoreFocus = useListFocus();
  const discardRemoved = () => {
    restoreFocus(() => document.getElementById("shortcut-" + linkKey));
    const removed = new Set(discardable.map((ticket) => identity(ticket.link)));
    const retained = values[linkKey]
      .split("\n")
      .filter((line) => !removed.has(identity(normalizeLinks(line))));
    setField(linkKey, retained.join("\n"));
  };
  const copyGuard = useCopyGuard([values, quoted]);
  const result = compose([prompt], values);
  // 只为本条模板出现的变量提供明确的引用按钮，点击后以可编辑纯文本显示实际引用。
  const sources: Record<string, string> = Object.fromEntries(
    result.fields
      .filter((k) => Object.hasOwn(context, k) && context[k].trim())
      .map((k) => [k, context[k]]),
  );
  if (items.length) sources[linkKey] = items.map((t) => t.link).join("\n");
  useUnsaved(
    Object.values(values).some(Boolean),
    shortcut ? "快捷追问填写" : "独立填写",
  );
  const cancel = () => {
    if (busy) return;
    if (Object.values(values).some(Boolean)) setDiscard(true);
    else close();
  };
  const submit = () => {
    if (busy) return;
    if (result.errors.length || result.missing.length) {
      const field =
        result.issue?.target === "field"
          ? result.issue.field
          : result.missing[0];
      setInvalidField(field);
      // 格式原因和必填项由输入框关联的说明朗读。只有找不到可编辑字段才退回短提示。
      const input = field && document.getElementById("shortcut-" + field);
      if (input) input.focus();
      else toast.error(result.errors[0] ?? "请核实本次填写");
      return;
    }
    if (stale) {
      toast.info("请先核实当前引用的工单");
      return;
    }
    copy(result.text, !!quoted.length, copyGuard(), result.segments);
  };
  return (
    <Modal
      title={(shortcut ? "快捷追问 · " : "填写后复制 · ") + prompt.name}
      close={cancel}
      locked={busy}
      wide
      onCopyShortcut={() => {
        if (!discard) submit();
      }}
    >
      <div className="scroll shortcut-content">
        <PromptFields
          prefix="shortcut-"
          invalidField={invalidField}
          sources={sources}
          ticketSource={
            items.length ? (ready ? "ready" : "checking") : undefined
          }
          result={
            masked
              ? {
                  ...result,
                  fields: result.fields.filter((field) => field !== linkKey),
                }
              : result
          }
          values={values}
          setField={setField}
        />
        {stale && (masked || (!ready && !refreshing)) && (
          <div className="muted text-caption mt-1 break-words">
            {masked && <span>工单链接和预览已隐藏，其他填写仍保留。</span>}
            {masked && ready && !restricted && discardable.length > 0 && (
              <button className="btn" disabled={busy} onClick={discardRemoved}>
                移除失效引用，保留手填链接
              </button>
            )}
            <button
              className="btn"
              disabled={busy || refreshing}
              aria-busy={refreshing}
              onClick={() => refresh("refresh")}
            >
              刷新核实
            </button>
          </div>
        )}
        {!masked && ready && discardable.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 mt-1 text-caption muted">
            <span role="status" className="min-w-0 break-words">
              {discardable
                .map((ticket) => names[ticket.kind] + " #" + ticket.id)
                .join("、")}{" "}
              已不在待办，保留原链接
            </span>
            <button className="btn" disabled={busy} onClick={discardRemoved}>
              移除这些引用，保留手填链接
            </button>
          </div>
        )}
        {!masked && (ready || refreshing) && (
          <TicketReview
            items={quoted}
            disabled={!ready || busy || refreshing}
            accept={setQuoted}
            more={() => refresh("more")}
            label="确认最新信息，保留手填链接"
          />
        )}
        {result.fields.includes(linkKey) && !!items.length && (
          <div className="muted text-caption mt-1 break-words">
            可引用 ·{" "}
            {items
              .map(
                (t) =>
                  (t.kind === "task" ? "任务" : "Bug") +
                  " #" +
                  t.id +
                  " " +
                  t.title,
              )
              .join(" / ")}
          </div>
        )}
        {result.usesNotes && (
          <div className="group-field">
            <div className="label field-heading">
              <FieldLabel htmlFor="notes-for-shortcut">任务说明</FieldLabel>
              <div className="field-actions">
                {context[notesKey]?.trim() && !values[notesKey]?.trim() && (
                  <button
                    className="btn"
                    onClick={() => setField(notesKey, context[notesKey])}
                  >
                    引用工作台说明
                  </button>
                )}
                <MaterialButton
                  area={notes}
                  change={(v) => setField(notesKey, v)}
                />
              </div>
            </div>
            <textarea
              id="notes-for-shortcut"
              className="field"
              rows={3}
              ref={notes}
              value={values[notesKey] ?? ""}
              onChange={(e) => setField(notesKey, e.target.value)}
              placeholder={shortcut ? "仅用于本次追问" : "仅用于本次复制"}
            />
            <ReferenceList
              text={values[notesKey] ?? ""}
              change={(v) => setField(notesKey, v)}
            />
          </div>
        )}
        {!masked && (
          <div className="shortcut-preview">
            {result.text ? (
              <Preview
                passive={!!prompt.online || !!prompt.passive}
                text={result.text}
                segments={result.segments}
              />
            ) : (
              <p className="muted text-center">填写后在这里预览</p>
            )}
          </div>
        )}
      </div>
      {copyFeedback}
      <div className="buttons mt-4">
        <span
          className={
            "mr-auto text-caption " +
            (result.errors.length ? "danger" : "muted")
          }
          role="status"
        >
          {stale && (!refreshing || masked)
            ? "请先核实当前引用的工单"
            : (result.errors[0] ?? "单独复制。引用后可修改，不改变工作台草稿")}
        </span>
        <button className="btn" onClick={cancel} disabled={busy}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={
            busy || !!stale || (!result.text.trim() && !result.missing.length)
          }
          aria-busy={refreshing && !!quoted.length}
          onClick={submit}
        >
          <Copy />
          {shortcut ? "复制追问" : "复制结果"}
          <kbd aria-hidden="true">Ctrl + Enter</kbd>
        </button>
      </div>
      {discard && (
        <Modal
          confirmation="danger"
          title={shortcut ? "放弃本次追问的填写内容？" : "放弃本次填写内容？"}
          close={() => setDiscard(false)}
        >
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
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
