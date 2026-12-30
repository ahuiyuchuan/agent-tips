/**
 * 详情与试填共用当前查看版本。在线模板始终用 React 文本节点显示，
 * 即使正文看起来像文件路径、链接或标记，也不主动探测、读取或执行它。
 * @author ahui
 */
import { useUnsaved } from "../../hooks/useUnsaved";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCopyGuard } from "../../hooks/useCopyGuard";
import { BookPlus, Copy, ExternalLink, Eye, ListPlus } from "lucide-react";
import { compose, notesKey } from "../../lib/prompts";
import type { OnlineItem, OnlinePrompt } from "../../lib/online/catalog";
import { NoteField } from "../References";
import { Modal } from "../ui";
import { Checkbox } from "../ui/checkbox";
import { HelpTip } from "../ui/HelpTip";
import { HoverTip, IconButton } from "../ui/HoverTip";
import { PromptFields } from "../PromptFields";
import { Preview } from "../Composer";
import { onlineUsage, type OnlineActions } from "./onlineActions";
import { useSavedNotice } from "./useSavedNotice";

interface Props extends OnlineActions {
  item: OnlineItem;
  members: OnlinePrompt[];
  trial: boolean;
  stale: boolean;
  latest?: { item: OnlineItem; members: OnlinePrompt[] };
  replace?: (next: OnlineItem, members: OnlinePrompt[]) => void;
  close: () => void;
}

/**
 * 勾选顺序不参与组合排序，以目录声明顺序为准。取消勾选时暂存已填字段以便重新选中，
 * 仅将当前有效变量带入工作台，避免已取消片段的补充需求出现在最终正文。
 * @param props 打开时的模板快照、当前目录是否变化及工作台操作。
 * @returns 模板说明、可选的组合选择区、变量表单与安全预览。
 */
