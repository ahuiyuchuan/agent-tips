/**
 * 导入和恢复共用读取、解码、状态及互斥控制。恢复前先核实版本并制作独立的安全副本。
 * @author ahui
 */
import { privacyChanges } from "../../lib/backups";
import { PrivacyChanges } from "./PrivacyChanges";
import { restoreImpact } from "../../lib/drafts";
import { Checkbox } from "../ui/checkbox";
import { useUnsaved } from "../../hooks/useUnsaved";
import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  FolderOpen,
  ClipboardPaste,
  Check,
  ShieldCheck,
  ChevronRight,
} from "lucide-react";
import { loadLibrary } from "../../lib/api";
import {
  importPlan,
  importTargets,
  promptDetail,
  type Decision,
  type PlanRow,
} from "../../lib/importPlan";
import {
  parsePackage,
  restoredLibrary,
  shareReview,
  type Share,
} from "../../lib/packages";
import { type Library } from "../../lib/prompts";
import { roleOf } from "../../lib/workflow";
import {
  openPackage,
  useTransferStep,
  reason,
  safetyBackup,
  saveLocal,
} from "../../hooks/useImportExport";
import { Select } from "../ui/select";
import { HoverTip } from "../ui/HoverTip";
import { HelpTip } from "../ui/HelpTip";
import { Modal } from "../ui";
import type { PanelProps } from "./ExportPanel";

