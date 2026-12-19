/**
 * 快捷追问使用一次性的独立输入，仅按用户主动选择引用匹配的工作台字段，不自动携带附加片段或临时预览。
 * @author ahui
 */
import { useUnsaved } from "../hooks/useUnsaved";
import { useRef, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { compose, linkKey, notesKey, type Prompt } from "../lib/prompts";
import { FieldLabel, Modal } from "./ui";
import { PromptFields } from "./PromptFields";
import { InsertFiles, ReferenceList } from "./References";
import { Preview } from "./Composer";

/** 只由外层在复制成功后关闭，文件复核和剪贴板错误均可退回继续填写。 */
export function ShortcutDialog({
  prompt,
  list,
  context,
  items,
  busy,
  close,
  copy,
}: {
  prompt: Prompt;
  list?: import("../lib/zentao").Results;
  context: Record<string, string>;
  items: import("../lib/zentao").Ticket[];
  busy: boolean;
  close: () => void;
  copy: (text: string, remote: boolean) => void;
}) {
  const [invalidField, setInvalidField] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [discard, setDiscard] = useState(false);
  const notes = useRef<HTMLTextAreaElement>(null);
  const [quoted, setQuoted] = useState<typeof list>();
  const setField = (key: string, value: string, fromSource = false) => {
    if (key === invalidField && value.trim()) setInvalidField(undefined);
    if (key === linkKey) {
      if (fromSource && items.length) setQuoted(list);
      else if (!value.trim()) setQuoted(undefined);
    }
    setValues((old) => ({ ...old, [key]: value }));
  };
  const stale = !!quoted && quoted !== list;
  const result = compose([prompt], values);
  // 只为本条模板出现的变量提供明确的引用按钮，点击后以可编辑纯文本显示实际引用。
  const sources: Record<string, string> = Object.fromEntries(
    result.fields
      .filter((k) => Object.hasOwn(context, k) && context[k].trim())
      .map((k) => [k, context[k]]),
  );
  if (items.length) sources[linkKey] = items.map((t) => t.link).join("\n");
  useUnsaved(Object.values(values).some(Boolean), "快捷追问填写");
  const cancel = () => {
    if (busy) return;
    if (Object.values(values).some(Boolean)) setDiscard(true);
    else close();
  };
  const submit = () => {
    if (busy) return;
    if (result.errors.length || result.missing.length) {
      const field = result.errors.length ? linkKey : result.missing[0];
      setInvalidField(field);
      toast.error(result.errors[0] ?? "请填写" + field);
      document.getElementById("shortcut-" + field)?.focus();
      return;
    }
    if (stale) {
      toast.info("工单状态已更新，请清空链接并重新引用");
      return;
    }
    copy(result.text, !!quoted);
  };
  return (
    <Modal title={"快捷追问 · " + prompt.name} close={cancel} wide>
      <div
        className="scroll shortcut-content"
        onKeyDown={(e) => {
          if (
            (e.ctrlKey || e.metaKey) &&
            e.key === "Enter" &&
            !e.nativeEvent.isComposing &&
            !e.repeat &&
            !discard
          ) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <PromptFields
          prefix="shortcut-"
          invalidField={invalidField}
          sources={sources}
          result={result}
          values={values}
          setField={setField}
        />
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
              <FieldLabel htmlFor="notes-for-shortcut">补充需求</FieldLabel>
              <div className="field-actions">
                {context[notesKey]?.trim() && !values[notesKey] && (
                  <button
                    className="mini accent"
                    onClick={() => setField(notesKey, context[notesKey])}
                  >
                    引用工作台说明
                  </button>
                )}
                <InsertFiles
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
              placeholder="仅用于本次追问"
            />
            <ReferenceList
              text={values[notesKey] ?? ""}
              change={(v) => setField(notesKey, v)}
            />
          </div>
        )}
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
      </div>
      <div className="buttons mt-4">
        <span
          className={
            "mr-auto text-caption " +
            (result.errors.length ? "danger" : "muted")
          }
          role="status"
        >
          {stale
            ? "工单状态已更新，请清空链接并重新引用"
            : (result.errors[0] ?? "单独复制。引用后可修改，不改变工作台草稿")}
        </span>
        <button className="btn" onClick={cancel} disabled={busy}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={busy || (!result.text.trim() && !result.missing.length)}
          onClick={submit}
        >
          <Copy />
          复制追问<kbd aria-hidden="true">Ctrl + Enter</kbd>
        </button>
      </div>
      {discard && (
        <Modal title="放弃本次追问的填写内容？" close={() => setDiscard(false)}>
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
