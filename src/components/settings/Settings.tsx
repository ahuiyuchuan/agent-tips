/**
 * 独立设置页与主窗口共享标题栏、主题与快照写入入口。连接表单的口令仅在本页内存中存在。
 * @author ahui
 */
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
  FolderOpen,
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
import { BackupStorageSection, BackupListSection } from "./BackupSections";
import type { BackupManager } from "../../hooks/useBackupManager";
import { useDesktopKeys } from "../../hooks/useDesktopKeys";
import { ResetSection } from "./ResetSection";
import type { ResetKind } from "../../lib/reset";
import type { useUpdates } from "../../hooks/useUpdates";
import { issueKind } from "../../lib/prompts";
import { desktop, type Zen } from "../../hooks/useZentao";
import { historyLimit, validUrl, type Library } from "../../lib/prompts";
import type { WorkspaceDraft } from "../../lib/prompts";
import { chooseFiles } from "../../lib/references";
import type { TransferMode } from "../../lib/packages";
const tabs = {
  通用: SlidersHorizontal,
  禅道连接: Network,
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
  save: (next: Library, done?: () => void) => void;
  zen: Zen;
  busy: boolean;
}
interface Props extends Base {
  backups?: BackupManager;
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
  saveDrafts: (enabled: boolean, drafts: WorkspaceDraft[]) => void;
  /** 由工作台先完成自动备份并执行恢复。成功返回备份位置，拒绝时保留确认窗口和错误。 */
  reset?: (kind: ResetKind) => Promise<string>;
}

// 偏好写入与桌面监听是两个步骤，只展示当前监听状态，注册失败时仍可从应用内搜索。
const searchStatus: Record<Props["shortcutStatus"], string> = {
  off: "桌面全局搜索已关闭，仅在应用内生效。",
  registering: "正在启用桌面全局搜索…",
  active: "桌面全局搜索已启用，可在其他应用中唤起。",
  failed: "桌面全局搜索启用失败，仍可在应用内搜索。",
  unavailable: "当前环境不支持桌面全局搜索，仍可在应用内搜索。",
};