export interface ImportProps extends PanelProps {
  revision: number;
  active: string[];
  drafts?: Library["workspaceDrafts"];
  hasDraft: boolean;
  /** 面板仅持有未转入的说明时，个人恢复同样会清空它们，且安全副本不包含这些内容。 */
  panelNotes?: string;
  /** 标题栏和 Esc 必须与正文的取消按钮走同一份编辑保护。 */
  requestClose?: Ref<() => void>;
  create: (body: string) => void;
  /** 等待完整写入再释放导入锁。仅写入成功后调用 done，失败由工作台反馈并保留导入预览。 */
  save: (data: Library, restore: boolean, done: () => void) => Promise<boolean>;
  /** 使用时传入实际落库的有序成员，明确查看时只定位本次写入的目标。 */
  view: (
    ids?: string[],
    reveal?: { prompts: string[]; combos: string[] },
  ) => void;
}
const labels: Record<Decision, string> = {
  keep: "使用本地",
  new: "新增",
  replace: "覆盖本地",
  both: "保留双方",
  skip: "跳过",
  blocked: "整组跳过",
};
function localText(item: NonNullable<PlanRow["local"]>, data: Library) {
  return "body" in item
    ? promptDetail(item)
    : item.ids
        .map(
          (id, i) => i + 1 + ". " + data.prompts.find((p) => p.id === id)?.name,
        )
        .join("\n");
}
/** 差异只用纯文本展示，显式选择覆盖时再列出受影响的引用。 */
export function Compare({
  online = false,
  busy = false,
  row,
  data,
  pack,
  choose,
}: {
  online?: boolean;
  /** 保存中允许查看对比，但不能改动本次已经提交的决策。 */
  busy?: boolean;
  row: PlanRow;
  data: Library;
  pack: Share;
  choose: (d: Decision) => void;
}) {
  const [show, setShow] = useState(online && row.conflict);
  const item = row.local;
  const sameRole =
    !item ||
    !("body" in item) ||
    roleOf(item) === pack.prompts.find((p) => p.key === row.key)?.role;
  const options: Decision[] = row.conflict
    ? [
        ...(row.duplicateCopy ? [] : ["both" as const]),
        "keep",
        ...(sameRole && !row.protectedSource ? ["replace" as const] : []),
        "skip",
      ]
    : item
      ? ["keep", "skip"]
      : ["new", "skip"];
  return (
    <div className="package-row">
      <div className="flex gap-2 items-center">
        <button
          className="flex items-center grow text-left min-w-0 gap-1"
          aria-expanded={show}
          onClick={() => setShow(!show)}
        >
          <ChevronRight className={show ? "rotate-90" : ""} />
          <span className="min-w-0">
            {row.name}
            <small className="muted block">
              {row.kind}
              {item && item.name !== row.name
                ? " · 本地 " + item.name
                : ""} · {show ? "收起" : "查看" + (item ? "差异" : "内容")}
            </small>
          </span>
        </button>
        <span className={"text-caption " + (row.conflict ? "accent" : "muted")}>
          {row.status}
        </span>
        {row.decision !== "blocked" && (!online || row.conflict) && (
          <Select
            className="!w-32 shrink-0"
            disabled={busy}
            label={"处理 " + row.name}
            value={row.decision}
            onChange={(v) => choose(v as Decision)}
            options={options
              .filter((d) => !online || d !== "skip")
              .map((d) => [
                d,
                online
                  ? {
                      both: "另存副本",
                      keep: "保留本地",
                      replace: "更新本地",
                      new: "添加",
                      blocked: "无法保存",
                      skip: "跳过",
                    }[d]
                  : labels[d],
              ])}
          />
        )}
      </div>
      {row.decision === "replace" && (
        <p className="transfer-warning">
          覆盖后所有引用同步更新 · {row.impact}
        </p>
      )}
      {show && (
        <div className="mt-2">
          {row.protectedSource && (
            <p className="muted">本地版本已关联其他来源，不能直接覆盖。</p>
          )}
          {item && !sameRole && (
            <p className="muted">用途不同，请保留双方或明确选择本地版本。</p>
          )}
          <div className={item ? "grid grid-cols-2 gap-2" : ""}>
            {item && (
              <div className="min-w-0">
                本地版本<pre>{localText(item, data)}</pre>
              </div>
            )}
            <div className="min-w-0">
              {online ? "在线版本" : "导入版本"}
              <pre>{row.detail}</pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ImportPanel({
  data,
  transfer,
  busy,
  run,
  close,
  revision,
  save,
  active,
  drafts,
  hasDraft,
  panelNotes,
  view,
  create,
  requestClose,
}: ImportProps) {
  const restoring = transfer.mode === "restore";
  const [text, setText] = useState(transfer.raw ?? "");
  const [raw, setRaw] = useState(transfer.raw ?? "");
  // 主动选择文件和剪贴板读取建立可丢弃的起点。输入框里粘贴、手写与后续改动仅留在本次会话。
  const [original, setOriginal] = useState(transfer.raw ?? "");
  const [previousPreview, setPreviousPreview] = useState(transfer.raw ?? "");
  const [discard, setDiscard] = useState<{ replacement?: string }>();
  const [error, setError] = useState("");
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, Decision>>({});
  const [pin, setPin] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const reread = useRef(transfer.reread);
  const [only, setOnly] = useState(false);
  const [safe, setSafe] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [previous] = useState(() =>
    !isTauri() && restoring
      ? Object.keys(localStorage).filter((k) =>
          k.startsWith("agent-tips.safety."),
        )
      : [],
  );
  // 冲突选择和覆盖确认只适用于打开窗口时的库版本，父组件重渲染不能重置基准。
  const [start] = useState(revision);
  const parsed = useMemo(() => {
    if (!raw) return {};
    try {
      const pack = parsePackage(raw);
      if ((pack.type === "backup") !== restoring)
        throw Error(
          restoring
            ? "这是分享内容，请选择导入提示词及组合。"
            : "这是个人备份，请在设置 → 数据中选择恢复。",
        );
      if (pack.type === "backup")
        return { backup: pack, restored: restoredLibrary(data, pack) };
      return { share: pack, review: shareReview(pack) };
    } catch (e) {
      return { error: reason(e) };
    }
  }, [raw, restoring, data]);
  const { share, backup, review } = parsed;
  // 换包以成功解析为准。临时粘贴了不完整的内容、选错个人备份或读文件失败时，
  // 不能让上次已取消的快捷追问默默变回勾选。新包也不能使用上一份冲突选择生成计划。
  const changingPack = !!share && previousPreview !== raw;
  useLayoutEffect(() => {
    if (!changingPack) return;
    setChoices({});
    setAssignments({});
    setPin(true);
    setOnly(false);
    setConfirm(false);
    setPreviousPreview(raw);
  }, [changingPack, raw]);
  const impact = useMemo(
    () =>
      parsed.restored
        ? restoreImpact(data, parsed.restored, drafts ?? data.workspaceDrafts)
        : "",
    [data, parsed.restored, drafts],
  );
  const plan = useMemo(
    () =>
      share && !changingPack
        ? importPlan(data, share, choices, pin, active, undefined, assignments)
        : undefined,
    [share, changingPack, data, choices, pin, active, assignments],
  );
  const step = useTransferStep(!!(plan || backup), busy);
  const conflicts =
    plan?.rows.filter((r) => r.conflict && r.decision !== "blocked") ?? [];
  const skipped = plan?.rows.filter(
    (r) => r.decision === "skip" || r.decision === "blocked",
  ).length;
  const overwritten = !!plan?.overwritten;
  const [done, setDone] = useState<{
    use?: { ids: string[]; label: string };
    reveal?: { prompts: string[]; combos: string[] };
    msg: string;
  }>();
  // 提交控件在完成时会卸载。将焦点交给安全的“完成”，继续按回车不会直接替换工作台。
  const finish = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (done && !busy) finish.current?.focus({ preventScroll: true });
  }, [done, busy]);
  const dirty = !restoring && !done && !!text.trim() && text !== original;
  useUnsaved(dirty, "导入正文");
  const cancel = () => {
    if (busy) return;
    if (dirty) setDiscard({});
    else close();
  };
  useImperativeHandle(requestClose, () => cancel);
  const accept = (value: string, loaded = false) => {
    setError("");
    if (!value.trim()) {
      setError("没有可读取的内容");
      return;
    }
    if (loaded) setOriginal(value);
    setText(value);
    setRaw(value);
  };
  const load = (action: () => Promise<string | null>) =>
    run(async () => {
      setError("");
      try {
        const v = await action();
        if (v === null) return;
        if (dirty && v.trim() && v !== text) setDiscard({ replacement: v });
        else accept(v, true);
      } catch (e) {
        setError(reason(e));
      }
    });
  const selectFile = (file: File | null) =>
    load(async () => {
      const opened = await openPackage(file);
      if (!opened) return null;
      reread.current = opened.reread;
      return opened.raw;
    });
  const choose = () => (isTauri() ? selectFile(null) : input.current?.click());
  const setAll = (decision: Decision) =>
    setChoices({
      ...choices,
      ...Object.fromEntries(conflicts.map((r) => [r.key, decision])),
    });
  const apply = () => {
    if (busy) return;
    if ((backup || overwritten) && !confirm) {
      setConfirm(true);
      return;
    }
    setConfirm(false);
    run(async () => {
      try {
        setError("");
        // 再读后仍只提交用户确认的快照。若内容变化，不生成安全副本也不写库。
        if (backup && reread.current && (await reread.current()) !== raw)
          throw Error("备份文件已变化，请返回选择并重新核对。");
        if (start !== revision || (await loadLibrary()).revision !== revision)
          throw Error("本地数据已变化，请关闭后重新加载并检查冲突。");
        const next = parsed.restored ?? plan?.next;
        if (!next || plan?.issues.length) return;
        // 相同库版本的安全副本已创建时，写库失败后只重试写入。每次仍须校验文件和库版本。
        if (backup && !safe) setSafe(await safetyBackup(data));
        const saved = await save(next, !!backup, () => {
          const msg = backup
            ? "已恢复备份，安全副本已保留"
            : "导入完成 · 新增 " +
              plan!.added +
              " · 覆盖 " +
              plan!.overwritten +
              " · 追加追问 " +
              plan!.shortcutCount +
              (plan!.notices.length ? " · " + plan!.notices.join("，") : "");
          // 结果与后续操作同处对话框，避免再发一份相同通知。
          setDone({ msg, ...(plan ? importTargets(plan) : {}) });
        });
        if (!saved)
          setError(
            backup
              ? "恢复未完成，原库及安全副本已保留。请检查存储状态后重试。"
              : "导入未完成，请检查本机存储状态后重试。",
          );
      } catch (e) {
        setError(reason(e));
      }
    });
  };
  if (done) {
    const { prompts, combos } = done.reveal ?? { prompts: [], combos: [] };
    return (
      <>
        <div className="scroll">
          <div className="transfer-summary" role="status">
            <ShieldCheck />
            {done.msg}
          </div>
          {safe && (
            <p className="muted mt-3">
              {isTauri()
                ? "安全备份位置 · " + safe
                : "安全副本已保存在当前浏览器，可在恢复页下载。"}
            </p>
          )}
        </div>
        <div className="buttons mt-4">
          <button ref={finish} className="btn" disabled={busy} onClick={close}>
            完成
          </button>
          {(!combos.length || prompts.length > 0) && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => view(undefined, { prompts, combos: [] })}
            >
              查看提示词库
            </button>
          )}
          {combos.length > 0 && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => view(undefined, { prompts: [], combos })}
            >
              查看常用组合
            </button>
          )}
          {done.use && (
            <HoverTip content={done.use.label} overflowOnly>
              <button
                className="btn primary min-w-0 max-w-full"
                disabled={busy}
                onClick={() => view(done.use?.ids)}
              >
                <span className="truncate">{done.use.label}</span>
              </button>
            </HoverTip>
          )}
        </div>
      </>
    );
  }
  const warning = error || parsed.error || plan?.issues[0];
  const plain =
    !restoring &&
    !!text.trim() &&
    !/^\s*[[{]/.test(text) &&
    !text.includes('"AgentTips"') &&
    text.length <= 524288;
  return (
    <>
      <div ref={step.body} className="scroll transfer">
        {!backup && !share && (
          <>
            <p className="muted">
              {restoring
                ? "选择个人备份文件。恢复前会显示影响并创建安全备份。"
                : "选择分享文件，或主动粘贴分享内容。普通文本可以另建提示词。"}
            </p>
            <div className="flex gap-2">
              <button
                ref={step.back}
                className="btn"
                disabled={busy}
                onClick={choose}
              >
                <FolderOpen />
                {restoring ? "选择个人备份" : "从文件导入"}
              </button>
              <input
                hidden
                type="file"
                ref={input}
                accept={
                  restoring ? ".agenttips-backup.json" : ".agenttips.json"
                }
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) selectFile(file);
                }}
              />
              {!restoring && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    load(async () => {
                      try {
                        return await navigator.clipboard.readText();
                      } catch {
                        throw Error("剪贴板不可用，请手动粘贴。");
                      }
                    })
                  }
                >
                  <ClipboardPaste />
                  从剪贴板导入
                </button>
              )}
            </div>
            {!restoring && (
              <textarea
                className="field"
                disabled={busy}
                rows={7}
                placeholder="粘贴分享内容或普通提示词"
                value={text}
                onChange={(e) => {
                  setRaw("");
                  setText(e.target.value);
                  setError("");
                }}
              />
            )}
            {previous.map((key, i) => (
              <button
                className="btn"
                key={key}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await saveLocal(
                      "安全备份-" + (i + 1) + ".agenttips-backup.json",
                      localStorage.getItem(key)!,
                    );
                  })
                }
              >
                下载浏览器安全副本 {i + 1}
              </button>
            ))}
          </>
        )}
        {backup && (
          <>
            <div className="transfer-summary" tabIndex={-1}>
              个人备份 · {new Date(backup.created).toLocaleString()}
            </div>
            <p>
              提示词 {data.prompts.length} → {backup.prompts.length} · 组合{" "}
              {data.combos.length} → {backup.combos.length} · 追问{" "}
              {data.shortcutIds.length} → {backup.shortcutIds.length} · 项目规则{" "}
              {data.integration.rules.length} → {backup.rules.length}
            </p>
            <p>
              替换上述数据、收藏、主题与历史开关。
              {backup.organization
                ? "分类、流程与阶段采用备份配置。"
                : "旧备份未包含组织配置，沿用本机分类、流程与阶段。"}
              {backup.history
                ? "历史将从 " +
                  data.history.length +
                  " 条替换为 " +
                  backup.history.length +
                  " 条。"
                : "备份不包含历史，将保留本机 " + data.history.length + " 条。"}
              不会迁移账号、站点或发起登录。
            </p>
            <p className="transfer-warning">
              {impact}
              恢复前会在本机保存明文安全副本，包含有效上一版、复制历史和项目资料路径或链接。个人备份和安全副本均不含工作台草稿。
              {backup.previousPrompts === undefined
                ? "旧备份仅沿用内容相同的本机上一版。"
                : "上一版记录将替换为 " +
                  backup.previousPrompts.length +
                  " 条。"}
              {hasDraft
                ? "当前工作台有草稿或暂选，恢复后会清空，建议先取消并保存所需内容。"
                : "恢复会重置工作台。"}
              {panelNotes &&
                "禅道面板尚未带入的" + panelNotes + "不会写入安全副本。"}
              仅恢复可信来源的个人备份。
            </p>
            {safe && <p>安全副本 · {safe}</p>}
          </>
        )}
        {plan && share && review && (
          <>
            <div className="transfer-summary" tabIndex={-1}>
              {share.prompts.length} 条提示词 · {share.combos.length} 个组合 ·{" "}
              {share.shortcuts.length} 个快捷追问
              <HelpTip title="如何处理导入冲突">
                相同内容可复用。保留双方会另存副本，使用本地会引用已有版本。覆盖会更新全部引用，跳过组合所需的提示词会跳过整套组合。
              </HelpTip>
            </div>
            <p className="muted text-caption">
              预计新增 {plan.added} · 复用{" "}
              {plan.rows.filter((r) => r.decision === "keep").length} · 冲突{" "}
              {conflicts.length} · 覆盖 {plan.overwritten} · 跳过 {skipped}
            </p>
            {plan.reports.map((row) => (
              <div key={row.key} className="organization-row">
                <strong>{row.label}</strong>
                <Select
                  label={row.label}
                  value={row.value}
                  disabled={busy}
                  options={row.options}
                  onChange={(value) =>
                    setAssignments({ ...assignments, [row.key]: value })
                  }
                />
              </div>
            ))}
            {plan.notices.length > 0 && (
              <p className="muted text-caption break-words">
                {plan.notices.join("，")}
              </p>
            )}
            {(review.risks.length > 0 || review.files.length > 0) && (
              <p className="transfer-warning">
                {review.risks.length > 0 &&
                  "请检查" + review.risks.join("、") + "。"}
                {review.files.length > 0 &&
                  "本地引用 " +
                    review.files.length +
                    " 条。只保留路径，导入后可在编辑器中检查并重新关联。"}
              </p>
            )}
            {!!share.shortcuts.length && (
              <label>
                <Checkbox
                  disabled={busy}
                  checked={pin}
                  onChange={(e) => setPin(e.target.checked)}
                />{" "}
                追加到快捷追问（新增 {plan.shortcutCount} 条，不调整原顺序）
              </label>
            )}
            {plan.cleaned && (
              <p className="transfer-warning">
                不再适用的项目默认组合将取消关联。
              </p>
            )}
            {!!conflicts.length && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="mr-auto">
                  <Checkbox
                    checked={only}
                    onChange={(e) => setOnly(e.target.checked)}
                  />{" "}
                  只看差异（仍导入全部未跳过项）
                </label>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => setAll("both")}
                >
                  冲突全部另存
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => setAll("keep")}
                >
                  冲突使用本地
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => setAll("skip")}
                >
                  跳过冲突
                </button>
              </div>
            )}
            <div className="transfer-list scroll">
              {plan.rows
                .filter((r) => !only || !conflicts.length || r.conflict)
                .map((r) => (
                  <Compare
                    key={r.key}
                    busy={busy}
                    row={r}
                    data={data}
                    pack={share}
                    choose={(v) => setChoices({ ...choices, [r.key]: v })}
                  />
                ))}
            </div>
            {!plan.changed && (
              <p className="muted">
                没有需要写入的变更。已存在的内容保持原样。
              </p>
            )}
          </>
        )}
      </div>
      {warning && (
        <p role="alert" className="danger my-2">
          {warning}
        </p>
      )}
      <div className="buttons mt-4">
        {busy && <span className="muted mr-auto">正在处理…</span>}
        {(backup || plan) && (
          <button
            className="btn mr-auto"
            disabled={busy}
            onClick={() => {
              setRaw("");
              setError("");
            }}
          >
            返回选择
          </button>
        )}
        <button className="btn" onClick={cancel} disabled={busy}>
          取消
        </button>
        {backup || plan ? (
          <button
            className="btn primary"
            disabled={
              busy || !!plan?.issues.length || (!!plan && !plan.changed)
            }
            onClick={apply}
          >
            <Check />
            {backup ? "恢复个人备份" : "确认导入"}
          </button>
        ) : (
          !restoring && (
            <>
              {plain && (
                <button
                  disabled={busy}
                  className="btn"
                  onClick={() => create(text)}
                >
                  作为新提示词创建
                </button>
              )}
              <button
                disabled={busy || !text.trim()}
                className="btn primary"
                onClick={() => accept(text)}
              >
                预览导入
              </button>
            </>
          )
        )}
      </div>
      {discard && (
        <Modal
          confirmation="danger"
          title={discard.replacement ? "替换导入正文？" : "放弃导入正文？"}
          close={() => setDiscard(undefined)}
        >
          <p className="muted">
            输入框中的修改尚未保存，{discard.replacement ? "替换" : "关闭"}
            后将丢失。
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setDiscard(undefined)}
            >
              继续编辑
            </button>
            <button
              className="btn danger"
              onClick={() => {
                setDiscard(undefined);
                if (discard.replacement) accept(discard.replacement, true);
                else close();
              }}
            >
              {discard.replacement ? "替换正文" : "放弃正文"}
            </button>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal
          confirmation="danger"
          locked={busy}
          title={backup ? "恢复个人备份？" : "确认覆盖本地版本？"}
          close={() => setConfirm(false)}
        >
          <div className="scroll reset-impact mb-4">
            {backup && panelNotes && (
              <p className="danger">
                恢复将丢弃禅道面板尚未带入的{panelNotes}，安全副本不含这些说明。
              </p>
            )}
            {parsed.restored && (
              <PrivacyChanges changes={privacyChanges(data, parsed.restored)} />
            )}
            <p className="muted">
              {backup
                ? impact +
                  "将先备份当前个人数据，再替换库、规则及所列偏好，清空工作台与临时选择。安全副本不含草稿，创建失败时不会继续。"
                : "将覆盖 " +
                  plan?.overwritten +
                  " 项，所有引用将同步使用新版本。复制历史正文保持原样。"}
            </p>
          </div>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              disabled={busy}
              onClick={() => setConfirm(false)}
            >
              取消
            </button>
            <button className="btn danger" disabled={busy} onClick={apply}>
              {backup ? "备份并恢复" : "确认覆盖"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
