/**
 * 在线更新与组合依赖的确认界面。所有选择都只修改内存计划，确认后交回工作台一次写入。
 * @author ahui
 */
import { useMemo, useState } from "react";
import type { Library } from "../../lib/prompts";
import type { Decision } from "../../lib/importPlan";
import { planOnline, type SaveRequest } from "../../lib/online/import";
import { Compare } from "../transfer/ImportPanel";
import { Modal } from "../ui";
import { flows, roleOf } from "../../lib/workflow";

/** 使用与分享导入相同的正文、角色与顺序对比，优先保留用户已编辑过的内容。 */
export function PromptDiffDialog({
  data,
  request,
  active,
  busy,
  close,
  save,
}: {
  data: Library;
  request: SaveRequest;
  active: string[];
  busy: boolean;
  close: () => void;
  save: (plan: ReturnType<typeof planOnline>) => void;
}) {
  const [choices, setChoices] = useState<Record<string, Decision>>({});
  const plan = useMemo(
    () => planOnline(data, request, choices, active),
    [data, request, choices, active],
  );
  const single = !request.combo;
  const first = plan.rows[0];
  const selectable = single && first.conflict;
  const title = selectable
    ? "查看提示词差异"
    : request.combo
      ? "保存组合和依赖"
      : "添加到本地提示词库";
  const warnings = [...new Set(plan.issues)];
  // 目录只声明用途。用户确认添加后，已有工作流才按本地模板的用途展示相应阶段。
  const additions = new Set(plan.next.prompts.map(roleOf));
  const stages = Object.entries(flows).flatMap(([flow, items]) =>
    items.flatMap(([id, name]) =>
      additions.has(id) && !data.prompts.some((p) => roleOf(p) === id)
        ? [flow + " · " + name]
        : [],
    ),
  );
  return (
    <Modal
      title={title}
      wide
      close={close}
      locked={busy}
      dismissOnOutsideClick={false}
    >
      <div className="transfer">
        <p>
          {request.combo
            ? "保存整套组合，按下方顺序引用提示词。更新已有提示词也会影响其他引用它的组合和快捷追问。"
            : "仅在确认后保存。修改已关联的提示词会影响使用它的组合和快捷追问。"}
        </p>
        {!!stages.length && (
          <p className="muted text-caption">
            添加后，快捷组合将显示「{stages.join("」「")}」阶段。
          </p>
        )}
        <div className="transfer-summary">
          {request.combo && (
            <span className="truncate">{request.combo.name} · </span>
          )}
          <span>新增 {plan.added} 项</span>
          <span>更新 {plan.overwritten} 项</span>
          <span>
            保留 {plan.rows.filter((row) => row.decision === "keep").length} 项
          </span>
        </div>
        <div className="scroll transfer-list">
          {plan.rows.map((row) => (
            <Compare
              key={row.key}
              online
              busy={busy}
              row={row}
              pack={plan.pack}
              data={data}
              choose={(decision) =>
                setChoices((old) => ({ ...old, [row.key]: decision }))
              }
            />
          ))}
        </div>
        {warnings.map((w) => (
          <p role="alert" className="transfer-warning" key={w}>
            {w}
          </p>
        ))}
        {plan.cleaned && (
          <p className="transfer-warning">
            更新后，不再兼容的禅道项目规则将解除组合关联。
          </p>
        )}
        <div className="buttons">
          <button
            className="btn"
            disabled={busy}
            data-initial-focus
            onClick={close}
          >
            取消
          </button>
          <button
            className="btn primary"
            disabled={busy || !!warnings.length}
            onClick={() => (plan.changed ? save(plan) : close())}
          >
            {!plan.changed
              ? "保留本地"
              : plan.overwritten
                ? "确认更新"
                : selectable
                  ? "另存副本"
                  : request.combo
                    ? "保存组合"
                    : "确认添加"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