/** 连接测试不发送账号。修改地址后先保存再登录，防止把原站点口令意外发送至其他服务器。 */
function Connection({
  data,
  save,
  zen,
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
  const [password, setPassword] = useState("");
  // 父级只知是否有输入，不接收口令。离开后仍随表单销毁，避免秘密随页面驻留。
  useEffect(() => {
    markSecret(!!password);
    return () => markSecret(false);
  }, [!!password, markSecret]);
  const [allow, setAllow] = useState(false);
  const [notice, setNotice] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const lock = useRef(false);
  const changed = server.trim() !== config.server;
  const insecure = /^http:/i.test(server.trim());
  // 测试和保存使用同一站点约束。输入中不报错，保存失败后错误留在字段旁。
  const validServer = validUrl(server.trim()) && !/[?#]/.test(server);
  const invalidServer = submitted && changed && !validServer;
  const run = async (action: () => Promise<void>, success: string) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setNotice("");
    try {
      await action();
      setNotice(success);
    } catch (e) {
      setNotice(typeof e === "string" ? e : "连接失败，请重试");
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const update = (patch: Partial<Library["integration"]>, reset = false) => {
    const persist = () =>
      save({ ...data, integration: { ...config, ...patch } }, () => {
        if (patch.enabled === false) setServer(config.server);
        setNotice("设置已保存");
      });
    if (reset) {
      setPassword("");
      setAllow(false);
      setAccount("");
      void run(async () => {
        await zen.logout();
        persist();
      }, "");
    } else persist();
  };
  const login = (restore: boolean) => {
    // 即使通过键盘或快速连击进入，也只能向已保存站点提交一次明确授权。
    if (
      !isTauri() ||
      lock.current ||
      busy ||
      pending ||
      changed ||
      (insecure && !allow && !restore) ||
      (restore ? !config.remember : !account.trim() || !password)
    )
      return;
    const input = {
      account: account.trim(),
      password: restore ? "" : password,
      restore,
      allow_http: allow,
    };
    setPassword("");
    setAllow(false);
    void run(() => zen.login(input), "登录成功，可以打开我的禅道");
  };
  const disabled = pending || busy;
  return (
    <section className="settings-card">
      <div className="setting-row">
        <div className="grow">
          <label htmlFor="pref-integration">
            <strong>启用禅道集成</strong>
          </label>
          <p className="muted">
            {config.enabled && (zen.session || config.remember)
              ? "关闭集成或记住登录会退出账号并清除保存的禅道凭据。"
              : "连接后可在工作台选择指派给你的任务和 Bug。"}
          </p>
        </div>
        <Switch
          id="pref-integration"
          label="启用禅道集成"
          checked={config.enabled}
          disabled={disabled}
          onChange={(enabled) => update({ enabled }, !enabled)}
        />
      </div>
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
                onChange={(e) => {
                  setServer(e.target.value);
                  setSubmitted(false);
                  setAllow(false);
                  setPassword("");
                  setNotice("");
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
                    () => desktop("zen_test", { server: server.trim() }),
                    "服务器可访问，尚未验证账号权限",
                  )
                }
              >
                测试连接
              </button>
            </HoverTip>
            {changed && (
              <button
                className="btn self-end"
                onClick={() => {
                  if (!validServer) {
                    setSubmitted(true);
                    document.getElementById("zen-server")?.focus();
                    return;
                  }
                  update({ server: server.trim() }, true);
                }}
              >
                {zen.session || config.remember
                  ? "保存并退出原账号"
                  : "保存地址"}
              </button>
            )}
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
                请先保存新地址再登录。
                {(zen.session || config.remember) &&
                  "保存后会退出原账号并清除已保存的禅道凭据。"}
              </p>
            )}
          </fieldset>
          <div className="setting-row">
            <strong className="grow">
              {zen.session
                ? "已登录 · " +
                  zen.session.name +
                  "（" +
                  zen.session.account +
                  "）"
                : "未连接 · 账号密码认证"}
            </strong>
            {zen.session && (
              <button
                disabled={disabled || changed}
                className="btn"
                onClick={open}
              >
                我的禅道
              </button>
            )}
            {(zen.session || config.remember) && (
              <button
                disabled={disabled}
                className="btn"
                onClick={() =>
                  run(async () => {
                    await zen.logout();
                    setPassword("");
                    setAllow(false);
                    setAccount("");
                  }, "已退出并清除保存的凭据")
                }
              >
                退出登录
              </button>
            )}
          </div>
          <fieldset disabled={disabled || changed} className="setting-stack">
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
                    setPassword("");
                    setAllow(false);
                    setNotice("");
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
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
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
                  会明文传输账号、密码和令牌的风险，允许本次登录。若记住登录，之后会自动通过
                  HTTP 恢复令牌，直至禅道判定登录过期。建议使用 HTTPS。
                </span>
              </label>
            )}
            <div className="flex items-center gap-2">
              <label htmlFor="pref-remember">
                <strong>记住登录</strong>
              </label>
              <HelpTip title="登录信息保存在哪里">
                启用后，登录令牌由 Windows
                凭据管理器保存。下次启动时自动验证并恢复有效登录，无需保存密码。
              </HelpTip>
              <div className="grow" />
              <Switch
                id="pref-remember"
                label="记住登录"
                checked={config.remember}
                disabled={disabled || changed}
                onChange={(remember) => update({ remember }, !remember)}
              />
            </div>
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
                disabled={disabled || changed}
                onChange={(cache) => update({ cache })}
              />
            </div>
            <div className="buttons">
              {config.remember && (
                <button
                  className="btn"
                  disabled={!isTauri()}
                  onClick={() => login(true)}
                >
                  恢复登录
                </button>
              )}
              <HoverTip
                content={
                  !account.trim() || !password
                    ? "请先填写账号和密码"
                    : insecure && !allow
                      ? "请先确认本次 HTTP 登录风险"
                      : ""
                }
              >
                <button
                  className="btn primary"
                  disabled={
                    !account.trim() || !password || (insecure && !allow)
                  }
                  onClick={() => login(false)}
                >
                  {zen.session ? "重新认证" : "登录"}
                </button>
              </HoverTip>
            </div>
          </fieldset>
        </>
      )}
      {(pending || notice || zen.error) && (
        <div className="setting-row" role="status">
          {pending ? "正在连接…" : notice || zen.error}
        </div>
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
  setRules: (rules: Library["integration"]["rules"]) => void;
}) {
  const [submitted, setSubmitted] = useState(false);
  // 只在保存后显示首个错误。沿用现有校验顺序，修正字段后立即重算，不让底部操作遮住输入框。
  const firstIssue = () => {
    const unnamed = rules.findIndex((r) => !r.match.trim() || !r.name.trim());
    if (unnamed >= 0)
      return {
        id: (!rules[unnamed].match.trim() ? "match-" : "name-") + unnamed,
        message: "请补全匹配内容和工作区",
      };
    for (const rule of rules) {
      for (const item of rule.materials) {
        if (!item.name.trim())
          return {
            id: "material-name-" + item.id,
            message: "请填写项目资料名称",
          };
        if (!item.variable.trim() || /[{}\r\n]/.test(item.variable))
          return {
            id: "material-variable-" + item.id,
            message: "请填写对应变量名，不含花括号或换行",
          };
        if (!item.value.trim())
          return {
            id: "material-value-" + item.id,
            message: "请填写资料路径或链接",
          };
        if (
          rule.materials.some(
            (other) =>
              other !== item &&
              other.variable === item.variable &&
              other.value !== item.value,
          )
        )
          return {
            id: "material-variable-" + item.id,
            message: "同一规则内的同名变量对应了不同资料，请检查",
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
  const current = useRef<typeof rules>();
  useLayoutEffect(() => {
    current.current = rules;
    return () => {
      current.current = undefined;
    };
  }, [rules]);
  /** 规则资料只保存用户明确选择的路径，不读取文件内容，也不改变模板正文。 */
  const chooseMaterial = async (ruleIndex: number, materialId: string) => {
    try {
      const [path] = await chooseFiles(false);
      if (!path || !current.current) return;
      if (rules !== current.current) {
        toast.info("项目规则已变化，请重新选择文件");
        return;
      }
      setRules(
        rules.map((rule, index) =>
          index === ruleIndex
            ? {
                ...rule,
                materials: rule.materials.map((item) =>
                  item.id === materialId ? { ...item, value: path } : item,
                ),
              }
            : rule,
        ),
      );
    } catch (error) {
      toast.error(typeof error === "string" ? error : "无法打开文件选择器");
    }
  };
  return (
    <section className="settings-card rules">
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
          onClick={() =>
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
            ])
          }
        >
          <Plus />
          新增
        </button>
      </div>
      {rules.map((r, i) => {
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
                onClick={() => setRules(rules.filter((v) => v !== r))}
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
                    只保存路径或链接文本。仅在提示词存在同名变量时提供手动填入，不自动读取或附加文件。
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
                    onClick={() =>
                      patch({
                        materials: [
                          ...r.materials,
                          {
                            id: crypto.randomUUID(),
                            name: "",
                            variable: "",
                            value: "",
                          },
                        ],
                      })
                    }
                  >
                    <Plus />
                    添加资料
                  </button>
                </HoverTip>
              </div>
              {r.materials.map((material) => (
                <div className="material-row" key={material.id}>
                  <div>
                    <FieldLabel
                      className="field-name field-label-block"
                      htmlFor={"material-name-" + material.id}
                      required
                    >
                      资料名称
                    </FieldLabel>
                    <input
                      {...field("material-name-" + material.id)}
                      aria-required="true"
                      className="field"
                      aria-label="资料名称"
                      placeholder="资料名称"
                      value={material.name}
                      maxLength={80}
                      onChange={(event) =>
                        patch({
                          materials: r.materials.map((item) =>
                            item.id === material.id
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
                      htmlFor={"material-variable-" + material.id}
                      required
                    >
                      对应变量
                    </FieldLabel>
                    <input
                      {...field("material-variable-" + material.id)}
                      aria-required="true"
                      className="field"
                      aria-label="对应变量"
                      placeholder="对应变量名"
                      value={material.variable}
                      maxLength={80}
                      onChange={(event) =>
                        patch({
                          materials: r.materials.map((item) =>
                            item.id === material.id
                              ? { ...item, variable: event.target.value }
                              : item,
                          ),
                        })
                      }
                    />
                  </div>
                  <div>
                    <FieldLabel
                      className="field-name field-label-block"
                      htmlFor={"material-value-" + material.id}
                      required
                    >
                      资料路径或链接
                    </FieldLabel>
                    <div className="material-value-control">
                      <input
                        {...field("material-value-" + material.id)}
                        aria-required="true"
                        className="field"
                        aria-label="资料路径或链接"
                        placeholder="本地路径或链接"
                        value={material.value}
                        maxLength={4096}
                        onChange={(event) =>
                          patch({
                            materials: r.materials.map((item) =>
                              item.id === material.id
                                ? { ...item, value: event.target.value }
                                : item,
                            ),
                          })
                        }
                      />
                      <IconButton
                        className="icon"
                        title="选择本地文件"
                        onClick={() => void chooseMaterial(i, material.id)}
                      >
                        <FolderOpen />
                      </IconButton>
                    </div>
                  </div>
                  <IconButton
                    title="移除项目资料"
                    onClick={() =>
                      patch({
                        materials: r.materials.filter(
                          (item) => item.id !== material.id,
                        ),
                      })
                    }
                  >
                    <Trash2 />
                  </IconButton>
                  {issue &&
                    [
                      "material-name-",
                      "material-variable-",
                      "material-value-",
                    ].some((prefix) => issue.id === prefix + material.id) && (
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
              setSubmitted(true);
              document.getElementById(issue.id)?.focus();
              return;
            }
            setSubmitted(false);
            save({ ...data, integration: { ...data.integration, rules } }, () =>
              toast.success("已保存规则"),
            );
          }}
        >
          保存规则
        </button>
      </div>
    </section>
  );
}

/** 子页面切换不卸载工作台状态，返回时恢复原位置。 */
export function Settings(props: Props) {
  const { data, save, tab, change, back, updates, clear, busy } = props;
  // 仅在有未保存修改时使用本地规则草稿。恢复内置组合可能将原组合的项目映射调整到副本，
  // 直接读最新快照可以避免下次保存时用旧 ID 覆盖这些调整。
  const [draftRules, setRules] = useState<Library["integration"]["rules"]>();
  const rules = draftRules ?? data.integration.rules;
  const [pending, setPending] = useState(false);
  // 账号和口令随连接页卸载。尚未保存的站点和规则保留到离开设置并明确放弃为止。
  const [server, setServer] = useState(data.integration.server);
  const [leaving, setLeaving] = useState<Parameters<LeaveSettings>[0]>();
  const [secret, markSecret] = useState(false);
  const [switchTo, setSwitchTo] = useState<Tab>();
  const [disableDrafts, setDisableDrafts] = useState(false);
  const dirtyRules =
    !!draftRules &&
    JSON.stringify(rules) !== JSON.stringify(data.integration.rules);
  useEffect(() => {
    if (draftRules && !dirtyRules) setRules(undefined);
  }, [draftRules, dirtyRules]);
  const dirtyServer =
    data.integration.enabled && server.trim() !== data.integration.server;
  useUnsaved(dirtyRules || dirtyServer, "禅道地址或项目规则");
  useUnsaved(secret, "尚未提交的登录口令");
  const leave: LeaveSettings = (target) => {
    if (secret || dirtyRules || dirtyServer) setLeaving(target);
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
        dirtyRules || dirtyServer || pending || tab === "禅道连接"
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
        <Modal title="设置尚未保存" close={() => setLeaving(undefined)}>
          <p className="muted mb-4">
            离开后将放弃对
            {[
              secret ? "登录口令" : "",
              dirtyServer ? "禅道地址" : "",
              dirtyRules ? "项目规则" : "",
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
                change(secret || dirtyServer ? "禅道连接" : "项目规则");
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
        <Modal title="关闭本机草稿保存？" close={() => setDisableDrafts(false)}>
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
            {tab === "通用" && (
              <section className="settings-card">
                <div className="setting-row">
                  <strong className="grow">外观</strong>
                  <SegmentedControl
                    label="外观"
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
                  通用设置 / 返回<kbd className="ml-auto">Ctrl + , / Esc</kbd>
                </div>
                <div className="setting-row">
                  放大、缩小、恢复
                  <kbd className="ml-auto">Ctrl + 加号 / 减号 / 0</kbd>
                </div>
                <div className="setting-row">
                  展开或收起侧栏 <kbd className="ml-auto">Ctrl + \</kbd>
                </div>
                <div className="setting-row">
                  保存组合 <kbd className="ml-auto">Ctrl + S</kbd>
                </div>
                <div className="setting-row search-preference">
                  <div className="grow">
                    <div className="flex items-center gap-2 flex-wrap">
                      <strong>统一搜索</strong>
                      <kbd>应用内双击 Shift</kbd>
                      <kbd>全局按住 Ctrl 再双击 Shift</kbd>
                    </div>
                    <p
                      role="status"
                      className={
                        props.shortcutStatus === "failed"
                          ? "danger text-caption mt-0.5"
                          : "muted"
                      }
                    >
                      {searchStatus[props.shortcutStatus]}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <label htmlFor="pref-global">桌面全局搜索</label>
                    <Switch
                      id="pref-global"
                      label="启用桌面全局搜索"
                      checked={data.globalSearch.enabled}
                      disabled={busy}
                      onChange={(enabled) =>
                        save({ ...data, globalSearch: { enabled } })
                      }
                    />
                  </div>
                </div>
                <div className="setting-row">
                  复制工作台预览 <kbd className="ml-auto">Ctrl + Enter</kbd>
                </div>
                {data.integration.enabled && (
                  <div className="setting-row">
                    禅道任务 / Bug <kbd className="ml-auto">Alt + 1 / 2</kbd>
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
                        ? `已启用本机保存 · ${props.drafts.length} 份暂存草稿`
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
                manager={props.backups}
                busy={busy || pending}
                dirty={dirtyRules || dirtyServer}
              />
            )}
            {tab === "数据" && (
              <ResetSection
                reset={props.reset}
                dirtySettings={dirtyRules || dirtyServer}
                dirtyRules={dirtyRules}
                editRules={() => change("项目规则")}
                discardRules={() => setRules(undefined)}
                busy={busy}
                pending={pending}
                setPending={setPending}
              />
            )}
            {tab === "禅道连接" && (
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