export function PromptDetailDialog({
  item,
  members,
  trial,
  stale,
  latest,
  replace,
  close,
  status,
  viewLocal,
  save,
  copy,
  copyFeedback,
  useItems,
  scope,
  hasMain,
  online,
  busy,
}: Props) {
  const [warning, setWarning] = useState<string>();
  // 304 或无关条目刷新会重建索引对象，按待替换内容判断确认是否过期。
  const candidate = useMemo(
    () =>
      stale && latest
        ? JSON.stringify([latest.item, latest.members])
        : undefined,
    [stale, latest],
  );
  useEffect(() => {
    if (warning && warning !== candidate) setWarning(undefined);
  }, [warning, candidate]);
  const [note, setNote] = useState("");
  // 详情保持模态，外部通知不可操作。成功回调里的查看动作由提交结果生成，不能按同名反查另存的副本。
  const {
    notice: saved,
    setNotice: setSaved,
    interactions,
  } = useSavedNotice<{ message: string; view?: () => void }>();
  const [included, setIncluded] = useState(() => members.map((p) => p.id));
  const [values, setValues] = useState<Record<string, string>>({});
  const [inspect, setInspect] = useState<OnlinePrompt>();
  const selectedIds = useMemo(() => new Set(included), [included]);
  const selected = useMemo(
    () => members.filter((p) => selectedIds.has(p.id)),
    [selectedIds, members],
  );
  const templates = useMemo(
    () => selected.map((p) => ({ ...p, star: false })),
    [selected],
  );
  const template = useMemo(() => compose(templates, {}), [templates]);
  const fieldNames = useMemo(() => new Set(template.fields), [template.fields]);
  const activeValues = Object.fromEntries(
    Object.entries(values).filter(([name]) =>
      name === notesKey ? template.usesNotes : fieldNames.has(name),
    ),
  );
  const result = compose(templates, activeValues);
  const hasFields = !!template.fields.length || template.usesNotes;
  const valid =
    !!result.text.trim() && !result.missing.length && !result.errors.length;
  const complete = selected.length === members.length;
  const combo = "ids" in item;
  const partial = combo && !complete;
  const [invalidField, setInvalidField] = useState<string>();
  const [discard, setDiscard] = useState(false);
  // 仅确认成功复制的那组输入。复制原文、失败或随后修改不能替用户放弃试填。
  const [copied, setCopied] = useState<string>();
  const stamp = JSON.stringify([
    item.id,
    item.version,
    selected.map((p) => [p.id, p.version]),
    activeValues,
    result.text,
  ]);
  const resultGuard = useCopyGuard([stamp]);
  const originalGuard = useCopyGuard([item, selected, inspect]);
  const live = useRef<string>();
  useLayoutEffect(() => {
    live.current = stamp;
    return () => {
      live.current = undefined;
    };
  }, [stamp]);
  const hidden = Object.keys(values).filter(
    (key) => values[key].trim() && !Object.hasOwn(activeValues, key),
  );
  const dirty =
    (partial || Object.values(values).some((value) => value.trim())) &&
    (copied !== stamp || hidden.length > 0);
  useUnsaved(dirty, "在线试填");
  const dismiss = () => (dirty ? setDiscard(true) : close());
  // 没选成员和确实没有正文时仍禁止空写。能在当前表单内修复的首错允许点按钮定位，
  // 与快捷键共用同一校验分支，尚未补齐的内容仍可主动带到工作台。
  const issueField =
    result.issue?.target === "field" ? result.issue.field : result.missing[0];
  const copyDisabled = busy || !selected.length || (!valid && !issueField);
  const copyResult = () => {
    if (copyDisabled) return;
    if (!valid) {
      setInvalidField(issueField);
      if (issueField)
        document.getElementById("online-trial-" + issueField)?.focus();
      return;
    }
    copy(title, result.text, () => setCopied(stamp), {
      conflict: result.conflict,
      matches: resultGuard(),
      segments: result.segments,
    });
  };
  // 原文保留占位符，不把占位符当作本机输入，也不标记试填成功。选择变化或返回后即释放原文重试。
  const copyOriginal = (name: string, text: string) =>
    copy(name, text, undefined, {
      conflict: false,
      matches: originalGuard(),
      segments: [],
    });
  const blocked = busy
    ? "正在处理，请稍候"
    : !selected.length
      ? "请至少选择一条提示词"
      : result.errors.length
        ? "请先修正试填内容"
        : "";
  const unavailable =
    blocked || (stale ? (latest ? "请先查看新版" : "当前条目已移除") : "");
  const state = stale ? undefined : status(item);
  const title =
    !complete && selected.length === 1 ? selected[0].name : item.name;
  const raw = selected.map((p) => p.body).join("\n\n");
  const setField = (key: string, value: string) => {
    if (key === invalidField && value.trim()) setInvalidField(undefined);
    setValues((last) => ({ ...last, [key]: value }));
  };
  // 缺字段不妨碍先带入工作台。四个按钮各自说明范围和不可用原因，避免状态行只报第一项。
  const actionHint = onlineUsage(
    selected.length,
    combo,
    scope,
    hasMain,
    unavailable,
  );
  const copyHint =
    (!busy && issueField && result.issue?.message) ||
    blocked ||
    (result.missing.length
      ? "请先填写必填项 · " + result.missing[0]
      : !valid
        ? "当前没有可复制的正文"
        : (combo
            ? `复制所选 ${selected.length} 项的最终内容`
            : hasFields
              ? "复制已填写变量后的最终内容"
              : "复制提示词正文") + "，不修改工作台");
  const saveHint = busy
    ? "正在处理，请稍候"
    : state === "添加"
      ? partial
        ? "添加整套组合请先全选"
        : combo
          ? "保存整套组合及所需的提示词"
          : "保存模板原文，不包含试填值"
      : state === "已添加"
        ? combo
          ? "查看本地保存的整套组合"
          : "查看已保存的本地版本"
        : combo
          ? "对比并选择整套组合的版本"
          : "对比在线版本和本地版本";
  const useSelection = (append: boolean) => {
    if (unavailable) return;
    useItems(selected, append, activeValues, {
      owner: item,
      applied: close,
      hidden,
      matches: () => live.current === stamp,
    });
  };

  // 目录刷新不主动改变快照。用户明确查看新版时只继承稳定成员中仍具有同名输入的值，
  // 含隐藏在未勾选成员中的暂存值。不同条目、改名变量或移除的字段均不可猜测映射。
  const upgrade = (confirmed = false) => {
    if (!latest || !replace || latest.item.id !== item.id || busy) return;
    const before = new Map(members.map((p) => [p.id, p]));
    const retained = new Set<string>();
    const nextIds: string[] = [];
    const fields = (p: OnlinePrompt) => {
      const row = compose([{ ...p, star: false }], {});
      return new Set([...row.fields, ...(row.usesNotes ? [notesKey] : [])]);
    };
    let added = 0;
    for (const p of latest.members) {
      const old = before.get(p.id);
      if (!old) added++;
      else {
        const original = fields(old);
        for (const name of fields(p))
          if (original.has(name)) retained.add(name);
      }
      if (complete || selectedIds.has(p.id)) nextIds.push(p.id);
    }
    const removed = members.length - latest.members.length + added;
    const lost = Object.keys(values).some(
      (key) => !!values[key] && !retained.has(key),
    );
    if (!confirmed && (lost || removed > 0)) {
      setWarning(candidate);
      return;
    }
    // 警告期间如果又收到另一份目录，不把旧确认借给下一版。
    if (confirmed && warning !== candidate) {
      setWarning(undefined);
      return;
    }
    const summary = [
      added &&
        "新增 " +
          added +
          " 个成员" +
          (complete ? "，已按新版顺序选中" : "，暂未勾选"),
      removed && "已移除 " + removed + " 个成员",
    ].filter(Boolean);
    setNote(
      summary.length
        ? summary.join("。") + "。"
        : "已切换到新版，请核对试填内容。",
    );
    setWarning(undefined);
    setSaved(undefined);
    setValues(
      Object.fromEntries(
        Object.entries(values).filter(([key]) => retained.has(key)),
      ),
    );
    setInvalidField(undefined);
    setIncluded(nextIds);
    replace(latest.item, latest.members);
  };
  const difference =
    state === "本地已修改"
      ? "当前展示的是在线版本，你的本地副本已修改。"
      : state === "有更新"
        ? "在线版本已有更新，已保存的本地内容保持不变。"
        : state === "存在差异"
          ? "在线和本地均有变化，请查看差异后决定如何处理。"
          : "";
  return (
    <Modal
      wide
      title={item.name}
      close={dismiss}
      locked={busy}
      onCopyShortcut={() => {
        if (!inspect && !warning && !discard) copyResult();
      }}
    >
      <div className="scroll prompt-detail">
        <div
          className="prompt-detail-meta text-caption muted"
          data-initial-focus={trial && hasFields ? undefined : true}
          tabIndex={-1}
        >
          <span className="badge">{combo ? "组合" : item.category}</span>
          <span>
            {item.author.startsWith("@") ? item.author : "@" + item.author}
          </span>
          <span>首次收录 {item.createdAt}</span>
          <span>更新于 {item.updatedAt}</span>
          <span>v{item.version}</span>
          {item.license && <span>{item.license}</span>}
        </div>
        <p>{item.description}</p>
        {difference && (
          <div className="online-version text-caption">
            {difference}
            {state === "本地已修改" && viewLocal && (
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => viewLocal?.(item)}
              >
                查看本地版本
              </button>
            )}
          </div>
        )}
        {!!note && !stale && (
          <div className="text-caption muted" role="status">
            {note}
          </div>
        )}
        {!!item.tags.length && (
          <div className="prompt-detail-tags">
            {item.tags.map((tag, index) => (
              <span className="badge" key={index}>
                {tag}
              </span>
            ))}
          </div>
        )}
        <div className="prompt-detail-meta text-caption muted">
          {online.source?.home ? (
            <button
              type="button"
              className="mini"
              onClick={() =>
                void online.open(
                  online.source?.id === "official" && item.path
                    ? "file"
                    : "home",
                  item,
                )
              }
            >
              <ExternalLink />
              {online.source.name}
            </button>
          ) : (
            <span>{online.source?.name}</span>
          )}
          {online.source?.id === "official" && !!item.pr && (
            <button
              type="button"
              className="mini"
              onClick={() => void online.open("pr", item)}
            >
              PR #{item.pr}
              <ExternalLink />
            </button>
          )}
          {online.source?.feedback && (
            <button
              type="button"
              className="mini"
              onClick={() => void online.open("feedback", item)}
            >
              反馈问题
              <ExternalLink />
            </button>
          )}
        </div>
        {combo && (
          <section className="prompt-selection" aria-label="组合内容">
            <div className="prompt-member">
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={complete}
                  mixed={!!selected.length && !complete}
                  onChange={(e) => {
                    setInvalidField(undefined);
                    setIncluded(
                      e.target.checked ? members.map((p) => p.id) : [],
                    );
                  }}
                />
                <strong>{complete ? "取消全选" : "全选"}</strong>
                <span className="muted text-caption">
                  {included.length} / {members.length}
                </span>
              </label>
              <HelpTip title="添加组合时会保存哪些内容">
                勾选决定使用、追加和复制的内容。添加或更新针对整套组合，确认前可以核对所有成员及其本地版本。
              </HelpTip>
            </div>
            {members.map((p, index) => (
              <div key={p.id} className="prompt-member">
                <label className="flex items-center gap-2 grow min-w-0">
                  <Checkbox
                    checked={selectedIds.has(p.id)}
                    onChange={(e) => {
                      const add = e.target.checked;
                      setInvalidField(undefined);
                      setIncluded((last) =>
                        add
                          ? [...last, p.id]
                          : last.filter((id) => id !== p.id),
                      );
                    }}
                  />
                  <span className="muted text-caption">{index + 1}.</span>
                  <span>{p.name}</span>
                </label>
                <IconButton
                  title={"查看" + p.name}
                  onClick={() => setInspect(p)}
                >
                  <Eye />
                </IconButton>
              </div>
            ))}
          </section>
        )}
        {!!selected.length && (
          <>
            <div className="flex items-center justify-between">
              <strong>{partial ? "所选正文" : "提示词正文"}</strong>
              {(hasFields || raw !== result.text) && (
                <HoverTip
                  content={
                    partial
                      ? "复制所选原文，保留变量占位符"
                      : "复制原文，保留变量占位符"
                  }
                >
                  <button
                    type="button"
                    className="btn"
                    onClick={() => copyOriginal(title, raw)}
                    disabled={busy}
                  >
                    <Copy />
                    {partial ? "复制所选原文" : "复制原文"}
                  </button>
                </HoverTip>
              )}
            </div>
            <div className="online-body">{raw}</div>
            {hasFields && (
              <div
                data-initial-field-group={trial || undefined}
                className="prompt-trial"
              >
                <div className="flex items-center gap-1">
                  <strong>试填预览</strong>
                  <HelpTip title="试填内容会保存吗">
                    添加到本地只保存模板原文，试填值保留到关闭详情。点击使用或追加时，才会带入工作台。
                  </HelpTip>
                </div>
                <PromptFields
                  result={result}
                  values={activeValues}
                  invalidField={
                    invalidField && result.missing.includes(invalidField)
                      ? invalidField
                      : undefined
                  }
                  setField={setField}
                  prefix="online-trial-"
                />
                {template.usesNotes && (
                  <NoteField
                    label="任务说明"
                    placeholder="可选，补充本次使用的需求或说明"
                    value={values[notesKey] ?? ""}
                    change={(v) => setField(notesKey, v)}
                  />
                )}
              </div>
            )}
            {(hasFields || raw !== result.text) && (
              <div>
                <strong>最终预览</strong>
                <div className="trial-preview">
                  {result.text ? (
                    <Preview
                      text={result.text}
                      segments={result.segments}
                      blockHint={unavailable}
                      copyBlock={({ name, text, segments }) => {
                        // 只复制当前已选成员的生成段，不将其他试填标记为已复制。
                        copy(name, text, undefined, {
                          conflict: false,
                          matches: resultGuard(),
                          segments,
                        });
                      }}
                      passive
                    />
                  ) : (
                    <span className="muted">填写变量后显示预览</span>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {!inspect && copyFeedback}
      <div className="prompt-detail-state text-caption muted" role="status">
        {saved && !stale && (
          <div className="online-version" {...interactions}>
            <span>{saved.message}</span>
            {saved.view && state !== "已添加" && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={saved.view}
              >
                查看新副本
              </button>
            )}
          </div>
        )}
        {stale ? (
          latest ? (
            <span className="online-version">
              此{combo ? "组合" : "提示词"}已有新版本，当前填写内容已保留。
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => upgrade()}
              >
                查看新版
              </button>
            </span>
          ) : (
            "此条目在最新目录中已不存在，仍可复制当前试填结果。"
          )
        ) : !selected.length ? (
          "请至少选择一条提示词"
        ) : result.errors.length ? (
          <span className="danger">{result.errors[0]}</span>
        ) : result.missing.length ? (
          "尚缺必填项 · " + result.missing.join("、") + "，也可在工作台继续填写"
        ) : result.conflict ? (
          "同时选择了仅分析和修改要求，请核实"
        ) : partial ? (
          state === "添加" ? (
            "添加整套组合请先全选。"
          ) : (
            "勾选仅影响使用、追加和复制。查看及更新针对整套组合。"
          )
        ) : (
          ""
        )}
      </div>
      <div className="buttons prompt-detail-footer">
        <HoverTip content={copyHint}>
          <button
            type="button"
            className="btn mr-auto"
            disabled={copyDisabled}
            aria-description={copyHint}
            onClick={() => copyResult()}
          >
            <Copy />
            {partial ? "复制所选" : hasFields ? "复制结果" : "复制"}
          </button>
        </HoverTip>
        {state && (
          <HoverTip content={saveHint}>
            <button
              type="button"
              className="btn"
              aria-description={saveHint}
              disabled={busy || (state === "添加" && !complete)}
              onClick={() => {
                if (state === "已添加" && saved?.view) {
                  // 编辑返回后状态可能变成「本地已修改」，不再把同一次写入当作刚另存的新副本。
                  setSaved(undefined);
                  saved.view();
                } else if (state === "已添加" && viewLocal) viewLocal(item);
                else
                  save(item, (message, view) => {
                    setSaved({ message, view });
                  });
              }}
            >
              {state === "添加" && <BookPlus />}
              {state === "添加"
                ? combo
                  ? "添加到常用组合"
                  : "添加到本地提示词库"
                : state === "已添加"
                  ? partial
                    ? "查看本地组合"
                    : "查看本地版本"
                  : partial
                    ? "查看整套差异"
                    : "查看差异"}
            </button>
          </HoverTip>
        )}
        <HoverTip content={actionHint.append}>
          <button
            type="button"
            className="btn"
            disabled={!!unavailable}
            aria-description={actionHint.append}
            onClick={() => useSelection(true)}
          >
            <ListPlus />
            {partial ? "追加所选" : "追加到组合"}
          </button>
        </HoverTip>
        <HoverTip content={actionHint.use}>
          <button
            type="button"
            className="btn primary"
            disabled={!!unavailable}
            aria-description={actionHint.use}
            onClick={() => useSelection(false)}
          >
            {partial ? "使用所选" : "使用"}
          </button>
        </HoverTip>
      </div>
      {warning && warning === candidate && (
        <Modal
          confirmation="danger"
          title="切换到新版？"
          close={() => setWarning(undefined)}
          dismissOnOutsideClick={false}
        >
          <p>
            新版已移除成员或无法沿用部分填写值。切换后只保留仍可对应的变量和选择，原有工作台不受影响。
          </p>
          <div className="buttons mt-4">
            <button
              type="button"
              className="btn"
              data-initial-focus
              onClick={() => setWarning(undefined)}
            >
              保留当前内容
            </button>
            <button
              type="button"
              className="btn danger"
              onKeyDown={(e) => {
                if (e.repeat || e.nativeEvent.isComposing) e.preventDefault();
              }}
              onClick={() => upgrade(true)}
            >
              切换到新版
            </button>
          </div>
        </Modal>
      )}
      {discard && (
        <Modal
          confirmation="danger"
          title="放弃本次试填内容？"
          close={() => setDiscard(false)}
        >
          <p className="muted mb-4">关闭后，填写内容和成员选择将丢失。</p>
          <div className="buttons">
            <button
              data-initial-focus
              className="btn"
              onClick={() => setDiscard(false)}
            >
              继续填写
            </button>
            <button className="btn danger" onClick={close}>
              放弃
            </button>
          </div>
        </Modal>
      )}
      {inspect && (
        <Modal wide title={inspect.name} close={() => setInspect(undefined)}>
          <div className="scroll">
            <p className="muted mb-3">{inspect.description}</p>
            <div className="online-body">{inspect.body}</div>
          </div>
          {copyFeedback}
          <div className="buttons mt-4">
            <button
              type="button"
              className="btn"
              onClick={() => copyOriginal(inspect.name, inspect.body)}
              disabled={busy}
            >
              <Copy />
              复制原文
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => setInspect(undefined)}
            >
              返回组合
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
