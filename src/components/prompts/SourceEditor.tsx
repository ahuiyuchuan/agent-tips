/**
 * 抽屉内的单次来源编辑会话。草稿与已保存设置分离，只有密码框保存临时令牌；
 * 连接身份变化会撤销测试，单独修改显示信息不会清除已知失败或成功的测试结果。
 * @author ahui
 */
import { useUnsaved } from "../../hooks/useUnsaved";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { AlertTriangle } from "lucide-react";
import type {
  OnlineLibrary,
  Settings,
  Source,
} from "../../hooks/useOnlinePrompts";
import { onlineError } from "../../lib/online/errors";
import {
  authOptions,
  describeConnection,
  readSourceAddress,
  sourceGitHint,
  sourceGuidance,
  sourceNameSuggestion,
  sourceUrlKey,
} from "../../lib/online/source";
import { FieldLabel, Modal } from "../ui";
import { HelpTip } from "../ui/HelpTip";
import { HoverTip } from "../ui/HoverTip";
import { Select } from "../ui/select";
import { HelpLink } from "./HelpLink";

/** 外部只可请求离开；是否允许关闭由当前编辑会话统一判断。 */
export interface SourceEditorHandle {
  leave: (to: "back" | "close") => void;
}

interface Props {
  original: Source;
  online: OnlineLibrary;
  editor: Ref<SourceEditorHandle>;
  /** 取消或放弃后回来源列表。提供 ID 时只定位到已存在行，不会切换来源。 */
  back: (locate?: string) => void;
  close: () => void;
  /** 正式写入时禁用抽屉头部关闭及返回；测试允许随时放弃。 */
  setSaving: (value: boolean) => void;
  saved: (settings: Settings) => void;
  onCheckUpdate?: () => void;
}

type Field = "name" | "url" | "auth" | "token" | "home" | "feedback";
type Errors = Partial<Record<Field, string>>;
type Operation = "save" | "test";
type Gate =
  | {
      kind: "http" | "offline";
      operation: Operation;
      /** 仅锁定本次确认的非敏感请求参数。密码框在执行时读取，确认状态不保存令牌。 */
      source: Source;
    }
  | { kind: "discard"; to: "close" | "back"; locate?: string };
type Summary = Awaited<ReturnType<OnlineLibrary["testSource"]>>;
const fieldForError: Record<string, Field> = {
  NAME: "name",
  URL: "url",
  AUTH_MODE: "auth",
  TOKEN: "token",
  HOME: "home",
  FEEDBACK: "feedback",
};
const temporary = new Set(["NETWORK", "DNS", "RATE"]);
const optional = [
  ["home", "仓库主页", "可选，用于查看来源"],
  ["feedback", "问题反馈地址", "可选，用于打开反馈页面"],
] as const;

/**
 * @param props 本次编辑的已保存来源（新建时为空）、受限的来源操作及导航回调。
 * @returns 滚动表单和固定操作区。所有测试及保存错误都留在当前会话内，不回显服务端原文。
 */
