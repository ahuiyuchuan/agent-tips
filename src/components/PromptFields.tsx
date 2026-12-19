/**
 * 工作台和快捷追问共用变量填写。字段只由本次模板解析结果决定，面板独立传入值和控件 ID 前缀。
 * @author ahui
 */
import { useRef } from "react";
import { ClipboardPaste } from "lucide-react";
import { toast } from "sonner";
import { linkKey, type compose } from "../lib/prompts";
import { PathField } from "./References";
import { FieldLabel } from "./ui";
import { HoverTip } from "./ui/HoverTip";

/** 仅在工作台提供工单选择入口，快捷追问允许直接粘贴，不影响当前的工单和组合。 */
export function PromptFields({
  result,
  values,
  setField,
  invalidField,
  prefix,
  sources,
  sourceNames,
  batch,
  openZen,
}: {
  result: ReturnType<typeof compose>;
  values: Record<string, string>;
  setField: (key: string, value: string, fromSource?: boolean) => void;
  /** 仅在提交触发校验之后标记对应字段，用户修正或取消必填时立即解除。 */
  invalidField?: string;
  prefix: string;
  sources?: Record<string, string>;
  sourceNames?: Record<string, string>;
  batch?: boolean;
  openZen?: () => void;
}) {
  const links = useRef<HTMLTextAreaElement>(null);
  const paste = async () => {
    const node = links.current;
    if (!node) return;
    const previous = node.value;
    try {
      const value = await navigator.clipboard.readText();
      if (!node.isConnected) return;
      if (node.value !== previous) {
        toast.info("链接已变化，请重新粘贴");
        return;
      }
      if (!value.trim()) {
        toast.error("剪贴板没有文本");
        return;
      }
      setField(
        linkKey,
        [values[linkKey]?.trim(), value.trim()].filter(Boolean).join("\n"),
      );
    } catch {
      links.current?.focus();
      toast.error("无法读取剪贴板，请按 Ctrl + V 粘贴");
    }
  };

  return (
    <>
      {result.fields.map((key) => (
        <div className="group-field" key={key}>
          <div className="label field-heading">
            <FieldLabel
              htmlFor={prefix + key}
              required={result.required.includes(key)}
            >
              {key === linkKey && batch ? "手动追加链接" : key}
            </FieldLabel>
            <div className="field-actions">
              {sources && Object.hasOwn(sources, key) && !values[key] && (
                <button
                  className="mini accent source-action"
                  type="button"
                  onClick={() => setField(key, sources[key], true)}
                >
                  {sourceNames?.[key]
                    ? "填入「" + sourceNames[key] + "」"
                    : key === linkKey
                      ? "引用当前工单"
                      : "引用工作台"}
                </button>
              )}
              {key === linkKey && openZen && (
                <button type="button" className="mini accent" onClick={openZen}>
                  从禅道选择
                </button>
              )}
              {key === linkKey && (
                <HoverTip content="从剪贴板追加禅道链接">
                  <button type="button" className="mini" onClick={paste}>
                    <ClipboardPaste />
                    粘贴
                  </button>
                </HoverTip>
              )}
            </div>
          </div>
          {key === linkKey ? (
            <textarea
              className="field"
              id={prefix + key}
              aria-label={batch && key === linkKey ? "手动追加链接" : key}
              aria-required={result.required.includes(key)}
              ref={links}
              aria-invalid={
                (invalidField === key && result.missing.includes(key)) ||
                (!!values[key]?.trim() && !!result.errors.length)
              }
              value={Object.hasOwn(values, key) ? values[key] : ""}
              onChange={(e) => setField(key, e.target.value)}
              rows={2}
              placeholder="粘贴禅道任务或 Bug 链接，每行一个"
            />
          ) : key.includes("路径") || key.includes("目录") ? (
            <PathField
              id={prefix + key}
              name={key}
              value={values[key] ?? ""}
              change={(v) => setField(key, v)}
              required={result.required.includes(key)}
              invalid={invalidField === key && result.missing.includes(key)}
            />
          ) : (
            <textarea
              rows={2}
              className="field"
              id={prefix + key}
              aria-label={key}
              aria-invalid={
                invalidField === key && result.missing.includes(key)
              }
              aria-required={result.required.includes(key)}
              value={Object.hasOwn(values, key) ? values[key] : ""}
              onChange={(e) => setField(key, e.target.value)}
              placeholder={"请输入" + key}
            />
          )}
        </div>
      ))}
    </>
  );
}
