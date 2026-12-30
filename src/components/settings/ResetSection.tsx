/**
 * 设置页只负责展示恢复范围、取得确认并反馈失败原因。备份与写入由工作台统一执行，
 * 防止用户在备份完成前离开页面或通过连续点击启动第二次恢复。
 * @author ahui
 */
import { useRef, useState } from "react";
import type { Library } from "../../lib/prompts";
import { fillMissing } from "../../lib/reset";
import type { ResetKind, BuiltinsPlan } from "../../lib/reset";
import { Modal } from "../ui";
import { revealConfirmError } from "../ui/scroll";

interface Props {
  data: Library;
  /** 成功后由调用方展示备份位置，失败抛出可直接展示的本机错误。 */
  reset?: (kind: ResetKind, preview?: BuiltinsPlan) => Promise<string>;
  /** 未保存的站点和项目规则仅存在于设置页内存，完全重置前需要单独提醒。 */
  dirtySettings: boolean;
  /** 仅恢复出厂设置会结束面板会话。 */
  panelNotes?: string;
  /** 恢复内置组合会调整规则映射。放弃尚未保存的修改也须等本次恢复成功后才生效。 */
  dirtyRules: boolean;
  editRules: () => void;
  discardRules: () => void;
  busy: boolean;
  pending: boolean;
  setPending: (pending: boolean) => void;
}

// 行内和确认弹窗使用同一份影响说明。数字取自当前版本初始化内容，避免精简后仍展示旧数量。
const actions = [
  {
    kind: "settings",
    name: "恢复默认设置",
    label: "通用和数据偏好",
    summary: "重置外观、侧栏、禅道视图及历史和草稿保存偏好。",
    detail:
      "将重置密度、缩放和启动页，启用「关闭到系统托盘」，关闭自启及定期备份，启用复制历史、草稿保存、在线提示词库和自动刷新。保留提示词、组合、快捷追问、复制历史和草稿。自定义来源、任务来源和项目规则保持不变。",
  },
  {
    kind: "builtins",
    name: "恢复内置提示词库",
    label: "内置内容",
    summary: "补齐缺失的内置分类、流程、阶段、提示词、组合和快捷追问。",
    detail: "保留已有正文、名称、排序和关联。重名时只为补入项添加后缀。",
  },
  {
    kind: "factory",
    name: "恢复出厂设置",
    label: "全部本机数据",
    summary:
      "清空自定义内容、历史和草稿，移除本机禅道配置、项目规则和在线来源缓存。",
    detail:
      "恢复初装内容和默认设置，重置窗口偏好，启用启动检查更新，启用「关闭到系统托盘」，关闭自启及定期备份，移除自定义来源并切回官方精选。仅清除本机工单数据，不修改禅道上的工单。保留 Windows 凭据和自动备份。",
  },
] as const;
type Action = (typeof actions)[number];

/**
 * 有实际变更时先确认范围，失败后保留选择供重试。内置内容已齐全或预览过期时仅展示结果，不创建副本。
 * @param props 工作台恢复入口、设置草稿状态和页面级互斥状态。
 * @returns 数据页末尾的独立恢复分组和按需挂载的确认框。
 */
