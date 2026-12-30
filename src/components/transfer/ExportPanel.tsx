/**
 * 主动选择与自动依赖分开显示。只生成分享副本，文件名与路径变量的修改都不会回写模板。
 * @author ahui
 */
import { writeClipboardText } from "../../lib/clipboard";
import { Checkbox } from "../ui/checkbox";
import { useEffect, useMemo, useState } from "react";
import { Copy, Save, Eye, FileWarning } from "lucide-react";
import { toast } from "sonner";
import { isTauri } from "@tauri-apps/api/core";
import { localCategories, matches, type Library } from "../../lib/prompts";
import {
  buildBackup,
  buildShare,
  encodePackage,
  filename,
  none,
  portableShare,
  shareReview,
  ShareVariableError,
  type Transfer,
  type Selection,
} from "../../lib/packages";
import {
  reason,
  saveLocal,
  useTransferStep,
} from "../../hooks/useImportExport";
import { SearchInput } from "../ui/search-input";
import { Select } from "../ui/select";
import { HelpTip } from "../ui/HelpTip";
import { HoverTip } from "../ui/HoverTip";
import { SegmentedControl } from "../ui/segmented-control";
import { FieldLabel } from "../ui";

export type Job = (action: () => Promise<void>) => void;
export interface PanelProps {
  data: Library;
  transfer: Transfer;
  busy: boolean;
  run: Job;
  close: () => void;
}
const tabs = { prompts: "提示词", combos: "常用组合", shortcuts: "快捷追问" };
type Tab = keyof Selection;

