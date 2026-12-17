/**
 * 独立设置页与主窗口共享标题栏、主题与快照写入入口。连接表单的口令仅在本页内存中存在。
 * @author ahui
 */
import { Checkbox } from "../ui/checkbox";
import { Sidebar } from "../shell/Sidebar";
import { HelpTip } from "../ui/HelpTip";
import { SegmentedControl } from "../ui/segmented-control";
import { IconButton } from "../ui/HoverTip";
import { useState, useRef } from "react";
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
import type { useUpdates } from "../../hooks/useUpdates";
import { issueKind } from "../../lib/prompts";
import { desktop, type Zen } from "../../hooks/useZentao";
import { historyLimit, validUrl, type Library } from "../../lib/prompts";
import type { WorkspaceDraft } from "../../lib/prompts";
import { validateAccelerator } from "../../lib/shortcuts";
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
interface Base {
  data: Library;
  save: (next: Library, done?: () => void) => void;
  zen: Zen;
  busy: boolean;
}
interface Props extends Base {
  tab: Tab;
  change: (t: Tab) => void;
  back: () => void;
  clear: () => void;
  updates: ReturnType<typeof useUpdates>;
  open: () => void;
  openTransfer: (mode: TransferMode) => void;
  shortcutStatus: "off" | "registering" | "active" | "failed" | "unavailable";
  drafts: WorkspaceDraft[];
  saveDrafts: (enabled: boolean, drafts: WorkspaceDraft[]) => void;
}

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
}: Base &
  Pick<Props, "open"> & {
    server: string;
    setServer: (v: string) => void;
    pending: boolean;
    setPending: (b: boolean) => void;
  }) {
  const config = data.integration;
  const [account, setAccount] = useState(zen.session?.account ?? "");
  const [password, setPassword] = useState("");
  const [allow, setAllow] = useState(false);
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const changed = server.trim() !== config.server;
  const insecure = /^http:/i.test(server.trim());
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
          <p className="muted">仅在主动连接和查看待办时请求 REST v1</p>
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
                type="url"
                autoComplete="off"
                className="field mt-2"
                value={server}
                onChange={(e) => {
                  setServer(e.target.value);
                  setAllow(false);
                  setPassword("");
                  setNotice("");
                }}
              />
            </div>
            <button
              className="btn self-end"
              disabled={!isTauri() || !validUrl(server.trim())}
              onClick={() =>
                run(
                  () => desktop("zen_test", { server: server.trim() }),
                  "REST v1 可访问，尚未验证账号权限",
                )
              }
            >
              测试连接
            </button>
            {changed && (
              <button
                className="btn self-end"
                onClick={() => {
                  if (!validUrl(server.trim()) || /[?#]/.test(server))
                    return toast.error(
                      "请使用无账号、查询参数和片段的 HTTP(S) 站点地址",
                    );
                  update({ server: server.trim() }, true);
                }}
              >
                {zen.session || config.remember
                  ? "保存并退出原账号"
                  : "保存地址"}
              </button>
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
                下次登录起，令牌交给 Windows 凭据管理器。HTTPS
                会在启动时验证并恢复有效登录。HTTP
                仅在首次登录时确认风险，之后会自动发送已保存的令牌，直到禅道判定登录过期。关闭后退出当前账号并删除保存的凭据。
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
              <button
                className="btn primary"
                disabled={!account.trim() || !password || (insecure && !allow)}
                onClick={() => login(false)}
              >
                {zen.session ? "重新认证" : "登录"}
              </button>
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
  const errorId = submitted ? firstIssue()?.id : undefined;
  /** 规则资料只保存用户明确选择的路径，不读取文件内容，也不改变模板正文。 */
  const chooseMaterial = async (ruleIndex: number, materialId: string) => {
    try {
      const [path] = await chooseFiles(false);
      if (!path) return;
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
        <span className="grow">
          精确匹配优先。项目环境仅供推荐，请核实实际代码归属。
        </span>
        <HelpTip title="项目规则如何匹配">
          精确匹配项目、产品或执行名称，也可以填写列表中的
          #编号。关键词同时匹配工单标题。冲突时需要你确认，规则不会决定源码归属。
        </HelpTip>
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
                label="启用规则"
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
                  id={"match-" + i}
                  aria-invalid={errorId === "match-" + i}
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
                  id={"name-" + i}
                  aria-invalid={errorId === "name-" + i}
                  aria-required="true"
                  className="field"
                  placeholder="推荐工作区"
                  value={r.name}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </div>
              <IconButton
                className="icon"
                title="移除规则"
                onClick={() => setRules(rules.filter((v) => v !== r))}
              >
                <Trash2 />
              </IconButton>
            </div>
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
                      id={"material-name-" + material.id}
                      aria-invalid={errorId === "material-name-" + material.id}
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
                      id={"material-variable-" + material.id}
                      aria-invalid={
                        errorId === "material-variable-" + material.id
                      }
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
                        id={"material-value-" + material.id}
                        aria-invalid={
                          errorId === "material-value-" + material.id
                        }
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
                        aria-label="选择本地文件"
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
              return toast.error(issue.message);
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
  const [rules, setRules] = useState(data.integration.rules);
  const [pending, setPending] = useState(false);
  // 账号和口令随连接页卸载。尚未保存的站点和规则保留到离开设置并明确放弃为止。
  const [server, setServer] = useState(data.integration.server);
  const [leaving, setLeaving] = useState<"back" | "zen">();
  const [accelerator, setAccelerator] = useState(data.globalSearch.accelerator);
  const [disableDrafts, setDisableDrafts] = useState(false);
  const acceleratorError = validateAccelerator(accelerator);
  const dirtyRules =
    JSON.stringify(rules) !== JSON.stringify(data.integration.rules);
  const dirtyServer =
    data.integration.enabled && server.trim() !== data.integration.server;
  const leave = (target: "back" | "zen") => {
    if (dirtyRules || dirtyServer) setLeaving(target);
    else if (target === "zen") props.open();
    else back();
  };
  return (
    <div className="shell settings">
      <Sidebar
        back={{
          label: "返回",
          icon: ArrowLeft,
          disabled: pending || busy,
          onClick: () => leave("back"),
        }}
        actions={(Object.keys(tabs) as Tab[]).map((t) => ({
          label: t,
          icon: tabs[t],
          onClick: () => change(t),
          active: t === tab,
          disabled: pending || busy,
          dot: t === "关于" && updates.release?.newer,
        }))}
        footer={<div className="version">Agent Tips v{version}</div>}
      />
      {leaving && (
        <Modal title="设置尚未保存" close={() => setLeaving(undefined)}>
          <p className="muted mb-4">
            离开后将放弃对
            {[dirtyServer ? "禅道地址" : "", dirtyRules ? "项目规则" : ""]
              .filter(Boolean)
              .join("和")}
            的编辑。
          </p>
          <div className="buttons">
            <button
              className="btn"
              data-initial-focus
              onClick={() => {
                change(dirtyServer ? "禅道连接" : "项目规则");
                setLeaving(undefined);
              }}
            >
              继续编辑
            </button>
            <button
              className="btn danger"
              onClick={leaving === "zen" ? props.open : back}
            >
              {leaving === "zen" ? "放弃并查看待办" : "放弃并返回"}
            </button>
          </div>
        </Modal>
      )}
      {disableDrafts && (
        <Modal title="关闭草稿持久化？" close={() => setDisableDrafts(false)}>
          <p className="muted mb-4">
            将从本机数据库清除 {props.drafts.length}{" "}
            份已暂存草稿。当前工作台内容只保留到本次应用会话结束。提示词、禅道待办缓存和复制历史不受影响。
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
                props.saveDrafts(false, []);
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
                <div className="setting-row">
                  展开或收起侧栏 <kbd className="ml-auto">Ctrl + \</kbd>
                </div>
                <div className="setting-row">
                  保存组合 <kbd className="ml-auto">Ctrl + S</kbd>
                </div>
                <div className="setting-row">
                  统一搜索 <kbd className="ml-auto">Ctrl + K</kbd>
                </div>
                <div className="setting-stack">
                  <div className="setting-row">
                    <div className="grow">
                      <label htmlFor="pref-global">
                        <strong>桌面全局搜索</strong>
                      </label>
                      <p className="muted">
                        只在桌面端注册。触发后显示统一搜索，不会读取剪贴板或向其他应用粘贴。
                      </p>
                    </div>
                    <Switch
                      id="pref-global"
                      label="启用桌面全局搜索"
                      checked={data.globalSearch.enabled}
                      disabled={
                        busy ||
                        (!data.globalSearch.enabled && !!acceleratorError)
                      }
                      onChange={(enabled) =>
                        save(
                          {
                            ...data,
                            globalSearch: {
                              enabled,
                              accelerator: acceleratorError
                                ? data.globalSearch.accelerator
                                : accelerator.trim(),
                            },
                          },
                          // 保存偏好不代表系统已注册成功。启用结果由下方实时状态反馈。
                          enabled
                            ? undefined
                            : () => toast.success("已关闭全局快捷键"),
                        )
                      }
                    />
                  </div>
                  <div className="flex gap-2 items-center">
                    <div className="grow min-w-0">
                      <FieldLabel
                        htmlFor="global-search-shortcut"
                        required
                        className="field-name field-label-block"
                      >
                        唤起快捷键
                      </FieldLabel>
                      <input
                        id="global-search-shortcut"
                        aria-required="true"
                        className="field w-full"
                        value={accelerator}
                        onChange={(event) => setAccelerator(event.target.value)}
                        placeholder="CommandOrControl+Shift+Space"
                        aria-invalid={!!acceleratorError}
                      />
                    </div>
                    <button
                      className="btn self-end"
                      disabled={
                        busy ||
                        !!acceleratorError ||
                        accelerator.trim() === data.globalSearch.accelerator
                      }
                      onClick={() =>
                        save(
                          {
                            ...data,
                            globalSearch: {
                              enabled: data.globalSearch.enabled,
                              accelerator: acceleratorError
                                ? data.globalSearch.accelerator
                                : accelerator.trim(),
                            },
                          },
                          data.globalSearch.enabled
                            ? undefined
                            : () => toast.success("已保存快捷键"),
                        )
                      }
                    >
                      保存
                    </button>
                  </div>
                  <p
                    className={
                      acceleratorError || props.shortcutStatus === "failed"
                        ? "danger text-caption"
                        : "muted text-caption"
                    }
                    role="status"
                  >
                    {acceleratorError ||
                      (props.shortcutStatus === "registering"
                        ? "正在注册快捷键…"
                        : props.shortcutStatus === "active"
                          ? "快捷键已注册"
                          : props.shortcutStatus === "failed"
                            ? "注册失败或被其他程序占用，仍可使用应用内搜索按钮"
                            : props.shortcutStatus === "unavailable"
                              ? "当前浏览器调试环境不支持系统全局快捷键，应用内搜索仍可使用"
                              : "已关闭，可随时启用。格式示例 · CommandOrControl+Shift+Space")}
                  </p>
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
            {tab === "数据" && (
              <>
                <section className="settings-card">
                  <div className="setting-row">
                    <div className="grow">
                      <strong>提示词及组合分享</strong>
                      <p className="muted">
                        分享模板、组合关系和快捷追问，不包含工作台草稿、禅道账号或复制历史。
                      </p>
                    </div>
                    <HelpTip title="分享与备份的区别">
                      分享只包含你选择的提示词及组合依赖，适合发给同事。个人备份用于迁移本机资料，范围更广且可能是明文文件。
                    </HelpTip>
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
                      <strong>个人数据备份与恢复</strong>
                      <p className="muted">
                        备份提示词、组合、快捷追问、项目规则及偏好。恢复前会创建当前数据的安全副本。
                      </p>
                    </div>
                    <HelpTip title="恢复会替换什么">
                      恢复将替换备份实际包含的提示词、组合、追问、规则和偏好。默认未备份的本机复制历史会保留，禅道凭据和服务器配置不会迁移。
                    </HelpTip>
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
                    <label htmlFor="pref-drafts">
                      <strong>工作台草稿暂存</strong>
                    </label>
                    <p className="muted">
                      {data.persistDrafts
                        ? `已启用本机保存 · ${props.drafts.length} 份暂存草稿`
                        : "已关闭持久化，只保存在当前应用会话。启用后，工单链接、变量和本机路径会写入本机数据库。"}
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
                  草稿不会加入分享文件或个人备份。工作台顶部「草稿」入口可命名、切换和删除，最多保留
                  8 份。
                </p>
              </section>
            )}
            {tab === "数据" && (
              <section className="settings-card">
                <div className="setting-row">
                  <div className="grow">
                    <label htmlFor="pref-history">
                      <strong>保留复制历史</strong>
                    </label>
                    <p className="muted">
                      本机最多保留 {historyLimit}{" "}
                      条完整正文，包含链接和填写内容。片段排序参考历史中的使用次数，关闭后停止新增。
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
            {tab === "禅道连接" && (
              <Connection
                {...props}
                open={() => leave("zen")}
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