export function ResetSection({
  data,
  reset,
  dirtySettings,
  panelNotes,
  dirtyRules,
  editRules,
  discardRules,
  busy,
  pending,
  setPending,
}: Props) {
  // 预览一直绑定打开时的原库，不随后台保存无声切换到另一份恢复范围。
  const [selection, setSelected] = useState<{
    action: Action;
    plan?: BuiltinsPlan;
  }>();
  const selected = selection?.action;
  const preview = selection?.plan;
  const [error, setError] = useState("");
  const lock = useRef(false);
  const blocked = busy || pending || !reset;
  const stale = !!preview && preview.source !== data;
  const resultOnly = !!preview && (!preview.changed || (stale && !pending));
  const affectsRules = preview?.changed && !resultOnly && dirtyRules;

  const close = () => {
    if (lock.current) return;
    setSelected(undefined);
    setError("");
  };
  const confirm = async () => {
    // React 提交禁用状态之前仍可能收到第二个事件，先占用同步锁。失败后不自动重试。
    if (!selected || !reset || blocked || lock.current || resultOnly || stale)
      return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      if (preview) await reset(selected.kind, preview);
      else await reset(selected.kind);
      if (affectsRules) discardRules();
      setSelected(undefined);
    } catch (reason) {
      const message =
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : "";
      setError(message || "恢复未完成，请检查备份位置和可用磁盘空间后重试。");
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  return (
    <section className="settings-reset" aria-labelledby="reset-title">
      <h2 id="reset-title" className="text-section font-semibold">
        恢复出厂设置
      </h2>
      <div className="settings-card">
        {actions.map((action) => (
          <div className="setting-row" key={action.kind}>
            <div className="grow">
              <strong>{action.label}</strong>
              <p className="muted" id={"reset-" + action.kind}>
                {action.summary}
              </p>
            </div>
            <button
              type="button"
              className={action.kind === "factory" ? "btn danger" : "btn"}
              aria-haspopup="dialog"
              aria-describedby={"reset-" + action.kind}
              disabled={blocked}
              onClick={() =>
                setSelected({
                  action,
                  plan:
                    action.kind === "builtins" ? fillMissing(data) : undefined,
                })
              }
            >
              {action.name}
            </button>
          </div>
        ))}
        <p className="setting-note muted">
          {reset
            ? "每次恢复前先自动备份。备份失败时不会执行恢复。"
            : "当前环境不支持自动备份，无法执行恢复。"}
        </p>
      </div>
      {selected && resultOnly && (
        <Modal
          title={stale ? "提示词库已变化" : "内置内容已齐全"}
          close={close}
          confirmation="info"
        >
          <p className="muted">
            {stale ? "请重新查看要补齐的内容。" : "没有需要补齐的内容。"}
            未写入备份，保留当前输入。
          </p>
          <div className="buttons">
            <button
              className="btn primary"
              type="button"
              data-initial-focus
              onClick={close}
            >
              知道了
            </button>
          </div>
        </Modal>
      )}
      {selected && !resultOnly && (
        <Modal
          confirmation={
            selected.kind === "factory" || affectsRules ? "danger" : "info"
          }
          title={selected.name + "？"}
          close={close}
          locked={pending}
          dismissOnOutsideClick={false}
        >
          <div className="scroll reset-impact" aria-busy={pending}>
            <p>{selected.summary}</p>
            <p>{selected.detail}</p>
            {preview && (
              <>
                <p className="break-words">
                  将补齐 {preview.additions.join("、")}
                </p>
                {preview.conflicts.map((c) => (
                  <p key={c}>{c}</p>
                ))}
              </>
            )}
            {affectsRules && (
              <p className="danger">
                项目规则尚未保存。请返回项目规则保存修改，或放弃本次修改并恢复内置内容。
              </p>
            )}
            {selected.kind === "factory" && panelNotes && (
              <p className="danger">
                禅道面板尚未带入的{panelNotes}将丢弃，不会写入备份。
              </p>
            )}
            {selected.kind === "factory" && dirtySettings && (
              <p className="danger">
                未保存的禅道地址或项目规则将被放弃，不会写入备份。
              </p>
            )}
            <p className="muted text-caption">
              将先在本机备份提示词库、来源配置和缓存，不含系统凭据。即使已关闭草稿保存，当前输入、工作台保存点和临时草稿也会写入此次副本。备份失败时不会执行恢复。
            </p>
            {error && (
              <p ref={revealConfirmError} className="danger" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="buttons mt-4">
            {affectsRules && (
              <button
                type="button"
                className="btn mr-auto"
                disabled={pending}
                onClick={editRules}
              >
                返回项目规则
              </button>
            )}
            <button
              type="button"
              className="btn"
              data-initial-focus
              disabled={pending}
              onClick={close}
            >
              取消
            </button>
            <button
              type="button"
              className={
                selected.kind === "factory" || affectsRules
                  ? "btn danger"
                  : "btn primary"
              }
              disabled={blocked}
              onKeyDown={(event) => {
                if (
                  event.repeat &&
                  (event.key === "Enter" || event.key === " ")
                )
                  event.preventDefault();
              }}
              onClick={() => void confirm()}
            >
              {pending
                ? "正在备份并恢复…"
                : affectsRules
                  ? "放弃修改并恢复"
                  : "确认" + selected.name}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