/** 支持跨分类、搜索和类型的独立勾选。只对当前显示项执行全选或取消。 */
export function ExportPanel({ data, transfer, busy, run, close }: PanelProps) {
  const personal = transfer.mode === "backup";
  const [snapshotName, setSnapshotName] = useState(
    transfer.snapshot?.name ?? "",
  );
  const [previous, setPrevious] = useState(false);
  const [history, setHistory] = useState(false);
  const [materials, setMaterials] = useState(false);
  const [tab, setTab] = useState<Tab>("prompts");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [includeStages, setIncludeStages] = useState(false);
  const [picked, setPicked] = useState(transfer.selection ?? none);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [preview, setPreview] = useState(!!transfer.selection);
  const step = useTransferStep(preview, busy);
  const [convert, setConvert] = useState(false);
  const [custom, setCustom] = useState(new Map<string, string>());
  const [manual, setManual] = useState(!!transfer.error);
  const [error, setError] = useState(transfer.error ?? "");
  // 临时组合只参与当前分享封装，组件关闭后不会进入持久化的 Library。
  const shareData = useMemo(() => {
    if (!transfer.snapshot) return data;
    return {
      ...data,
      combos: [
        ...data.combos,
        {
          id: transfer.snapshot.id,
          name: snapshotName.trim(),
          ids: transfer.snapshot.ids,
          star: false,
        },
      ],
    };
  }, [data, snapshotName, transfer.snapshot]);
  const byId = useMemo(
    () => new Map(data.prompts.map((p) => [p.id, p])),
    [data.prompts],
  );
  const total = Object.values(picked).reduce((n, v) => n + v.length, 0);
  const all: Selection = {
    prompts: data.prompts.map((p) => p.id),
    combos: shareData.combos.map((c) => c.id),
    shortcuts: data.shortcutIds,
  };
  const options =
    tab === "combos"
      ? shareData.combos.filter((c) =>
          c.name.toLowerCase().includes(q.toLowerCase().trim()),
        )
      : (tab === "prompts"
          ? data.prompts
          : data.shortcutIds.map((id) => byId.get(id)!)
        ).filter(
          (p) => (!category || p.category === category) && matches(p, q),
        );
  const selected = new Set(picked[tab]);
  const shown = options.filter((p) => !selectedOnly || selected.has(p.id));
  const allShown = !!shown.length && shown.every((i) => selected.has(i.id));
  const toggle = (ids: string[], on: boolean) => {
    const changed = new Set(selected);
    ids.forEach((id) => (on ? changed.add(id) : changed.delete(id)));
    setPicked({ ...picked, [tab]: [...changed] });
  };
  const prepared = useMemo(() => {
    if (personal || !total) return {};
    if (transfer.snapshot && !snapshotName.trim())
      return { error: "请填写分享名称" };
    try {
      const pack = buildShare(shareData, picked, includeStages);
      return { pack, review: shareReview(pack) };
    } catch (e) {
      return { error: reason(e) };
    }
  }, [shareData, personal, picked, total, includeStages]);
  const { pack, review } = prepared;
  // 重算依赖后只遗忘实际离开分享包的路径。即使全清也不代用户关闭本次转换，
  // 临时名称无效或组合暂时不可用时先保留填写，待下一次有效预览核实。
  useEffect(() => {
    if (!custom.size || (!review && total)) return;
    const kept = new Map(
      [...custom].filter(([path]) => review?.names.has(path)),
    );
    if (kept.size !== custom.size) setCustom(kept);
  }, [review, total, custom]);
  const names = new Map(review?.names);
  custom.forEach((name, path) => {
    if (names.has(path)) names.set(path, name);
  });
  const result = useMemo(() => {
    if (!preview || !pack || !review) return {};
    try {
      const doc = convert ? portableShare(pack, names, review.fields) : pack;
      return { doc, body: encodePackage(doc) };
    } catch (e) {
      return {
        error: reason(e),
        field: e instanceof ShareVariableError ? e.path : undefined,
      };
    }
  }, [preview, pack, review, convert, custom]);
  const title = personal
    ? "Agent Tips 个人备份 " + new Date().toISOString().slice(0, 10)
    : total === 1
      ? (pack?.combos[0]?.name ?? pack?.prompts[0]?.name ?? "分享")
      : "Agent Tips 分享";
  const submit = (file: boolean) =>
    run(async () => {
      setError("");
      try {
        const raw = personal
          ? encodePackage(buildBackup(data, history, materials, previous))
          : result.body;
        if (!raw) return;
        if (file) {
          if (!(await saveLocal(filename(title, personal), raw))) {
            toast.info("已取消保存");
            return;
          }
          toast.success(
            isTauri()
              ? personal
                ? "已创建个人备份"
                : "已导出分享文件"
              : "已请求浏览器下载，请检查下载目录",
          );
        } else {
          try {
            await writeClipboardText(raw);
          } catch {
            setManual(true);
            setError("剪贴板不可用，请手动复制下方内容或导出文件。");
            return;
          }
          toast.success("已复制可导入的分享内容");
        }
        close();
      } catch (e) {
        setError(reason(e));
      }
    });
  const explicitlyIncluded = new Set([...picked.prompts, ...picked.shortcuts]);
  const dependencyIds = new Set(
    shareData.combos
      .filter((c) => picked.combos.includes(c.id))
      .flatMap((c) => c.ids),
  );
  const extras = data.prompts.filter(
    (p) => dependencyIds.has(p.id) && !explicitlyIncluded.has(p.id),
  );
  return (
    <>
      {/* WebView 中 fieldset 的匿名内容盒可越过自身滚动边界，盖住页脚。
          沿用表单的整组禁用语义，让普通容器独立承担可视区和裁切。 */}
      <fieldset className="contents" disabled={busy}>
        <div ref={step.body} className="scroll transfer">
          {transfer.snapshot && (
            <div className="flex flex-col gap-2">
              <FieldLabel
                htmlFor="share-name"
                required
                className="field-name field-label-block"
              >
                分享名称
              </FieldLabel>
              <input
                id="share-name"
                className="field"
                disabled={busy}
                maxLength={80}
                value={snapshotName}
                required
                aria-required="true"
                aria-invalid={!snapshotName.trim()}
                onChange={(event) => {
                  setError("");
                  setSnapshotName(event.target.value);
                }}
              />
              <span className="muted text-caption">
                仅用于本次分享包，临时组合不会保存到本地库。
              </span>
            </div>
          )}
          {personal ? (
            <>
              <p className="transfer-summary">
                {data.prompts.length} 条提示词 · {data.combos.length} 个组合 ·{" "}
                {data.shortcutIds.length} 个追问 ·{" "}
                {data.integration.rules.length} 条规则
              </p>
              <p>
                包含分类、流程、阶段、收藏与顺序、主题、历史开关及项目规则。不含站点、登录凭据、工单缓存、工作台草稿和文件实体。
              </p>
              <label className="flex gap-2 items-center">
                <Checkbox
                  checked={history}
                  onChange={(e) => setHistory(e.target.checked)}
                />
                包含 {data.history.length} 条复制历史
              </label>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={previous}
                  onChange={(event) => setPrevious(event.target.checked)}
                />
                包含现有提示词的上一版正文（可能含脱敏前的内容）
              </label>
              <label className="flex gap-2 items-center">
                <Checkbox
                  checked={materials}
                  onChange={(event) => setMaterials(event.target.checked)}
                />
                包含项目规则中保存的{" "}
                {data.integration.rules.reduce(
                  (sum, rule) => sum + rule.materials.length,
                  0,
                )}{" "}
                条常用资料路径或链接
              </label>
              <p className="transfer-warning">
                备份为明文，不含草稿。未勾选上一版时，恢复将清除本机上一版记录。历史和项目资料可能包含业务正文、内网链接、个人路径及输入内容，请保存在可信的本地目录。
              </p>
            </>
          ) : !preview ? (
            <>
              <div className="flex flex-wrap gap-2 items-center">
                <SegmentedControl<Tab>
                  label="分享类型"
                  className="stage-list"
                  value={tab}
                  onValueChange={(v) => {
                    setTab(v);
                    setQ("");
                    setCategory("");
                  }}
                  items={(Object.keys(tabs) as Tab[]).map((value) => ({
                    value,
                    label: tabs[value] + " " + picked[value].length,
                  }))}
                />
                <HoverTip content="选择全部提示词、组合和快捷追问，包含筛选外的内容">
                  <button
                    className="btn ml-auto"
                    onClick={() => {
                      setPicked(all);
                      setSelectedOnly(false);
                    }}
                  >
                    全部内容
                  </button>
                </HoverTip>
                <button
                  className="btn"
                  disabled={!total}
                  onClick={() => {
                    setPicked(none);
                    setSelectedOnly(false);
                  }}
                >
                  清空选择
                </button>
              </div>
              <div className="search-toolbar">
                <SearchInput
                  placeholder="搜索分享内容"
                  value={q}
                  onChange={setQ}
                />
                {tab !== "combos" && (
                  <Select
                    label="分享分类"
                    value={category}
                    onChange={setCategory}
                    className="!w-32"
                    options={[
                      ["", "全部分类"],
                      ...localCategories(data.prompts, data.organization).map(
                        (k) => [k, k] as const,
                      ),
                    ]}
                  />
                )}
              </div>
              <div className="flex items-center gap-3 text-caption muted">
                <label>
                  <Checkbox
                    checked={allShown}
                    mixed={
                      shown.some((i) => selected.has(i.id)) &&
                      shown.some((i) => !selected.has(i.id))
                    }
                    disabled={!shown.length}
                    onChange={(e) =>
                      toggle(
                        shown.map((i) => i.id),
                        e.target.checked,
                      )
                    }
                  />{" "}
                  {allShown ? "取消全选当前结果" : "全选当前结果"} (
                  {shown.length})
                </label>
                <label>
                  <Checkbox
                    checked={selectedOnly}
                    onChange={(e) => setSelectedOnly(e.target.checked)}
                  />{" "}
                  仅看已选
                </label>
                <HelpTip title="分享会包含哪些内容">
                  勾选组合自动包含依赖。追问按侧栏顺序分享。全部内容包括快捷追问，收藏和历史不会分享。
                </HelpTip>
              </div>
              <div className="transfer-list scroll">
                {shown.map((item) => (
                  <label className="transfer-line" key={item.id}>
                    <Checkbox
                      checked={selected.has(item.id)}
                      onChange={(e) => toggle([item.id], e.target.checked)}
                    />
                    <span className="grow min-w-0">{item.name}</span>
                    <small className="muted">
                      {"ids" in item ? item.ids.length + " 条" : item.category}
                    </small>
                  </label>
                ))}
                {!shown.length && (
                  <div className="empty">此范围没有可选条目</div>
                )}
              </div>
              <div className="muted text-caption">
                主动选择 {total} 项 · 自动包含 {extras.length} 条依赖 · 共{" "}
                {pack?.prompts.length ?? 0} 条提示词
              </div>
              <label className="flex gap-2 items-center">
                <Checkbox
                  checked={includeStages}
                  onChange={(e) => setIncludeStages(e.target.checked)}
                />
                包含所选提示词关联的启用流程与阶段
                {includeStages
                  ? "（" +
                    (pack?.stages ?? [])
                      .map((s) => s.flow + " / " + s.name)
                      .join("、") +
                    "）"
                  : ""}
              </label>
              {!!extras.length && (
                <details>
                  <summary>查看自动包含的依赖</summary>
                  {extras.map((p) => p.name).join("、")}
                </details>
              )}
            </>
          ) : (
            pack &&
            review && (
              <>
                <div className="transfer-summary" tabIndex={-1}>
                  {title} · {pack.prompts.length} 条提示词 ·{" "}
                  {pack.combos.length} 个组合 · {pack.shortcuts.length} 个追问
                </div>
                <p className="muted text-caption">
                  只分享原始模板及依赖，不附带填写内容、收藏、历史或附件。请核对下方正文，自动提醒无法识别全部敏感内容。
                </p>
                {!!review.risks.length && (
                  <div className="transfer-warning">
                    <FileWarning />
                    请检查 {review.risks.join("、")}
                  </div>
                )}
                {!!review.files.length && (
                  <details open>
                    <summary>
                      本机路径 {review.files.length} 条 ·{" "}
                      {convert && names.size
                        ? result.doc
                          ? `转换 ${names.size} 条${review.retained.size ? "，仍有 " + review.retained.size + " 条含原文" : ""}`
                          : "未生成分享内容"
                        : "保留原文"}
                    </summary>
                    {review.names.size > 0 && (
                      <label>
                        <Checkbox
                          disabled={busy}
                          checked={convert}
                          onChange={(e) => {
                            setError("");
                            setConvert(e.target.checked);
                          }}
                        />{" "}
                        将可转换的路径改为必填变量，仅影响本次分享
                      </label>
                    )}
                    {review.files.map((path) => (
                      <div key={path} className="transfer-line">
                        <span className="grow min-w-0 text-caption">
                          {path}
                        </span>
                        {convert &&
                          (names.has(path) ? (
                            <>
                              {review.retained.has(path) && (
                                <small>部分位置保留原文</small>
                              )}
                              <input
                                disabled={busy}
                                className="field !w-48"
                                maxLength={80}
                                aria-label={"路径变量 " + path}
                                value={names.get(path)}
                                aria-invalid={result.field === path}
                                aria-describedby={
                                  result.field === path
                                    ? "share-error"
                                    : undefined
                                }
                                onChange={(e) => {
                                  // 上次剪贴板或文件写入失败不能遮住当前内容的校验错误。
                                  setError("");
                                  setCustom(
                                    new Map(custom).set(path, e.target.value),
                                  );
                                }}
                              />
                            </>
                          ) : (
                            <small>保留原文</small>
                          ))}
                      </div>
                    ))}
                  </details>
                )}
                {(result.body?.length ?? 0) > 6000 && (
                  <p className="transfer-warning">
                    正文较长，聊天软件可能截断，建议导出文件。
                  </p>
                )}
                {result.doc?.combos.map((c) => (
                  <p key={c.key}>
                    <strong>{c.name}</strong> ·{" "}
                    {c.refs
                      .map((k) => pack.prompts.find((p) => p.key === k)?.name)
                      .join(" → ")}
                  </p>
                ))}
                {result.doc?.prompts.map((p) => (
                  <details
                    key={p.key}
                    open={convert || pack.prompts.length === 1}
                  >
                    <summary>
                      {p.name} · {p.category}
                    </summary>
                    <pre>{p.body}</pre>
                  </details>
                ))}
                {manual && (
                  <textarea
                    className="field"
                    aria-label="可导入的分享内容"
                    rows={4}
                    readOnly
                    onFocus={(e) => e.target.select()}
                    value={result.body ?? ""}
                  />
                )}
              </>
            )
          )}
        </div>
      </fieldset>
      {(error || prepared.error || result.error) && (
        <p id="share-error" role="alert" className="danger my-2">
          {prepared.error || result.error || error}
        </p>
      )}
      <div className="buttons mt-4">
        {preview && !transfer.selection && (
          <button
            className="btn mr-auto"
            disabled={busy}
            onClick={() => {
              // 锁定已经核对过的名称，包括默认名称。新增同名变量交由预览校验，禁止退回原路径。
              if (convert) setCustom(names);
              setPreview(false);
              setError("");
            }}
          >
            返回选择
          </button>
        )}
        <button className="btn" disabled={busy} onClick={close}>
          取消
        </button>
        {personal ? (
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => submit(true)}
          >
            <Save />
            保存个人备份
          </button>
        ) : preview ? (
          <>
            <button
              disabled={
                !result.body ||
                busy ||
                (!!transfer.snapshot && !snapshotName.trim())
              }
              className={"btn " + (transfer.file ? "" : "primary")}
              onClick={() => submit(false)}
            >
              <Copy />
              复制分享内容
            </button>
            <button
              disabled={
                !result.body ||
                busy ||
                (!!transfer.snapshot && !snapshotName.trim())
              }
              className={"btn " + (transfer.file ? "primary" : "")}
              onClick={() => submit(true)}
            >
              <Save />
              导出文件
            </button>
          </>
        ) : (
          <HoverTip
            content={
              !total ? "请先选择要分享的内容" : "核对本次分享的正文及组合依赖"
            }
          >
            <button
              disabled={!total || !!prepared.error}
              className="btn primary"
              ref={step.back}
              onClick={() => {
                step.remember();
                setPreview(true);
              }}
            >
              <Eye />
              预览分享
            </button>
          </HoverTip>
        )}
      </div>
    </>
  );
}
