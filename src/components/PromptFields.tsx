/**
 * 工作台和快捷追问共用变量填写。字段只由本次模板解析结果决定，面板独立传入值和控件 ID 前缀。
 * @author ahui
 */
import { useLayoutEffect, useRef, useId } from "react";
import { ClipboardPaste } from "lucide-react";
import { toast } from "sonner";
import { linkKey, validUrl, type compose } from "../lib/prompts";
import {
  materialFieldKinds,
  materialHint,
  isMaterialField,
} from "../lib/material-fields";
import { MaterialButton, ReferenceList } from "./References";
import { useReferences } from "../hooks/useReferences";
import { descriptions, pathsIn } from "../lib/references";
import { FieldLabel } from "./ui";
import { HelpTip } from "./ui/HelpTip";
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
  workbench = false,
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
  /** 同一字段可用于编辑弹窗和工作台，只有工作台左栏使用文字操作。 */
  workbench?: boolean;
}) {
  const action = workbench ? "mini" : "btn";
  const links = useRef<HTMLTextAreaElement>(null);
  const uid = useId();
  const generation = useRef(0);
  const context = JSON.stringify([
    ...new Set(result.segments.map((s) => s.promptId).filter(Boolean)),
  ]);
  useLayoutEffect(
    () => () => {
      generation.current++;
    },
    [context, values],
  );
  const paths = result.fields.flatMap((key) =>
    isMaterialField(key) && Object.hasOwn(values, key)
      ? pathsIn(values[key])
      : [],
  );
  const { states } = useReferences(paths.length ? paths : "");
  const paste = async () => {
    const request = generation.current;
    const node = links.current;
    if (!node) return;
    const previous = node.value;
    try {
      const value = await navigator.clipboard.readText();
      if (
        !node.isConnected ||
        request !== generation.current ||
        node.closest("[hidden]")
      )
        return;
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
      if (request !== generation.current) return;
      links.current?.focus();
      toast.error("无法读取剪贴板，请按 Ctrl + V 粘贴");
    }
  };

  return (
    <>
      {result.fields.map((key, index) => {
        const material = isMaterialField(key)
          ? materialFieldKinds[key]
          : undefined;
        const kind =
          material === "file" || material === "folder" ? material : undefined;
        const value = Object.hasOwn(values, key) ? values[key] : "";
        const label =
          key === linkKey ? (batch ? "手动追加链接" : "任务链接") : key;
        const id = uid + "-feedback-" + index;
        const path = material ? pathsIn(value)[0] : undefined;
        const state = path ? (states.get(path) ?? "unknown") : undefined;
        let error =
          invalidField && result.missing.includes(key) ? "请填写" + label : "";
        if (key === linkKey && result.errors.length) error = result.errors[0];
        if (material && value.trim()) {
          if (kind === "file" && state === "folder") error = "请选择文件";
          else if (
            kind === "folder" &&
            (state === "file" || state === "locationOnly")
          )
            error = "请选择文件夹";
          else if (
            state === "missing" ||
            state === "denied" ||
            state === "unsupported"
          )
            error = descriptions[state];
          else if (
            /^https?:/i.test(value.trim()) &&
            (kind || !validUrl(value.trim()))
          )
            error = kind
              ? kind === "folder"
                ? "请选择文件夹"
                : "请选择文件"
              : "请填写完整的 HTTP 或 HTTPS 网址";
        }
        const hint = material ? materialHint(key, material) : "";
        const status =
          state === "unknown"
            ? "尚未检查"
            : state === "locationOnly"
              ? "仅支持定位"
              : state === "folder"
                ? "文件夹"
                : state === "file"
                  ? "文件"
                  : material && value.trim() && !path && !validUrl(value.trim())
                    ? "按原文保留，未检查本地路径"
                    : "";
        // 填写规则按需阅读，字段下方只保留当前值的检查结果或错误。
        const feedback = error || status;
        const validation = {
          "aria-invalid": !!error,
          "aria-describedby": feedback ? id : undefined,
        };
        return (
          <div className="group-field" key={key}>
            <div className="label field-heading">
              <div className="field-title">
                <FieldLabel
                  htmlFor={prefix + key}
                  required={result.required.includes(key)}
                >
                  {label}
                </FieldLabel>
                {hint && <HelpTip title={label + "可填写什么"}>{hint}</HelpTip>}
              </div>
              <div className="field-actions">
                {sources && Object.hasOwn(sources, key) && !values[key] && (
                  <button
                    className={action + " source-action"}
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
                  <button type="button" className={action} onClick={openZen}>
                    从禅道选择
                  </button>
                )}
                {key === linkKey && (
                  <HoverTip content="从剪贴板追加任务链接">
                    <button type="button" className={action} onClick={paste}>
                      <ClipboardPaste />
                      粘贴
                    </button>
                  </HoverTip>
                )}
                {material && (
                  <MaterialButton
                    key={context}
                    workbench={workbench}
                    kind={kind}
                    value={value}
                    change={(v) => setField(key, v)}
                  />
                )}
              </div>
            </div>
            {key === linkKey ? (
              <textarea
                className="field"
                id={prefix + key}
                aria-label={label}
                aria-required={result.required.includes(key)}
                ref={links}
                {...validation}
                value={Object.hasOwn(values, key) ? values[key] : ""}
                onChange={(e) => setField(key, e.target.value)}
                rows={2}
                placeholder="粘贴完整的 HTTP 或 HTTPS 任务链接，每行一个"
              />
            ) : material ? (
              <>
                <input
                  id={prefix + key}
                  className="field"
                  value={value}
                  aria-required={result.required.includes(key)}
                  {...validation}
                  placeholder={
                    material === "materialOrUrl"
                      ? "请输入本地资料路径或粘贴网址"
                      : "请输入" + key
                  }
                  onChange={(e) => setField(key, e.target.value)}
                />
                <ReferenceList
                  kind={kind}
                  text={value}
                  change={(v) => setField(key, v)}
                />
              </>
            ) : (
              <textarea
                rows={2}
                className="field"
                id={prefix + key}
                aria-label={key}
                {...validation}
                aria-required={result.required.includes(key)}
                value={Object.hasOwn(values, key) ? values[key] : ""}
                onChange={(e) => setField(key, e.target.value)}
                placeholder={"请输入" + key}
              />
            )}
            {feedback && (
              <p
                id={id}
                className={
                  (error ? "danger" : "muted") + " text-caption break-words"
                }
                aria-live="polite"
              >
                {feedback}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}
