/**
 * 设置页只负责展示恢复范围、取得确认并反馈失败原因。备份与写入由工作台统一执行，
 * 防止用户在备份完成前离开页面或通过连续点击启动第二次恢复。
 * @author ahui
 */
import { useRef, useState } from "react";
import { defaults } from "../../data/defaults";
import type { ResetKind } from "../../lib/reset";
import { Modal } from "../ui";

interface Props {
  /** 成功后由调用方展示备份位置，失败抛出可直接展示的本机错误。 */
  reset?: (kind: ResetKind) => Promise<string>;
  /** 未保存的站点和项目规则仅存在于设置页内存，完全重置前需要单独提醒。 */
  dirtySettings: boolean;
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
    summary: "重置外观、侧栏、禅道视图、桌面全局搜索及历史和草稿保存偏好。",
    detail:
      "将重置密度、缩放和启动页，关闭自启、托盘及定期备份，启用启动检查更新、桌面全局搜索、复制历史、草稿保存、在线提示词库和自动刷新。保留提示词、组合、快捷追问、复制历史和草稿。自定义来源、禅道连接和项目规则保持不变。",
  },
  {
    kind: "builtins",
    name: "恢复内置提示词库",
    label: "内置内容",
    summary: `恢复 ${defaults.prompts.length} 条内置提示词、${defaults.combos.length} 套组合和 ${defaults.shortcutIds.length} 条默认快捷追问。`,
    detail:
      "已修改的内置内容会保留副本，原有引用随副本更新。自定义内容和旧版迁出项仍可用，与内置项同名时会加上「保留」后缀。",
  },
  {
    kind: "factory",
    name: "恢复出厂设置",
    label: "全部本机数据",
    summary:
      "清空自定义内容、历史和草稿，移除本机禅道配置、项目规则和在线来源缓存。",
    detail:
      "恢复初装内容和默认设置，重置窗口偏好，启用启动检查更新，关闭自启、托盘及定期备份，移除自定义来源并切回官方精选。仅清除本机工单数据，不修改禅道上的工单。保留 Windows 凭据和自动备份。",
  },
] as const;
type Action = (typeof actions)[number];

/**
 * 首次点击只打开确认框。焦点落在取消按钮，失败保留本次选择以便检查错误或重试。
 * @param props 工作台恢复入口、设置草稿状态和页面级互斥状态。
 * @returns 数据页末尾的独立恢复分组和按需挂载的确认框。
 */
export function ResetSection({
  reset,
  dirtySettings,
  dirtyRules,
  editRules,
  discardRules,
  busy,
  pending,
  setPending,
}: Props) {
  const [selected, setSelected] = useState<Action>();
  const [error, setError] = useState("");
  const lock = useRef(false);
  const blocked = busy || pending || !reset;
  const affectsRules = selected?.kind === "builtins" && dirtyRules;

  const close = () => {
    if (lock.current) return;
    setSelected(undefined);
    setError("");
  };
  const confirm = async () => {
    // React 提交禁用状态之前仍可能收到第二个事件，先占用同步锁。失败后不自动重试。
    if (!selected || !reset || blocked || lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await reset(selected.kind);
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
              onClick={() => setSelected(action)}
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
      {selected && (
        <Modal
          title={selected.name + "？"}
          close={close}
          locked={pending}
          dismissOnOutsideClick={false}
        >
          <div className="scroll reset-impact" aria-busy={pending}>
            <p>{selected.summary}</p>
            <p>{selected.detail}</p>
            {affectsRules && (
              <p className="danger">
                项目规则尚未保存。请返回项目规则保存修改，或放弃本次修改并恢复内置内容。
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
              <p className="danger" role="alert">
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
