/**
 * 独立设置页与主窗口共享标题栏、主题与快照写入入口。连接表单的口令仅在本页内存中存在。
 * @author ahui
 */
import { flushSync } from "react-dom";
import { focusFieldError } from "../ui/scroll";
import { useListFocus } from "../../hooks/useRowAnchor";
import { useUnsaved } from "../../hooks/useUnsaved";
import { Checkbox } from "../ui/checkbox";
import { Sidebar } from "../shell/Sidebar";
import { HelpTip } from "../ui/HelpTip";
import { SegmentedControl } from "../ui/segmented-control";
import { HoverTip, IconButton } from "../ui/HoverTip";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type Ref,
} from "react";
import {
  ArrowLeft,
  SlidersHorizontal,
  Network,
  Workflow,
  Database,
  Info,
  Monitor,
  Moon,
  Sun,
  Trash2,
  Plus,
} from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { version } from "../../../package.json";
import { FieldLabel, Modal } from "../ui";
import { Select } from "../ui/select";
import { Switch } from "../ui/switch";
import { WindowBar } from "../WindowBar";
import { About } from "./About";
import { InterfaceRows } from "./InterfaceRows";
import {
  BackupStorageSection,
  BackupListSection,
  useBackupListState,
} from "./BackupSections";
import type { BackupManager } from "../../hooks/useBackupManager";
import { useDesktopKeys } from "../../hooks/useDesktopKeys";
import { ResetSection } from "./ResetSection";
import type { ResetKind, BuiltinsPlan } from "../../lib/reset";
import type { useUpdates } from "../../hooks/useUpdates";
import { indexMaterials } from "../../lib/zentao";
import { issueKind, snapshotSchema } from "../../lib/prompts";
import { desktop, type Zen } from "../../hooks/useZentao";
import { historyLimit, validUrl, type Library } from "../../lib/prompts";
import type { WorkspaceDraft } from "../../lib/prompts";
import { MaterialButton } from "../References";
import type { TransferMode } from "../../lib/packages";
const tabs = {
  通用: SlidersHorizontal,
  任务来源: Network,
  项目规则: Workflow,
  数据: Database,
  关于: Info,
};
export type Tab = keyof typeof tabs;
/** 外部弹窗只能请求离开，未保存的地址和规则始终由当前设置页判断。 */
export type LeaveSettings = (target: {
  label: string;
  run: () => void;
}) => void;
interface Base {
  data: Library;
  /** 需要合并反馈时在原控件显示失败原因；其他保存仍按工作台的统一提示处理。 */
  save: (
    next: Library,
    done?: () => void,
    feedback?: { onFailure: (message: string) => void },
  ) => Promise<boolean> | boolean | void;
  zen: Zen;
  /** 只在操作确实要结束当前会话且会丢失内容时，交由工作台合并既有保护。 */
  guardSession?: (run: () => void, formRisk?: string) => void;
  busy: boolean;
}
interface Props extends Base {
  /** 统一搜索独立复制后仅历史写入失败，返回设置页时仍可补记。 */
  copyFeedback?: React.ReactNode;
  backups?: BackupManager;
  /** 只接收受影响的填写类型，不传递工单正文或备注内容。 */
  panelNotes?: string;
  /** 补齐只对正式保存顺序计算，不能使用设置下拉框的收藏置顶顺序。 */
  resetSource?: Library;
  tab: Tab;
  change: (t: Tab) => void;
  back: () => void;
  clear: () => void;
  updates: ReturnType<typeof useUpdates>;
  open: () => void;
  openTransfer: (mode: TransferMode) => void;
  requestLeave?: Ref<LeaveSettings>;
  shortcutStatus: "off" | "registering" | "active" | "failed" | "unavailable";
  drafts: WorkspaceDraft[];
  /** 独立的工作台保存点不占暂存位，关闭持久化时也可能仍在本次会话。 */
  hasCheckpoint?: boolean;
  saveDrafts: (enabled: boolean, drafts: WorkspaceDraft[]) => void;
  /** 由工作台先完成自动备份并执行恢复。成功返回备份位置，拒绝时保留确认窗口和错误。 */
  reset?: (kind: ResetKind, preview?: BuiltinsPlan) => Promise<string>;
}