export function SourceEditor({
  original,
  online,
  editor,
  back,
  close,
  setSaving,
  saved,
  onCheckUpdate,
}: Props) {
  const { settings } = online;
  const [draft, setDraft] = useState(original);
  const [errors, setErrors] = useState<Errors>({});
  const [summary, setSummary] = useState<Summary>();
  const [failure, setFailure] = useState<
    ReturnType<typeof onlineError> & { operation: Operation }
  >();
  const [gate, setGate] = useState<Gate>();
  const [pending, setPending] = useState<Operation>();
  const [hasInput, setHasInput] = useState(false);
  const [clearedToken, setClearedToken] = useState(false);
  // 等价的百分号转义不会更换连接身份。保留首次实际提交的拼写，以匹配试连票据与 HTTP 确认。
  const submittedUrl = useRef<string>();
  const [composing, setComposing] = useState(false);
  const nameTouched = useRef(false);
  const testEpoch = useRef(0);
  const hasRequest = useRef(false);
  const active = useRef<Operation>();
  const form = useRef<HTMLFormElement>(null);
  const token = useRef<HTMLInputElement>(null);
  const initialSettings = useRef(settings);
  const cancel = useRef(online.cancelTest);
  cancel.current = online.cancelTest;
  const fieldToFocus = useRef<Field>();
  const resumeAction = useRef<Operation>();
  const address = readSourceAddress(draft.url);
  const { url } = address;
  const hint = url && !composing ? sourceGitHint(url) : undefined;
  const isHttp = /^http:\/\//i.test(draft.url.trim());
  const identityChanged =
    !!original.id &&
    (!url ||
      sourceUrlKey(url.href) !== sourceUrlKey(original.url) ||
      draft.auth !== original.auth);
  const keepCredential = original.hasToken && !identityChanged;
  const missingConfirmation =
    !!original.id &&
    original.url.startsWith("http:") &&
    original.httpConfirmedUrl !== original.url;
  const dirty =
    hasInput ||
    (["name", "url", "home", "feedback", "auth"] as const).some(
      (key) => (draft[key] ?? "") !== (original[key] ?? ""),
    );
  const duplicate =
    url &&
    (!original.id || identityChanged) &&
    settings?.sources.find(
      (s) =>
        s.id !== original.id && sourceUrlKey(s.url) === sourceUrlKey(url.href),
    );
  const saving = pending === "save";
  const busy = !!pending || online.busy;
  useUnsaved(dirty, "来源设置");
  const unchanged = !!draft.id && !dirty && !missingConfirmation;
  const problem =
    failure &&
    !temporary.has(failure.kind) &&
    !(failure.operation === "save" && failure.kind === "LOCAL");
  const authHelp = draft.auth === "none" ? "address" : draft.auth;
  const replacesCache = identityChanged || (!!original.id && hasInput);

  // 显式提交错误后定位一次。先让 Radix 关闭上层确认，再恢复到实际可编辑的控件。
  useLayoutEffect(() => {
    const key = fieldToFocus.current;
    if (busy || gate) return;
    // 确认后请求仍在进行时，原按钮暂不可聚焦。异步结束后再补回焦点，不打断用户后续编辑。
    const action = resumeAction.current;
    resumeAction.current = undefined;
    if (!key) {
      if (
        action &&
        (document.activeElement === document.body ||
          document.activeElement?.classList.contains("source-panel"))
      )
        document
          .getElementById("source-" + action)
          ?.focus({ preventScroll: true });
      return;
    }
    fieldToFocus.current = undefined;
    const field = form.current?.querySelector<HTMLElement>("#source-" + key);
    field?.focus({ preventScroll: true });
    field?.closest(".source-field")?.scrollIntoView?.({ block: "nearest" });
  }, [errors, busy, gate]);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>("#source-url")?.focus();
    return () => {
      testEpoch.current++;
      if (hasRequest.current) cancel.current();
    };
  }, []);
  // 原生保存回执与查询订阅可能分两次提交。按本次渲染的状态判断，避免稍后执行的
  // effect 看到已解锁的操作又调用普通返回，覆盖 saved 指定的来源行。外部替换仍立即清除临时令牌。
  useLayoutEffect(() => {
    if (settings !== initialSettings.current && pending !== "save") back();
  }, [settings, pending, back]);

  /** 仅撤销这个表单的临时下载；原来源缓存和凭据由原生端按实际认证结果处理。 */
  const invalidate = (stopping = false) => {
    testEpoch.current++;
    if (hasRequest.current) cancel.current();
    hasRequest.current = false;
    if (active.current === "test") {
      active.current = undefined;
      resumeAction.current = undefined;
      setPending(undefined);
    }
    // 停止重试不代表已修复上一次确定的配置错误。
    if (!stopping) setFailure(undefined);
    setSummary(undefined);
  };

  const leave = (to: "close" | "back", locate?: string) => {
    if (active.current === "save" || gate || composing) return;
    if (dirty) setGate({ kind: "discard", to, locate });
    else if (to === "close") close();
    else back(locate);
  };
  useImperativeHandle(editor, () => ({ leave }));

  // URL 和认证类型共用相同的身份边界，清空临时输入后即使切回 HTTPS 也不能恢复明文。
  const patch = (key: Field, value: string, finishedComposition = false) => {
    if (active.current === "save" || gate) return;
    const next = { ...draft };
    const clear: Field[] = [key];
    if (key === "name") nameTouched.current = true;
    if (key === "token") {
      setClearedToken(false);
      setHasInput(!!value);
      invalidate();
    } else if (key === "auth") {
      if (isHttp) return;
      next.auth = value as Source["auth"];
      invalidate();
      setHasInput(false);
      clear.push("token");
    } else {
      next[key] = value;
      if (key === "url") {
        const parsed = readSourceAddress(value).url;
        if (
          !parsed ||
          !url ||
          sourceUrlKey(parsed.href) !== sourceUrlKey(url.href)
        ) {
          invalidate();
          submittedUrl.current = undefined;
          if (hasInput) setClearedToken(true);
          setHasInput(false);
          if (token.current) token.current.value = "";
          clear.push("auth", "token");
        }
        if (/^http:\/\//i.test(value.trim())) next.auth = "none";
        if (
          !original.id &&
          !nameTouched.current &&
          (!composing || finishedComposition)
        ) {
          next.name = parsed
            ? sourceNameSuggestion(parsed, settings?.sources ?? [])
            : "";
          if (next.name) clear.push("name");
        }
      }
    }
    setDraft(next);
    setErrors((current) => {
      const rest = { ...current };
      for (const field of clear) delete rest[field];
      return rest;
    });
  };

  const showFields = (next: Errors) => {
    fieldToFocus.current = (Object.keys(next) as Field[])[0];
    setErrors(next);
  };

  // 异步回调须同时属于同一编辑会话和同一连接代次；成功测试不写入配置。
  // 保存从已校验的参数快照执行，系统凭据和目录缓存是否真正替换由后端事务决定。
  const execute = async (
    operation: Operation,
    source: Source,
    allowOffline = false,
  ) => {
    if (
      active.current ||
      online.busy ||
      !settings ||
      (operation === "test" && !settings.enabled)
    )
      return;
    active.current = operation;
    if (gate) resumeAction.current = operation;
    submittedUrl.current = source.url;
    if (operation === "save") setSaving(true);
    setPending(operation);
    setGate(undefined);
    const epoch = ++testEpoch.current;
    const secret =
      source.auth === "none"
        ? undefined
        : token.current?.value.trim() || undefined;
    try {
      if (operation === "test") {
        hasRequest.current = true;
        const result = await online.testSource(source, secret);
        if (epoch === testEpoch.current) {
          setFailure(undefined);
          setSummary(result);
        }
      } else {
        const result = await online.saveSource(source, secret, allowOffline);
        if (epoch !== testEpoch.current) return;
        hasRequest.current = false;
        saved(result);
      }
    } catch (error) {
      if (epoch !== testEpoch.current) return;
      const issue = onlineError(error);
      // 当前代次仍有效却收到过期票据时，不允许反复拿旧票据保存。主动取消的结果已在上方丢弃。
      if (issue.kind === "STALE") {
        if (hasRequest.current) cancel.current();
        hasRequest.current = false;
        setSummary(undefined);
        setFailure({
          kind: "STALE",
          message: "本次验证已过期，请重新测试连接。",
          operation,
        });
        return;
      }
      if (operation === "test") setSummary(undefined);
      const field = fieldForError[issue.kind];
      if (field) showFields({ [field]: issue.message });
      else {
        // 解析后才发现地址越界仍是目录字段的错误。与瞬时网络故障区分，禁止离线覆盖。
        if (issue.kind === "HTTP") fieldToFocus.current = "url";
        setFailure({ ...issue, operation });
        if (operation === "save" && !allowOffline && temporary.has(issue.kind))
          setGate({ kind: "offline", operation, source });
      }
    } finally {
      if (epoch === testEpoch.current) {
        active.current = undefined;
        setPending(undefined);
        if (operation === "save") setSaving(false);
      }
    }
  };

  /** 收集完整的本地错误，以字段顺序定位；HTTP 确认和临时离线保存均不得越过本地校验。 */
  const submit = (operation: Operation) => {
    if (
      busy ||
      active.current ||
      gate ||
      composing ||
      !settings ||
      (operation === "test" ? !settings.enabled : unchanged)
    )
      return;
    const source: Source = {
      ...draft,
      name: draft.name.trim(),
      url: url?.href ?? "",
      home: draft.home?.trim() || undefined,
      feedback: draft.feedback?.trim() || undefined,
      hasToken: draft.auth !== "none",
      httpConfirmedUrl: undefined,
    };
    if (url && sourceUrlKey(url.href) === sourceUrlKey(original.url))
      source.url = original.url;
    else if (
      url &&
      submittedUrl.current &&
      sourceUrlKey(submittedUrl.current) === sourceUrlKey(url.href)
    )
      source.url = submittedUrl.current;
    const next: Errors = {};
    if (!url) next.url = address.error;
    else if (duplicate) next.url = "该目录已添加为「" + duplicate.name + "」。";
    else if (hint?.browsing && hint.platform)
      next.url = "这是文件浏览页面，请使用可直接读取内容的地址。";
    if (!source.name) next.name = "请输入来源名称。";
    else if (
      source.name.length > 40 ||
      /[\u0000-\u001f\u007f-\u009f]/.test(draft.name)
    )
      next.name = "名称最多 40 个字符，不能包含控制字符。";
    else if (
      settings.sources.some(
        (s) =>
          s.id !== source.id &&
          s.name.toLowerCase() === source.name.toLowerCase(),
      )
    )
      next.name = "来源名称已存在，请更换名称。";
    if (isHttp && source.auth !== "none")
      next.auth = "HTTP 无法安全传输访问令牌，请使用 HTTPS 地址。";
    if (source.auth !== "none") {
      const value = token.current?.value ?? "";
      if (!value && !keepCredential)
        next.token = "请填写当前来源的只读访问令牌。";
      else if (value && !/^[!-~]{1,1024}$/.test(value))
        next.token = "令牌最长 1024 个字符，不能包含空格或非英文字符。";
    }
    for (const [key, label] of optional) {
      const raw = source[key];
      if (!raw) continue;
      const checked = readSourceAddress(raw);
      if (!checked.url)
        next[key] = checked.urgent
          ? checked.error
          : "请输入完整有效的" + label + "。";
      else if (
        checked.url.protocol === "http:" &&
        checked.url.origin !== url?.origin
      )
        next[key] = "HTTP 网页仅允许与 HTTP 目录使用相同主机及端口。";
      else source[key] = checked.url.href;
    }
    if (Object.keys(next).length) return showFields(next);
    setErrors({});
    if (operation === "save" && problem) return;
    if (isHttp) {
      source.httpConfirmedUrl = source.url;
      if (
        submittedUrl.current !== source.url &&
        !(
          original.httpConfirmedUrl === source.url &&
          original.url === source.url
        )
      ) {
        document.getElementById("source-" + operation)?.focus();
        setGate({ kind: "http", source, operation });
        return;
      }
    }
    if (operation === "save" && failure && temporary.has(failure.kind)) {
      document.getElementById("source-save")?.focus();
      setGate({ kind: "offline", source, operation });
      return;
    }
    void execute(operation, source);
  };

  const issues: Errors = { ...errors };
  // 普通目录已有示例占位和外链，仅在识别到 Git 平台、文件浏览页或明文风险时补充指引。
  const needsGuidance = (url && isHttp) || hint?.platform || hint?.browsing;
  if (failure?.kind === "HTTP") issues.url = failure.message;
  if (!composing && address.urgent) issues.url = address.error;
  if (!composing && duplicate)
    issues.url = "该目录已添加为「" + duplicate.name + "」。";
  const fieldProps = (key: Field) => ({
    id: "source-" + key,
    "aria-invalid": !!issues[key],
    "aria-describedby":
      issues[key] || (key === "url" && needsGuidance) || key === "token"
        ? "source-" + key + "-note"
        : undefined,
  });
  const fieldError = (key: Field) =>
    issues[key] && (
      <p
        id={"source-" + key + "-note"}
        role="alert"
        className="text-caption danger mt-1"
      >
        {issues[key]}
      </p>
    );
  return (
    <>
      <form
        className="scroll source-panel-body"
        id="source-form"
        noValidate
        autoComplete="off"
        ref={form}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={(e) => {
          setComposing(false);
          if (
            e.target instanceof HTMLInputElement &&
            e.target.id === "source-url"
          )
            patch("url", e.target.value, true);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          submit("save");
        }}
      >
        <fieldset disabled={saving} className="source-form-fields">
          <div className="source-field">
            <div className="source-label">
              <FieldLabel
                htmlFor="source-url"
                required
                className="field-label-block"
              >
                目录文件地址
              </FieldLabel>
              <HelpLink target="address">如何获取？</HelpLink>
            </div>
            <input
              {...fieldProps("url")}
              className="field"
              required
              type="url"
              spellCheck={false}
              placeholder="https://git.example.com/prompts/catalog.json"
              value={draft.url}
              onChange={(e) => patch("url", e.target.value)}
            />
            {fieldError("url")}
            {url && isHttp ? (
              <div
                className="text-caption mt-1"
                id={issues.url ? undefined : "source-url-note"}
              >
                <span className="source-risk">
                  <AlertTriangle aria-hidden />
                  HTTP 连接未加密，仅支持无需认证的内部目录。
                  {clearedToken && "已清除临时令牌。"}{" "}
                  <HelpLink target="http">
                    {issues.url ? "了解接入要求" : "了解风险"}
                  </HelpLink>
                </span>
              </div>
            ) : issues.url && isHttp ? (
              <HelpLink target="http">了解接入要求</HelpLink>
            ) : needsGuidance && !issues.url ? (
              <div className="text-caption muted mt-1" id="source-url-note">
                {sourceGuidance(hint, draft.auth)}
              </div>
            ) : null}
            {issues.url && duplicate ? (
              <button
                type="button"
                className="source-link"
                onClick={() => leave("back", duplicate.id)}
              >
                查看已有来源
              </button>
            ) : (
              hint?.suggestedUrl && (
                <button
                  type="button"
                  className="source-link"
                  onClick={() => patch("url", hint.suggestedUrl!)}
                >
                  使用推荐地址
                </button>
              )
            )}
          </div>
          <div className="source-field">
            <FieldLabel
              htmlFor="source-name"
              required
              className="field-label-block"
            >
              来源名称
            </FieldLabel>
            <input
              {...fieldProps("name")}
              className="field"
              required
              maxLength={40}
              value={draft.name}
              placeholder="例如 研发团队"
              onChange={(e) => patch("name", e.target.value)}
            />
            {fieldError("name")}
          </div>
          <div className="source-field">
            <div className="source-label">
              <FieldLabel htmlFor="source-auth" className="field-label-block">
                认证方式
              </FieldLabel>
              {!isHttp && (
                <HelpTip title="如何选择认证方式">
                  公开目录选「无需认证」。私有目录请按管理员的说明选择对应平台，使用你自己的只读访问令牌。
                </HelpTip>
              )}
            </div>
            <Select
              {...fieldProps("auth")}
              label="认证方式"
              options={isHttp ? authOptions.slice(0, 1) : authOptions}
              value={draft.auth}
              disabled={saving || isHttp}
              onChange={(value) => patch("auth", value)}
            />
            {fieldError("auth")}
          </div>
          {draft.auth !== "none" && (
            <div className="source-field">
              <div className="source-label">
                <FieldLabel
                  htmlFor="source-token"
                  required={!keepCredential}
                  className="field-label-block"
                >
                  只读访问令牌
                </FieldLabel>
                <HelpLink target={draft.auth}>如何申请？</HelpLink>
              </div>
              <input
                {...fieldProps("token")}
                className="field"
                type="password"
                ref={token}
                key={draft.auth}
                readOnly={!!gate}
                spellCheck={false}
                autoComplete="new-password"
                aria-required={!keepCredential}
                placeholder={
                  keepCredential ? "留空沿用已保存的令牌" : "请输入只读令牌"
                }
                onChange={(e) => patch("token", e.target.value)}
              />
              {issues.token ? (
                fieldError("token")
              ) : (
                <p className="text-caption muted mt-1" id="source-token-note">
                  仅向可信来源提供最小权限的只读令牌。保存后由系统凭据管理器保管。
                </p>
              )}
            </div>
          )}
          {replacesCache && (
            <div className="online-note text-caption">
              {identityChanged
                ? "更改地址或认证方式会重建来源，原有关联、缓存和凭据将不再使用。本地副本保留。"
                : "保存后将替换旧凭据并清理原账号的缓存。本地副本保留。"}
            </div>
          )}
          {optional.map(([key, label, placeholder]) => (
            <div key={key} className="source-field">
              <FieldLabel
                htmlFor={"source-" + key}
                className="field-label-block"
              >
                {label}
              </FieldLabel>
              <input
                {...fieldProps(key)}
                className="field"
                type="url"
                spellCheck={false}
                value={draft[key] ?? ""}
                placeholder={placeholder}
                onChange={(e) => patch(key, e.target.value)}
              />
              {fieldError(key)}
            </div>
          ))}
        </fieldset>
      </form>
      {failure && failure.kind !== "HTTP" && !gate && (
        <div className="source-feedback text-caption" role="alert">
          <span className="danger">{failure.message}</span>{" "}
          {isHttp && failure.kind === "DENIED" ? (
            <HelpLink target="http">了解接入要求</HelpLink>
          ) : failure.kind === "AUTH" || failure.kind === "DENIED" ? (
            <HelpLink target={authHelp}>
              {draft.auth === "none" ? "查看接入方式" : "如何申请令牌"}
            </HelpLink>
          ) : failure.kind === "FORMAT" || failure.kind === "SIZE" ? (
            <HelpLink target="format">格式说明</HelpLink>
          ) : failure.kind === "VERSION" && onCheckUpdate ? (
            <button
              type="button"
              className="source-link"
              onClick={onCheckUpdate}
            >
              检查更新
            </button>
          ) : null}
          {problem && (
            <p className="muted">
              {failure.kind === "AUTH" &&
                original.hasToken &&
                (hasInput
                  ? "新令牌未替换原凭据。"
                  : "本次沿用了已保存的凭据。")}
              请修正配置或重新测试成功后再保存。
            </p>
          )}
        </div>
      )}
      {!failure && summary && !pending && (
        <div className="source-feedback text-caption" role="status">
          <p>{describeConnection(summary)}</p>
          <p className="muted">目录更新于 {summary.updatedAt.slice(0, 10)}</p>
        </div>
      )}
      {!settings?.enabled && (
        <p className="source-feedback text-caption muted">
          在线功能已关闭。仍可保存来源，启用后可测试连接。
        </p>
      )}
      <div className="buttons source-panel-footer">
        <HoverTip
          content={
            !settings?.enabled
              ? "请先启用在线提示词库"
              : pending === "test"
                ? "停止本次测试并保留输入"
                : saving
                  ? "正在保存，请稍候"
                  : "读取并检查目录，不保存配置"
          }
        >
          <button
            type="button"
            className="btn mr-auto"
            disabled={(pending !== "test" && busy) || !settings?.enabled}
            id="source-test"
            onClick={() =>
              pending === "test" ? invalidate(true) : submit("test")
            }
          >
            {pending === "test" ? "停止测试" : "测试连接"}
          </button>
        </HoverTip>
        <button
          type="button"
          className="btn"
          disabled={saving}
          onClick={() => leave("back")}
        >
          取消
        </button>
        <HoverTip
          content={
            unchanged
              ? "请先修改来源设置"
              : problem
                ? "请修正配置或重新测试连接"
                : saving
                  ? "正在保存，请稍候"
                  : pending === "test"
                    ? "正在测试连接，请稍候"
                    : "保存配置并切换到该来源"
          }
        >
          <button
            type="submit"
            form="source-form"
            className="btn primary"
            id="source-save"
            disabled={busy || unchanged || problem}
          >
            {saving ? "保存中…" : "保存并选择"}
          </button>
        </HoverTip>
      </div>
      {gate && (
        <Modal
          confirmation={gate.kind === "discard" ? "danger" : "info"}
          title={
            gate.kind === "http"
              ? "使用 HTTP 连接？"
              : gate.kind === "offline"
                ? "当前无法验证新来源"
                : "放弃未保存的来源设置？"
          }
          close={() => setGate(undefined)}
        >
          {gate.kind === "http" && (
            <>
              <p>
                当前来源使用未加密的 HTTP
                连接，提示词内容可能被第三方查看或篡改。请确认该地址属于受信任的内部网络。
              </p>
              <p className="mt-2 source-risk">
                {url?.hostname}:{url?.port || "80"}
              </p>
            </>
          )}
          {gate.kind === "offline" && (
            <>
              <p>
                暂时无法连接该目录。保存后将使用新的来源配置，本地提示词不会受到影响。
              </p>
              {replacesCache && (
                <p className="mt-2 source-risk">
                  {identityChanged
                    ? "将重建来源并移除旧缓存和旧凭据。"
                    : "将替换旧凭据并清理原账号的缓存。"}
                </p>
              )}
            </>
          )}
          <div className={"buttons" + (gate.kind !== "discard" ? " mt-4" : "")}>
            <button
              type="button"
              className="btn"
              data-initial-focus
              onClick={() => setGate(undefined)}
            >
              {gate.kind === "http" ? "取消" : "继续编辑"}
            </button>
            <button
              type="button"
              className={gate.kind === "discard" ? "btn danger" : "btn primary"}
              onClick={() => {
                if (gate.kind === "discard") {
                  if (gate.to === "close") close();
                  else back(gate.locate);
                } else {
                  void execute(
                    gate.operation,
                    gate.source,
                    gate.kind === "offline",
                  );
                }
              }}
            >
              {gate.kind === "discard"
                ? "放弃修改"
                : gate.kind === "offline"
                  ? "仍然保存"
                  : gate.operation === "save"
                    ? "继续保存"
                    : "继续连接"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
