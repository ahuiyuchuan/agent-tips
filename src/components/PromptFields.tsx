/**
 * 工作台和快捷追问共用变量填写。字段只由本次模板解析结果决定，面板独立传入值和控件 ID 前缀。
 * @author ahui
 */
import { useLayoutEffect, useRef, useId } from "react";
import { ClipboardPaste } from "lucide-react";
import { toast } from "sonner";
import {
  linkKey,
  validUrl,
  materialTypeError,
  type compose,
} from "../lib/prompts";
import {
  materialFieldKinds,
  materialHint,
  isMaterialField,
} from "../lib/material-fields";
import { MaterialButton, ReferenceList } from "./References";
import type { indexMaterials } from "../lib/zentao";
import { useReferences } from "../hooks/useReferences";
import { descriptions, pathsIn } from "../lib/references";
import { FieldLabel } from "./ui";
import { focusFieldError } from "./ui/scroll";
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
  ticketSource,
  projectMaterials,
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
  /** 仅保护依赖工单的项目资料与当前链接。纯手填和本机选择不依赖待办核实。 */
  ticketSource?: "checking" | "ready" | "unverified";
  projectMaterials?: ReturnType<typeof indexMaterials>;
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
  // 提交事件已将焦点移到目标控件，新增的错误说明要等本次渲染后才能计算范围。
  // 仅调整仍在焦点内的这一组。返回页面、切换场景或其他字段正在输入时不主动抢焦点。
  useLayoutEffect(() => {
    if (!invalidField) return;
    const field = document.getElementById(prefix + invalidField);
    if (field && field === document.activeElement)
      focusFieldError(field, field.closest(".group-field"));
  }, [prefix, invalidField]);
  const paths = result.fields.flatMap((key) =>
    isMaterialField(key) && Object.hasOwn(values, key)
      ? pathsIn(values[key])
      : [],
  );
  const {
    states,
    error: inspectionError,
    refresh,
  } = useReferences(paths.length ? paths : "");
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
      if (document.activeElement === document.body)
        links.current?.focus({ preventScroll: true });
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
        const files = material ? pathsIn(value) : [];
        const path = files[0];
        const state = path ? (states.get(path) ?? "unknown") : undefined;
        const unavailable = files
          .map((p) => states.get(p))
          .find(
            (s) => s === "missing" || s === "denied" || s === "unsupported",
          );
        const mismatch = materialTypeError(key, value, states);
        let error =
          invalidField === key && result.missing.includes(key)
            ? "请填写" + label
            : "";
        if (
          key === linkKey &&
          result.issue?.target === "field" &&
          result.issue.field === key
        )
          error = result.issue.message;
        if (mismatch) error = mismatch;
        else if (unavailable) error = descriptions[unavailable];
        const hint = material ? materialHint(key, material) : "";
        const status =
          state === "unknown"
            ? inspectionError
              ? ""
              : "尚未检查"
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
        // 历史规则中已存在的同名异值不能由数组顺序决定。手填始终优先，核对前不提供自动候选。
        const entry = !value.trim() ? projectMaterials?.get(key) : undefined;
        const source = entry
          ? entry.conflict
            ? undefined
            : entry.first.value
          : sources && Object.hasOwn(sources, key) && !value.trim()
            ? sources[key]
            : undefined;
        const dependsOnTicket = !!entry || key === linkKey;
        const sourceHint = !dependsOnTicket
          ? ""
          : ticketSource === "checking"
            ? "正在核实工单，请稍候"
            : ticketSource === "unverified"
              ? "请先核实工单再填入项目资料"
              : "";
        const feedback =
          error ||
          (entry?.conflict
            ? "同名变量对应不同资料，请核对项目规则或手动填写"
            : status);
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
                {source !== undefined && (
                  <HoverTip content={sourceHint}>
                    <button
                      className={action + " source-action"}
                      type="button"
                      // 后台刷新不移走工作台上正在浏览的键盘焦点。快捷追问沿用原生禁用和相邻说明。
                      disabled={!entry && !!sourceHint}
                      aria-disabled={!!sourceHint || undefined}
                      aria-description={sourceHint || undefined}
                      aria-busy={
                        (dependsOnTicket && ticketSource === "checking") ||
                        undefined
                      }
                      onClick={() => {
                        if (!sourceHint) setField(key, source, true);
                      }}
                    >
                      {entry
                        ? "填入「" + entry.first.name + "」"
                        : key === linkKey
                          ? ticketSource
                            ? "引用当前工单"
                            : "引用工作台链接"
                          : "引用工作台"}
                    </button>
                  </HoverTip>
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
                    reconnect={!!unavailable || !!mismatch}
                    value={value}
                    change={(v) => {
                      // 路径文字没有变化也可能是原文件刚恢复。沿用合并检查，不制造一次空的填写修改。
                      if (v === value) refresh();
                      else setField(key, v);
                    }}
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