/** 连接测试不发送账号。登录始终使用当前输入的服务器地址。 */
function Connection({
  data,
  save,
  zen,
  guardSession = (run) => run(),
  busy,
  open,
  server,
  setServer,
  pending,
  setPending,
  markSecret,
}: Base &
  Pick<Props, "open"> & {
    server: string;
    setServer: (v: string) => void;
    pending: boolean;
    setPending: (b: boolean) => void;
    markSecret: (present: boolean) => void;
  }) {
  const config = data.integration;
  const [account, setAccount] = useState(zen.session?.account ?? "");
  // 已记住的口令只在原站点和原账号下使用。编辑目标后暂不展示，改回时仍可使用。
  // 用户主动清空用空字符串表示，不能在清空后又自动填入已保存的值。
  const [savedLogin, setSavedLogin] = useState<{
    server: string;
    account: string;
    password: string;
  }>();
  const [passwordDraft, setPasswordDraft] = useState<string>();
  const savedPassword =
    savedLogin?.server === server.trim() &&
    savedLogin.account === account.trim()
      ? savedLogin.password
      : "";
  const password = passwordDraft ?? savedPassword;
  useEffect(() => {
    // 未提交保护只针对新输入。自动回填、成功认证及改回原口令都可直接离开。
    markSecret(!!passwordDraft && passwordDraft !== savedPassword);
    return () => markSecret(false);
  }, [passwordDraft, savedPassword, markSecret]);
  // 开启只修改本次表单意图，直到用户认证成功才落库，避免误恢复上一个账号的凭据。
  const [rememberOverride, setRememberOverride] = useState<boolean>();
  const { connectionIssue, setConnectionIssue } = zen;
  const connectionRetry =
    connectionIssue?.kind === "save" ? connectionIssue.patch : undefined;
  const forgetRetry =
    connectionIssue?.kind === "forget" ? connectionIssue : undefined;
  // 保留本窗口尚未完成的选择。尝试关闭后再次进入时，不能因原偏好写入失败而重新回填。
  const remember =
    rememberOverride ??
    (forgetRetry ? false : (connectionRetry?.remember ?? config.remember));
  const credentialEdited = useRef(false);
  useEffect(() => {
    if (
      !config.enabled ||
      !config.remember ||
      !remember ||
      // 旧偏好还没有绑定刚认证的新身份，不能用它把当前会话账号改回去。
      connectionRetry ||
      !isTauri() ||
      server.trim() !== config.server
    )
      return;
    let current = true;
    void desktop<{ account: string; password: string } | null>(
      "zen_remembered_credentials",
      { server: config.server, binding: config.binding },
    )
      .then((saved) => {
        if (!current || !saved || credentialEdited.current) return;
        setAccount(saved.account);
        setSavedLogin({ ...saved, server: config.server });
      })
      .catch(() => {
        // 凭据不可用时保留表单原状，登录服务会返回可读的恢复结果。
      });
    return () => {
      current = false;
    };
  }, [
    config.enabled,
    config.remember,
    remember,
    connectionRetry,
    config.server,
    config.binding,
    server,
  ]);
  const [allow, setAllow] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // 一个操作只在对应区域展示错误。不要靠匹配成功文案中的关键词推断认证或保存结果。
  type FailureArea = "integration" | "server" | "session" | "login";
  const [failure, setFailure] = useState<{
    area: FailureArea;
    reason: string;
  }>();
  const [writeFailure, setWriteFailure] = useState("");
  const signedOut = useRef(false);
  const lock = useRef(false);
  const changed = server.trim() !== config.server;
  const insecure = /^http:/i.test(server.trim());
  // 输入时不打断用户。站点失焦后把校验原因关联到输入框，即使登录按钮还不可用。
  const validServer = validUrl(server.trim()) && !/[?#]/.test(server);
  const invalidServer = submitted && changed && !validServer;
  const run = async (
    action: () => Promise<string | void | { reason: string }>,
    success = "",
    area: FailureArea = "login",
  ) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const result = (await action()) || success;
      if (typeof result === "object")
        setFailure({ area, reason: result.reason });
      else if (result) toast.success(result);
    } catch (e) {
      setFailure({
        area,
        reason: typeof e === "string" ? e : "连接失败，请重试",
      });
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  // 只有工作台库写入失败才补充存储原因。原生登录、清理失败不能把凭据或原生异常详情拼进来。
  const persistConnection = async (patch: Partial<typeof config>) => {
    setWriteFailure("");
    try {
      return (
        (await save(
          { ...data, integration: { ...config, ...patch } },
          undefined,
          { onFailure: setWriteFailure },
        )) !== false
      );
    } catch {
      return false;
    }
  };
  // 偏好和系统清理各只执行尚未成功的一步。再次进入的表单也保留关闭意图，
  // 即使外层库快照要到下一次渲染才更新，也不能在结束重试时重新读取凭据。
  const forget = async (steps = { preference: true, credentials: true }) => {
    credentialEdited.current = true;
    setRememberOverride(false);
    const preference =
      steps.preference &&
      !(await persistConnection({ remember: false, binding: undefined }));
    let credentials = steps.credentials;
    if (credentials && isTauri()) {
      try {
        await desktop("zen_forget_credentials");
        credentials = false;
      } catch {
        // 保持待重试状态，界面不回显系统凭据或原生异常的原文。
      }
    }
    setConnectionIssue(
      preference || credentials
        ? { kind: "forget", preference, credentials }
        : undefined,
    );
    return preference || credentials ? "" : "已关闭账号和密码记忆";
  };
  const update = (patch: Partial<Library["integration"]>, reset = false) => {
    const persist = () =>
      save(
        {
          ...data,
          integration: {
            ...config,
            ...patch,
          },
        },
        () => {
          if (patch.enabled === false) setServer(config.server);
          toast.success("设置已保存");
        },
      );
    if (reset) {
      // 停用先结束会话，再尝试落库。保存失败时保留输入，重试不重复执行已成功的注销。
      void run(
        async () => {
          if (!signedOut.current) {
            try {
              await zen.logout(config.remember);
              signedOut.current = true;
            } catch {
              return {
                reason: "已结束窗口会话，但系统注销失败。请重试停用集成。",
              };
            }
          }
          if (!(await persistConnection(patch)))
            return {
              reason: "当前会话已结束，停用设置未保存。请重试关闭集成。",
            };
          setPasswordDraft(undefined);
          credentialEdited.current = false;
          setAllow(false);
          setSavedLogin(undefined);
          setAccount("");
          setRememberOverride(undefined);
          setServer(config.server);
          return "已停用禅道集成";
        },
        "",
        "integration",
      );
    } else persist();
  };
  const login = () => {
    setSubmitted(true);
    if (
      !isTauri() ||
      lock.current ||
      busy ||
      pending ||
      !validServer ||
      (insecure && !allow) ||
      !account.trim() ||
      !password
    )
      return;
    const input = {
      account: account.trim(),
      password,
      restore: false,
      allow_http: insecure && allow,
      remember,
      allow_http_restore: insecure && allow && remember,
      binding: remember ? crypto.randomUUID() : undefined,
      server: server.trim(),
    };
    void run(async () => {
      const session = await zen.login(input);
      signedOut.current = false;
      // 认证通过后即结束编辑。即使绑定未变化、系统没有再次回填，也保留同一目标的掩码。
      setSavedLogin(
        remember
          ? { server: input.server, account: input.account, password }
          : undefined,
      );
      setPasswordDraft(undefined);
      // 本次认证已确定账号与口令，迟到的旧凭据读取结果不能覆盖当前表单。
      credentialEdited.current = true;
      setAllow(false);
      if (
        server.trim() !== config.server ||
        config.remember !== remember ||
        config.binding !== session.binding
      ) {
        const patch = {
          server: input.server,
          remember,
          binding: session.binding,
        };
        const stored = await persistConnection(patch);
        setConnectionIssue(stored ? undefined : { kind: "save", patch });
        setRememberOverride(remember);
        if (session.warning)
          return {
            reason: stored
              ? session.warning
              : "已登录，但系统凭据更新失败，旧凭据可能仍在。可单独重试保存本机连接设置。",
          };
        return stored
          ? "登录成功，连接设置已保存"
          : { reason: "已登录，但本机地址或记忆偏好未保存，请重试保存设置。" };
      }
      return session.warning
        ? { reason: session.warning }
        : "登录成功，可以打开我的禅道";
    });
  };
  const disabled = pending || busy || zen.connecting;
  const showFailure = (area: FailureArea) =>
    failure?.area === area && (
      <p role="alert" className="danger text-caption w-full">
        {failure.reason}
        {area === "integration" && writeFailure}
      </p>
    );
  return (
    <section className="settings-card" aria-busy={pending || zen.connecting}>
      <div className="setting-row">
        <div className="grow">
          <label htmlFor="pref-integration">
            <strong>启用禅道集成</strong>
          </label>
          <p className="muted">
            {config.enabled && (zen.session || config.remember)
              ? "关闭集成或退出登录会结束当前会话。关闭账号和密码记忆会删除已保存的凭据。"
              : "连接后可在工作台选择指派给你的任务和 Bug。"}
          </p>
        </div>
        <Switch
          id="pref-integration"
          label="启用禅道集成"
          checked={config.enabled}
          disabled={disabled}
          onChange={(enabled) =>
            enabled
              ? update({ enabled })
              : guardSession(
                  () => update({ enabled }, true),
                  passwordDraft && passwordDraft !== savedPassword
                    ? "停用成功后会清除尚未提交的口令输入。"
                    : "",
                )
          }
        />
      </div>
      {showFailure("integration")}
      {config.enabled && (
        <>
          <fieldset disabled={disabled} className="setting-row flex-wrap">
            <div className="server-field">
              <FieldLabel htmlFor="zen-server" required>
                服务器地址
              </FieldLabel>
              <input
                id="zen-server"
                placeholder="http://127.0.0.1:83"
                aria-required="true"
                aria-invalid={invalidServer}
                aria-describedby={
                  invalidServer ? "zen-server-error" : undefined
                }
                type="url"
                autoComplete="off"
                className="field mt-2"
                value={server}
                onBlur={() => setSubmitted(true)}
                onChange={(e) => {
                  setServer(e.target.value);
                  setFailure(undefined);
                  setSubmitted(false);
                  setAllow(false);
                }}
              />
            </div>
            <HoverTip
              content={
                !isTauri()
                  ? "请在桌面端测试连接"
                  : validServer
                    ? "测试服务器连接，不发送账号和密码"
                    : "请填写不含账号、查询参数和片段的完整站点地址"
              }
            >
              <button
                className="btn self-end"
                disabled={!isTauri() || !validServer}
                onClick={() =>
                  run(
                    () => desktop<void>("zen_test", { server: server.trim() }),
                    "服务器可访问，尚未验证账号权限",
                    "server",
                  )
                }
              >
                测试连接
              </button>
            </HoverTip>
            {showFailure("server")}
            {invalidServer && (
              <p
                id="zen-server-error"
                role="alert"
                className="danger text-caption w-full"
              >
                请输入完整的 HTTP 或 HTTPS
                站点地址，不含账号、密码、查询参数或片段。
              </p>
            )}
            {changed && (
              <p className="muted w-full">
                {zen.session && zen.session.server !== server.trim()
                  ? "待办仍来自原会话，登录成功后才切换站点。"
                  : "登录成功后会自动保存当前服务器地址。"}
              </p>
            )}
          </fieldset>
          {/* 会话和地址按设置行的标签、说明分组。查看和退出共同换行，长地址不挤散按钮。 */}
          <div className="setting-row">
            <div className="grow">
              <strong role="status">
                {zen.session
                  ? "已登录 · " +
                    zen.session.name +
                    "（" +
                    zen.session.account +
                    "）"
                  : zen.connecting
                    ? "正在认证，请稍候…"
                    : "未连接 · 账号密码认证"}
              </strong>
              {zen.session && (
                <p className="muted">
                  当前会话 · {zen.session.server} · {zen.session.account}
                  {zen.restored && " · 已用保存的登录信息恢复"}
                </p>
              )}
            </div>
            {zen.session && (
              <div className="buttons shrink-0">
                <button disabled={disabled} className="btn" onClick={open}>
                  我的禅道
                </button>
                <button
                  disabled={disabled}
                  className="btn"
                  onClick={() =>
                    guardSession(
                      () =>
                        run(
                          async () => {
                            let removal = "";
                            try {
                              await zen.logout(config.remember);
                            } catch (e) {
                              removal =
                                typeof e === "string" ? e : "凭据删除失败";
                            }
                            // 已关闭记忆时没有待清除的偏好，不额外写入主库，避免退出
                            // 账号时产生无意义的 IPC 请求。仍清除残留绑定标识，兼容旧库。
                            const stored =
                              !config.remember && config.binding
                                ? await save({
                                    ...data,
                                    integration: {
                                      ...config,
                                      remember: false,
                                      binding: undefined,
                                    },
                                  })
                                : true;
                            setAllow(false);
                            if (!config.remember) {
                              setPasswordDraft(undefined);
                              setSavedLogin(undefined);
                              setAccount("");
                              setRememberOverride(false);
                            }
                            if (removal)
                              return { reason: "已退出，但" + removal };
                            if (stored === false)
                              return {
                                reason:
                                  "已退出，连接设置保存失败。请保持记忆开关关闭并重新保存",
                              };
                            if (config.remember && forgetRetry)
                              return {
                                reason:
                                  "已退出登录，但记忆偏好未保存，请重试关闭记忆",
                              };
                            return config.remember
                              ? "已退出登录，账号和密码仍保存在 Windows 凭据管理器"
                              : "已退出并关闭账号和密码记忆";
                          },
                          "",
                          "session",
                        ),
                      !config.remember &&
                        passwordDraft &&
                        passwordDraft !== savedPassword
                        ? "退出后会清除尚未提交的口令输入。"
                        : "",
                    )
                  }
                >
                  退出登录
                </button>
              </div>
            )}
          </div>
          {showFailure("session")}
          <fieldset disabled={disabled} className="setting-stack">
            {!isTauri() && (
              <p className="muted">
                浏览器预览不发送认证信息，请在桌面端测试连接或登录。
              </p>
            )}
            <div className="flex gap-3">
              <div className="flex-1 min-w-0">
                <FieldLabel
                  htmlFor="login-account"
                  className="field-name field-label-block"
                  required
                >
                  登录账号
                </FieldLabel>
                <input
                  id="login-account"
                  aria-required="true"
                  className="field"
                  placeholder="登录账号"
                  aria-label="登录账号"
                  autoComplete="off"
                  disabled={!isTauri()}
                  value={account}
                  onChange={(e) => {
                    setAccount(e.target.value);
                    credentialEdited.current = true;
                  }}
                />
              </div>
              <div className="flex-1 min-w-0">
                <FieldLabel
                  htmlFor="login-password"
                  className="field-name field-label-block"
                  required
                >
                  登录密码
                </FieldLabel>
                <input
                  id="login-password"
                  aria-required="true"
                  className="field"
                  placeholder="登录密码"
                  aria-label="登录密码"
                  autoComplete="off"
                  disabled={!isTauri()}
                  type="password"
                  value={password}
                  onChange={(e) => {
                    setPasswordDraft(e.target.value);
                    credentialEdited.current = true;
                  }}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="pref-remember">
                <strong>记住账号和密码</strong>
              </label>
              <HelpTip title="登录信息保存在哪里">
                启用后账号和密码保存在 Windows
                凭据管理器。启动时先验证登录状态。禅道确认登录失效后，应用会用已保存的密码自动登录一次。使用
                HTTP 时，还需在登录时确认当前站点和账号的风险并开启记忆。
              </HelpTip>
              <div className="grow" />
              <Switch
                id="pref-remember"
                label="记住账号和密码"
                checked={remember}
                disabled={disabled}
                onChange={(next) => {
                  setRememberOverride(next);
                  setConnectionIssue(undefined);
                  if (!next) {
                    // 关闭持久记忆只删除系统凭据，保留当前表单内容，避免用户重新输入。
                    // 回填保留在本次原站点和账号对应的掩码中，切换目标不可复用。
                    // 不转入手工草稿，避免单纯关闭记忆也触发离开保护。
                    credentialEdited.current = true;
                  }
                  if (next && zen.session) {
                    toast.info("请填写密码并重新认证一次，成功后将自动记住");
                    document.getElementById("login-password")?.focus();
                  }
                  // 新认证可能已保存系统凭据，但本机偏好仍为关闭。显式取消时也要清理本次授权，
                  // 不重复写入本就关闭且没有旧绑定的偏好。
                  if (!next && (config.remember || connectionRetry?.remember))
                    void run(
                      () =>
                        forget({
                          preference: config.remember || !!config.binding,
                          credentials: true,
                        }),
                      "",
                    );
                }}
              />
            </div>
            {forgetRetry && (
              <div className="flex gap-2 items-center">
                <span className="text-caption danger" role="alert">
                  {forgetRetry.preference
                    ? "关闭意图尚未生效，偏好未保存。"
                    : "已关闭本机记忆偏好。"}
                  {forgetRetry.credentials
                    ? "系统凭据未删除。"
                    : "系统凭据已删除。"}
                  {forgetRetry.preference && writeFailure}
                </span>
                <button
                  className="btn"
                  onClick={() => run(() => forget(forgetRetry), "")}
                >
                  重试关闭记忆
                </button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <label htmlFor="pref-cache">
                <strong>复用待办列表</strong>
              </label>
              <HelpTip title="何时更新列表">
                两分钟内复用当前账号的待办。使用中到期自动更新，离开窗口后在返回时核实。
              </HelpTip>
              <div className="grow" />
              <Switch
                id="pref-cache"
                label="复用待办列表"
                checked={config.cache}
                disabled={disabled}
                onChange={(cache) => update({ cache })}
              />
            </div>
            {insecure && (
              <label className="notice">
                <Checkbox
                  checked={allow}
                  aria-required="true"
                  onChange={(e) => setAllow(e.target.checked)}
                />{" "}
                <span>
                  我了解 HTTP
                  会明文传输账号、密码和令牌。确认后允许本次登录；若同时启用账号和密码记忆，令牌明确失效时可向该站点和账号自动发送一次已保存密码。授权仅绑定当前站点和账号。建议使用
                  HTTPS。
                </span>
              </label>
            )}
            <div className="buttons">
              <HoverTip
                content={
                  !validServer
                    ? "请填写有效的服务器地址"
                    : !account.trim() || !password
                      ? "请先填写账号和密码"
                      : insecure && !allow
                        ? "请先确认本次 HTTP 登录风险"
                        : ""
                }
              >
                <button
                  className="btn primary"
                  disabled={
                    !validServer ||
                    !account.trim() ||
                    !password ||
                    (insecure && !allow)
                  }
                  onClick={() => {
                    if (
                      zen.session &&
                      (zen.session.server !== server.trim() ||
                        zen.session.account !== account.trim())
                    )
                      guardSession(login);
                    else login();
                  }}
                >
                  {zen.session ? "重新认证" : "登录"}
                </button>
              </HoverTip>
            </div>
            {(failure?.area === "login" || connectionRetry) && (
              <div className="flex gap-2 items-center">
                <span className="danger text-caption break-words" role="alert">
                  {(failure?.area === "login" && failure.reason) ||
                    (connectionRetry && connectionRetry.server !== server.trim()
                      ? "本机连接设置尚未保存，改回当前会话地址后可重试。"
                      : "当前会话有效，本机连接设置尚未保存。")}
                  {connectionRetry && writeFailure}
                </span>
                {connectionRetry && (
                  <button
                    className="btn"
                    disabled={connectionRetry.server !== server.trim()}
                    onClick={() =>
                      run(async () => {
                        if (!(await persistConnection(connectionRetry)))
                          return {
                            reason: "连接设置保存失败，当前会话仍有效。",
                          };
                        setConnectionIssue(undefined);
                        return "连接设置已保存";
                      }, "")
                    }
                  >
                    重试保存连接设置
                  </button>
                )}
              </div>
            )}
          </fieldset>
        </>
      )}
    </section>
  );
}

/** 明确映射用于项目、产品或执行的精确值，关键词同时参考标题；不据此判断源码归属。 */
function Rules({
  data,
  save,
  busy,
  rules,
  setRules,
}: Base & {
  rules: Library["integration"]["rules"];
  setRules: (rules: Library["integration"]["rules"] | undefined) => void;
}) {
  const [submitted, setSubmitted] = useState(false);
  // 旧备份允许资料标识重复。DOM 位置只在当前表单内有效，与持久化 ID 分开，
  // 同一份规则下相同 ID 的各次出现分别保留组件身份。普通行删除后不重建相邻输入框。
  const position = (rule: number, row: number) => rule + "-" + row;
  // 只在保存后显示首个错误。沿用现有校验顺序，修正字段后立即重算，不让底部操作遮住输入框。
  const firstIssue = () => {
    const unnamed = rules.findIndex((r) => !r.match.trim() || !r.name.trim());
    if (unnamed >= 0)
      return {
        id: (!rules[unnamed].match.trim() ? "match-" : "name-") + unnamed,
        message: "请补全匹配内容和工作区",
      };
    for (const [i, rule] of rules.entries()) {
      const indexed = indexMaterials(rule.materials);
      for (const [index, item] of rule.materials.entries()) {
        const row = position(i, index);
        if (!item.name.trim())
          return {
            id: "material-name-" + row,
            message: "请填写项目资料名称",
          };
        if (!item.variable.trim() || /[{}\r\n]/.test(item.variable))
          return {
            id: "material-variable-" + row,
            message: "请填写对应变量名，不含花括号或换行",
          };
        if (!item.value.trim())
          return {
            id: "material-value-" + row,
            message: "请填写资料路径或链接",
          };
        const conflict = indexed.get(item.variable.trim())?.conflict;
        if (conflict)
          return {
            id: "material-variable-" + row,
            message: `同一规则内的同名变量「${item.variable.trim()}」对应了不同资料，请核对「${item.name}」和「${conflict.name}」`,
          };
      }
    }
  };
  const issue = submitted ? firstIssue() : undefined;
  const errorId = issue?.id;
  // 同一次只标记第一个错误控件，辅助说明与可见错误共享同一个 ID。
  const field = (id: string) => ({
    id,
    "aria-invalid": errorId === id,
    "aria-describedby": errorId === id ? "rule-error" : undefined,
  });
  // 文件选择器返回时，原设置页可能已离开、资料可能已删除或被手动编辑。不以旧快照覆盖新规则。
  // 写入中仍须识别已经提交的表单，只有选择器回写需要同时检查是否可编辑。
  const current = useRef<{ rules: typeof rules; busy: boolean }>();
  const returnTo = useListFocus();
  const focusField = (id: string) =>
    returnTo(() => document.getElementById(id));
  useLayoutEffect(() => {
    current.current = { rules, busy };
    return () => {
      current.current = undefined;
    };
  }, [rules, busy]);
  return (
    <fieldset
      className="settings-card rules"
      disabled={busy}
      aria-label="项目规则"
      aria-busy={busy}
    >
      <div className="setting-row">
        <div className="flex items-center gap-1 grow">
          <strong>项目规则</strong>
          <HelpTip title="项目规则如何匹配">
            项目、产品或执行名称优先精确匹配，也可填写列表中的
            #编号。关键词还会匹配工单标题，多项匹配时需确认。请自行核实代码归属。
          </HelpTip>
          {!!rules.length && (
            <>
              <span className="ml-3">默认组合</span>
              <HelpTip title="默认组合如何生效">
                任务和 Bug
                可分别指定默认组合。匹配时优先使用手动选择的场景，批量操作还会优先沿用适用的工作台工单模板。
              </HelpTip>
            </>
          )}
        </div>
        <button
          className="btn"
          id="add-rule"
          onClick={() => {
            focusField("match-" + rules.length);
            setRules([
              ...rules,
              {
                name: "",
                match: "",
                enabled: true,
                exact: true,
                task: "",
                bug: "",
                materials: [],
              },
            ]);
          }}
        >
          <Plus />
          新增
        </button>
      </div>
      {rules.map((r, i) => {
        const repeats = new Map<string, number>();
        const keys = r.materials.map(({ id }) => {
          const order = repeats.get(id) ?? 0;
          repeats.set(id, order + 1);
          return id + "-" + order;
        });
        const patch = (changes: Partial<typeof r>) =>
          setRules(rules.map((v, j) => (i === j ? { ...v, ...changes } : v)));
        return (
          <div key={i} className="setting-stack">
            <div className="setting-rule-fields">
              <Switch
                label={"启用第 " + (i + 1) + " 条项目规则"}
                checked={r.enabled}
                onChange={(enabled) => patch({ enabled })}
              />
              <Select
                className="max-w-36"
                label="匹配方式"
                value={String(r.exact)}
                onChange={(v) => patch({ exact: v === "true" })}
                options={[
                  ["true", "精确匹配"],
                  ["false", "关键词"],
                ]}
              />
              <div>
                <FieldLabel
                  className="field-name field-label-block"
                  htmlFor={"match-" + i}
                  required
                >
                  匹配内容
                </FieldLabel>
                <input
                  {...field("match-" + i)}
                  aria-required="true"
                  className="field"
                  placeholder="项目 / 产品 / 执行"
                  value={r.match}
                  onChange={(e) => patch({ match: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel
                  className="field-name field-label-block"
                  htmlFor={"name-" + i}
                  required
                >
                  推荐工作区
                </FieldLabel>
                <input
                  {...field("name-" + i)}
                  aria-required="true"
                  className="field"
                  placeholder="推荐工作区"
                  value={r.name}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </div>
              <IconButton
                className="icon"
                title="移除这条项目规则及其资料"
                aria-label={
                  "移除这条项目规则及其资料 · 第 " +
                  (i + 1) +
                  " 条" +
                  (r.name ? " · " + r.name : "")
                }
                onClick={() => {
                  const next = rules.filter((v) => v !== r);
                  // 规则没有独立持久 ID，移除后按当前表单的新顺序定位，不使用可能重复的工作区名称。
                  focusField(
                    next.length
                      ? "match-" + Math.min(i, next.length - 1)
                      : "add-rule",
                  );
                  setRules(next);
                }}
              >
                <Trash2 />
              </IconButton>
            </div>
            {(errorId === "match-" + i || errorId === "name-" + i) && (
              <p id="rule-error" className="danger text-caption" role="alert">
                {issue?.message}
              </p>
            )}
            <div className="setting-rule-mappings">
              {(["task", "bug"] as const).map((k) => (
                <label
                  key={k}
                  className="flex gap-2 items-center flex-1 min-w-0 whitespace-nowrap"
                >
                  {k === "task" ? "任务" : "Bug"}
                  <Select
                    label={(k === "task" ? "任务" : "Bug") + "默认组合"}
                    value={r[k]}
                    onChange={(v) => patch({ [k]: v })}
                    placeholder="原组合已删除或类型不符"
                    options={[
                      ["", "不指定组合"],
                      ...data.combos
                        .filter((c) =>
                          c.ids.every((id) => {
                            const p = data.prompts.find(
                              (item) => item.id === id,
                            );
                            return p && (!issueKind(p) || issueKind(p) === k);
                          }),
                        )
                        .map((c) => [c.id, c.name] as const),
                    ]}
                  />
                </label>
              ))}
            </div>
            <div className="setting-materials">
              <div className="setting-materials-head">
                <div>
                  <strong>项目常用资料</strong>
                  <p className="muted text-caption">
                    只保存路径或链接文本，不自动读取或附加文件。模板中的{" "}
                    {"{{资料?}}"} 对应变量「资料」，问号表示可选。
                  </p>
                </div>
                <HoverTip
                  content={
                    r.materials.length >= 30 ? "每条规则最多添加 30 条资料" : ""
                  }
                >
                  <button
                    className="btn"
                    disabled={r.materials.length >= 30}
                    id={"add-material-" + i}
                    aria-description={
                      r.materials.length >= 30
                        ? "每条规则最多添加 30 条资料"
                        : undefined
                    }
                    onClick={() => {
                      const id = crypto.randomUUID();
                      focusField(
                        "material-name-" + position(i, r.materials.length),
                      );
                      patch({
                        materials: [
                          ...r.materials,
                          {
                            id,
                            name: "",
                            variable: "",
                            value: "",
                          },
                        ],
                      });
                    }}
                  >
                    <Plus />
                    添加资料
                  </button>
                </HoverTip>
              </div>
              {r.materials.map((material, index) => (
                <div className="material-row" key={keys[index]}>
                  <div>
                    <FieldLabel
                      className="field-name field-label-block"
                      htmlFor={"material-name-" + position(i, index)}
                      required
                    >
                      资料名称
                    </FieldLabel>
                    <input
                      {...field("material-name-" + position(i, index))}
                      aria-required="true"
                      className="field"
                      aria-label="资料名称"
                      placeholder="资料名称"
                      value={material.name}
                      maxLength={80}
                      onChange={(event) =>
                        patch({
                          materials: r.materials.map((item, j) =>
                            j === index
                              ? { ...item, name: event.target.value }
                              : item,
                          ),
                        })
                      }
                    />
                  </div>
                  <div>
                    <FieldLabel
                      className="field-name field-label-block"
                      htmlFor={"material-variable-" + position(i, index)}
                      required
                    >
                      对应变量
                    </FieldLabel>
                    <input
                      {...field("material-variable-" + position(i, index))}
                      aria-required="true"
                      className="field"
                      aria-label="对应变量"
                      placeholder="对应变量名"
                      value={material.variable}
                      aria-describedby={
                        errorId === "material-variable-" + position(i, index)
                          ? "rule-error"
                          : material.variable.trim().endsWith("?")
                            ? "variable-help-" + position(i, index)
                            : undefined
                      }
                      maxLength={80}
                      onChange={(event) =>
                        patch({
                          materials: r.materials.map((item, j) =>
                            j === index
                              ? { ...item, variable: event.target.value }
                              : item,
                          ),
                        })
                      }
                    />
                    {material.variable.trim().endsWith("?") && (
                      <p
                        className="muted text-caption"
                        id={"variable-help-" + position(i, index)}
                      >
                        请核对变量名。可选标记「?」只写在模板内。
                      </p>
                    )}
                  </div>
                  <div>
                    <div className="label field-heading">
                      <FieldLabel
                        htmlFor={"material-value-" + position(i, index)}
                        required
                      >
                        资料路径或链接
                      </FieldLabel>
                      <div className="field-actions">
                        <MaterialButton
                          value={material.value}
                          change={(value) => {
                            if (
                              rules !== current.current?.rules ||
                              current.current.busy
                            )
                              return;
                            if (value.length > 4096)
                              return toast.error(
                                "资料路径不能超过 4096 个字符",
                              );
                            patch({
                              materials: r.materials.map((item, j) =>
                                j === index ? { ...item, value } : item,
                              ),
                            });
                          }}
                        />
                      </div>
                    </div>
                    <input
                      {...field("material-value-" + position(i, index))}
                      aria-required="true"
                      className="field"
                      aria-label="资料路径或链接"
                      placeholder="本地路径或链接"
                      value={material.value}
                      maxLength={4096}
                      onChange={(event) =>
                        patch({
                          materials: r.materials.map((item, j) =>
                            j === index
                              ? { ...item, value: event.target.value }
                              : item,
                          ),
                        })
                      }
                    />
                  </div>
                  <IconButton
                    title="移除项目资料"
                    aria-label={
                      "移除项目资料 · 规则 " +
                      (i + 1) +
                      " 第 " +
                      (index + 1) +
                      " 条" +
                      (material.name ? " · " + material.name : "")
                    }
                    onClick={() => {
                      const neighbor = Math.min(index, r.materials.length - 2);
                      focusField(
                        neighbor >= 0
                          ? "material-name-" + position(i, neighbor)
                          : "add-material-" + i,
                      );
                      patch({
                        materials: r.materials.filter((_, j) => j !== index),
                      });
                    }}
                  >
                    <Trash2 />
                  </IconButton>
                  {issue &&
                    [
                      "material-name-",
                      "material-variable-",
                      "material-value-",
                    ].some(
                      (prefix) => issue.id === prefix + position(i, index),
                    ) && (
                      <p
                        id="rule-error"
                        className="danger text-caption col-span-full"
                        role="alert"
                      >
                        {issue.message}
                      </p>
                    )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
      <div className="setting-row justify-end settings-footer">
        <button
          className="btn primary"
          disabled={busy}
          onClick={() => {
            const issue = firstIssue();
            if (issue) {
              // 只在主动提交时移动焦点。先让错误行参与布局，再按实际高度避让保存区。
              flushSync(() => setSubmitted(true));
              focusFieldError(
                document.getElementById(issue.id),
                document.getElementById("rule-error"),
              );
              return;
            }
            setSubmitted(false);
            // 名称与变量在入库时会去除首尾空格。只有提交的仍是本次草稿才退出编辑，
            // 避免成功后把格式差异误认为未保存，也不能清空等待期间新增的资料。
            save(
              { ...data, integration: { ...data.integration, rules } },
              () => {
                if (current.current?.rules === rules) setRules(undefined);
                toast.success("已保存规则");
              },
            );
          }}
        >
          保存规则
        </button>
      </div>
    </fieldset>
  );
}

/** 子页面切换不卸载工作台状态，返回时恢复原位置。 */
export function Settings(props: Props) {
  const { data, save, tab, change, back, updates, clear, busy } = props;
  // 仅在有未保存修改时使用本地规则草稿。恢复内置组合可能将原组合的项目映射调整到副本，
  // 直接读最新快照可以避免下次保存时用旧 ID 覆盖这些调整。
  const backupState = useBackupListState();
  const returnTo = useListFocus();
  const [draftRules, setRules] = useState<Library["integration"]["rules"]>();
  const rules = draftRules ?? data.integration.rules;
  const [pending, setPending] = useState(false);
  // 账号和口令随连接页卸载。尚未保存的站点和规则保留到离开设置并明确放弃为止。
  const [server, setServer] = useState(data.integration.server);
  const [leaving, setLeaving] = useState<Parameters<LeaveSettings>[0]>();
  const [secret, markSecret] = useState(false);
  const [switchTo, setSwitchTo] = useState<Tab>();
  const [disableDrafts, setDisableDrafts] = useState(false);
  // 按写入时同一份结构解析，字段顺序和资料名两端空格不会制造编辑差异。
  // 未填完的规则也要受离开保护，不能因为无法解析就退回到已保存值。
  const dirtyRules = useMemo(() => {
    if (!draftRules) return false;
    const parsed = snapshotSchema.shape.integration.safeParse({
      ...data.integration,
      rules: draftRules,
    });
    return (
      !parsed.success ||
      JSON.stringify(parsed.data.rules) !==
        JSON.stringify(data.integration.rules)
    );
  }, [draftRules, data.integration]);
  useEffect(() => {
    // 在编辑页内继续保留原始输入。逐键去掉多余空格会让用户无法给已有名称补第二个词。
    // 切到其他设置页时再释放与库中等价的草稿，后续重置仍从最新映射读取。
    if (tab !== "项目规则" && draftRules && !dirtyRules) setRules(undefined);
  }, [tab, draftRules, dirtyRules]);
  const dirtyServer =
    data.integration.enabled && server.trim() !== data.integration.server;
  useUnsaved(dirtyRules || dirtyServer, "禅道地址或项目规则");
  useUnsaved(secret, "尚未提交的登录口令");
  const leave: LeaveSettings = (target) => {
    if (secret || dirtyRules || dirtyServer || backupState.changed)
      setLeaving(target);
    else target.run();
  };
  useImperativeHandle(props.requestLeave, () => leave);
  useDesktopKeys(
    () => {
      if (!pending && !busy && tab !== "通用") {
        if (secret) setSwitchTo("通用");
        else change("通用");
      }
    },
    () => {
      if (!pending && !busy) leave({ label: "放弃并返回", run: back });
    },
  );
  return (
    <div
      className="shell settings"
      data-search-blocked={
        dirtyRules ||
        dirtyServer ||
        backupState.changed ||
        pending ||
        tab === "任务来源"
      }
    >
      <Sidebar
        back={{
          label: "返回",
          icon: ArrowLeft,
          disabled: pending || busy,
          onClick: () => leave({ label: "放弃并返回", run: back }),
        }}
        actions={(Object.keys(tabs) as Tab[]).map((t) => ({
          label: t,
          icon: tabs[t],
          onClick: () => (secret && t !== tab ? setSwitchTo(t) : change(t)),
          active: t === tab,
          disabled: pending || busy,
          dot: t === "关于" && updates.release?.newer,
        }))}
        footer={<div className="version">Agent Tips v{version}</div>}
      />
      {switchTo && (
        <Modal
          confirmation="danger"
          title="放弃尚未提交的登录口令？"
          close={() => setSwitchTo(undefined)}
        >
          <div className="buttons">
            <button
              data-initial-focus
              className="btn"
              onClick={() => setSwitchTo(undefined)}
            >
              继续编辑
            </button>
            <button
              className="btn danger"
              onClick={() => {
                change(switchTo);
                setSwitchTo(undefined);
              }}
            >
              放弃并切换
            </button>
          </div>
        </Modal>
      )}
      {leaving && (
        <Modal
          confirmation="danger"
          title="设置尚未保存"
          close={() => setLeaving(undefined)}
        >
          <p className="muted mb-4">
            离开后将放弃对
            {[
              secret ? "登录口令" : "",
              dirtyServer ? "禅道地址" : "",
              dirtyRules ? "项目规则" : "",
              backupState.changed ? "备份名称" : "",
            ]
              .filter(Boolean)
              .join("和")}
            的编辑。
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => {
                // 优先回到有未提交口令的当前页，其余编辑仍由设置会话保留。
                const next =
                  secret || dirtyServer
                    ? "任务来源"
                    : backupState.changed
                      ? "数据"
                      : "项目规则";
                if (next === "数据")
                  returnTo(() => document.getElementById("backup-name"));
                change(next);
                setLeaving(undefined);
              }}
            >
              继续编辑
            </button>
            <button className="btn danger" onClick={leaving.run}>
              {leaving.label}
            </button>
          </div>
        </Modal>
      )}
      {disableDrafts && (
        <Modal
          confirmation="danger"
          title="关闭本机草稿保存？"
          close={() => setDisableDrafts(false)}
        >
          <p className="muted mb-4">
            将从本机清除 {props.drafts.length}{" "}
            份暂存草稿和已保存的工作台版本。本次会话仍可使用，退出后不再保留。已有备份、提示词、禅道待办缓存和复制历史不受影响。
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => setDisableDrafts(false)}
            >
              取消
            </button>
            <button
              className="btn danger"
              disabled={busy}
              onClick={() => {
                setDisableDrafts(false);
                props.saveDrafts(false, props.drafts);
              }}
            >
              关闭并清除草稿
            </button>
          </div>
        </Modal>
      )}
      <main>
        <WindowBar title={tab} icon={tabs[tab]} />
        <div className="scroll grow" key={tab}>
          <div className="settings-content">
            {props.copyFeedback}
            {tab === "通用" && (
              <section className="settings-card">
                <div className="setting-row">
                  <strong className="grow">外观</strong>
                  <SegmentedControl
                    label="外观"
                    size="sm"
                    className="filters"
                    value={data.theme}
                    items={(
                      [
                        ["system", "跟随系统", Monitor],
                        ["light", "浅色", Sun],
                        ["dark", "深色", Moon],
                      ] as const
                    ).map(([value, name, Icon]) => ({
                      value,
                      label: (
                        <>
                          <Icon />
                          {name}
                        </>
                      ),
                      disabled: busy,
                    }))}
                    onValueChange={(theme) => save({ ...data, theme })}
                  />
                </div>
                <InterfaceRows busy={busy} />
              </section>
            )}
            {tab === "通用" && (
              <section className="settings-card">
                <div className="setting-row">
                  当前页面搜索<kbd className="ml-auto">Ctrl + F</kbd>
                </div>
                <div className="setting-row">
                  通用设置<kbd className="ml-auto">Ctrl + ,</kbd>
                </div>
                <div className="setting-row">
                  放大、缩小、恢复
                  <kbd className="ml-auto">Ctrl + 加号 / 减号 / 0</kbd>
                </div>
                <div className="setting-row">
                  展开或收起侧栏 <kbd className="ml-auto">Ctrl + \</kbd>
                </div>
                <div className="setting-row">
                  <span className="flex items-center gap-1">
                    保存为常用组合
                    <HelpTip title="保存组合的快捷键范围">
                      在快捷组合页保存提示词和顺序。编辑预览正文或打开弹窗时不触发。
                    </HelpTip>
                  </span>
                  <kbd className="ml-auto">Ctrl + S</kbd>
                </div>
                <div className="setting-row">
                  <span className="flex items-center gap-1">
                    统一搜索
                    <HelpTip title="统一搜索中的键盘操作">
                      在搜索框用 ↑ ↓ 选择，Enter 执行当前提示的操作，Shift +
                      Enter 追加可用项。Esc
                      先清空关键词。搜索不会触发工作台复制。
                    </HelpTip>
                  </span>
                  <kbd className="ml-auto">双击 Shift</kbd>
                </div>
                <div className="setting-row">
                  <span className="flex items-center gap-1">
                    复制当前结果
                    <HelpTip title="会复制哪一份内容">
                      在工作台或完整预览复制当前预览。在独立填写、在线试填或工单复制窗口只复制该窗口的结果。多行输入直接按
                      Enter 换行。
                    </HelpTip>
                  </span>
                  <kbd className="ml-auto">Ctrl + Enter</kbd>
                </div>
                {data.integration.enabled && (
                  <div className="setting-row">
                    <span className="flex items-center gap-1">
                      禅道任务 / Bug
                      <HelpTip title="切换禅道类型">
                        在主界面打开或切换类型，再按同一组键收起面板。输入框、编辑区或其他弹窗中不触发。
                      </HelpTip>
                    </span>
                    <kbd className="ml-auto">Alt + 1 / 2</kbd>
                  </div>
                )}
              </section>
            )}
            {tab === "关于" && (
              <About
                updates={updates}
                showStar={!data.dismissStar}
                dismiss={() => save({ ...data, dismissStar: true })}
              />
            )}
            {tab === "数据" && props.backups && (
              <BackupStorageSection manager={props.backups} />
            )}
            {tab === "数据" && (
              <>
                <section className="settings-card">
                  <div className="setting-row">
                    <div className="grow">
                      <div className="flex items-center gap-1">
                        <strong>提示词及组合分享</strong>
                        <HelpTip title="分享与备份的区别">
                          分享适合把选中的内容发给同事，组合会带上所需提示词。个人备份还可迁移偏好和项目规则，请妥善保管。
                        </HelpTip>
                      </div>
                      <p className="muted">
                        分享模板、组合关系和快捷追问，不包含工作台草稿、禅道账号或复制历史。
                      </p>
                    </div>
                  </div>
                  <div className="setting-row buttons">
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => props.openTransfer("import")}
                    >
                      导入分享
                    </button>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => props.openTransfer("export")}
                    >
                      选择并导出
                    </button>
                  </div>
                </section>
                <section className="settings-card">
                  <div className="setting-row">
                    <div className="grow">
                      <div className="flex items-center gap-1">
                        <strong>个人数据备份与恢复</strong>
                        <HelpTip title="恢复会替换什么">
                          恢复将替换提示词、组合、快捷追问、规则和所含偏好。备份未包含历史时保留本机历史，禅道凭据和服务器配置不会迁移。
                        </HelpTip>
                      </div>
                      <p className="muted">
                        备份为明文文件，请妥善保管。恢复前会创建当前数据的安全副本。
                      </p>
                    </div>
                  </div>
                  <div className="setting-row buttons">
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => props.openTransfer("backup")}
                    >
                      创建本地备份
                    </button>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => props.openTransfer("restore")}
                    >
                      从备份恢复
                    </button>
                  </div>
                </section>
              </>
            )}
            {tab === "数据" && (
              <section className="settings-card">
                <div className="setting-row">
                  <div className="grow">
                    <div className="flex items-center gap-1">
                      <label htmlFor="pref-drafts">
                        <strong>工作台草稿暂存</strong>
                      </label>
                      <HelpTip title="草稿会保存哪些内容">
                        在工作台顶部「草稿」中暂存、切换或删除。草稿保留所选提示词、填写内容、工单关联和临时预览，不加入分享文件或个人备份。
                      </HelpTip>
                    </div>
                    <p className="muted">
                      {data.persistDrafts
                        ? `已启用本机保存 · ${props.drafts.length} 份暂存草稿` +
                          (props.hasCheckpoint ? " · 另有工作台保存点" : "")
                        : props.hasCheckpoint || props.drafts.length
                          ? "仅限本次会话。重新启用会把仍保留的暂存草稿和工作台保存点写回本机。"
                          : "仅保留到退出应用。启用后可在重启后继续使用。"}
                    </p>
                  </div>
                  <Switch
                    id="pref-drafts"
                    label="重启后保留暂存草稿"
                    checked={data.persistDrafts}
                    disabled={busy}
                    onChange={(enabled) => {
                      if (enabled) props.saveDrafts(true, props.drafts);
                      else setDisableDrafts(true);
                    }}
                  />
                </div>
                <p className="setting-note muted">
                  除当前保存版本外，最多保留 8
                  份暂存草稿。启用后，草稿中的工单链接、变量值和文件路径会保存在本机。
                </p>
              </section>
            )}
            {tab === "数据" && (
              <section className="settings-card">
                <div className="setting-row">
                  <div className="grow">
                    <div className="flex items-center gap-1">
                      <label htmlFor="pref-history">
                        <strong>保留复制历史</strong>
                      </label>
                      <HelpTip title="复制历史会记录什么">
                        复制提示词后保存完整正文，片段排序会参考历史中的使用次数。关闭后停止记录，已有历史需单独清空。
                      </HelpTip>
                    </div>
                    <p className="muted">
                      本机最多保留 {historyLimit}{" "}
                      条完整正文，包含链接和填写内容。
                    </p>
                  </div>
                  <Switch
                    id="pref-history"
                    label="保留复制历史"
                    checked={data.remember}
                    disabled={busy}
                    onChange={(remember) => save({ ...data, remember })}
                  />
                </div>
                <div className="setting-row">
                  <span className="grow">
                    已有 {data.history.length} 条记录
                  </span>
                  <button
                    className="btn danger"
                    disabled={!data.history.length || busy}
                    onClick={clear}
                  >
                    清空历史
                  </button>
                </div>
              </section>
            )}
            {tab === "数据" && props.backups && (
              <BackupListSection
                state={backupState}
                manager={props.backups}
                panelNotes={props.panelNotes}
                busy={busy || pending}
                dirty={dirtyRules || dirtyServer}
              />
            )}
            {tab === "数据" && (
              <ResetSection
                data={props.resetSource ?? data}
                reset={props.reset}
                panelNotes={props.panelNotes}
                dirtySettings={dirtyRules || dirtyServer}
                dirtyRules={dirtyRules}
                editRules={() => change("项目规则")}
                discardRules={() => setRules(undefined)}
                busy={busy}
                pending={pending}
                setPending={setPending}
              />
            )}
            {tab === "任务来源" && (
              <Connection
                markSecret={markSecret}
                {...props}
                open={() => leave({ label: "放弃并查看待办", run: props.open })}
                server={server}
                setServer={setServer}
                pending={pending}
                setPending={setPending}
              />
            )}
            {tab === "项目规则" && (
              <Rules {...props} rules={rules} setRules={setRules} />
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
