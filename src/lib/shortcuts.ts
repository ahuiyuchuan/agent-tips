/**
 * 仅接受桌面全局快捷键插件可解析的修饰键与单一按键，并避开本应用常用及系统级组合。
 * @author ahui
 */
// Windows 上 CommandOrControl 与 Ctrl 指向同一个键。仅归一化校验值，保留用户配置原文。
const aliases = new Map([
  ["commandorcontrol", "control"],
  ["cmdorctrl", "control"],
  ["ctrl", "control"],
  ["option", "alt"],
]);
const modifiers = new Set(["control", "shift", "alt", "super"]);
// 修饰键按字母序排列，与输入顺序无关。
const reserved = new Set([
  "control+k",
  "control+enter",
  "control+backslash",
  "alt+1",
  "alt+2",
  "alt+f4",
  "alt+control+delete",
  "control+q",
]);

/**
 * 验证一个便于输入的 Tauri 全局快捷键。系统占用情况由桌面注册 API 最终判定。
 * @param value 用户输入的修饰键和按键，以加号分隔。
 * @returns 错误提示或空字符串。
 */
export function validateAccelerator(value: string) {
  const parts = value.split("+").map((part) => part.trim().toLowerCase());
  if (parts.length < 2 || parts.length > 4)
    return "请输入至少一个修饰键和一个按键，例如 CommandOrControl+Shift+Space";
  const keys = parts.map((part) => aliases.get(part) ?? part);
  if (
    modifiers.has(keys[keys.length - 1]) ||
    !keys.slice(0, -1).every((part) => modifiers.has(part))
  )
    return "快捷键格式无效，请将受支持的修饰键放在按键前面";
  if (new Set(keys.slice(0, -1)).size !== keys.length - 1)
    return "请勿重复输入修饰键";
  const key = parts[parts.length - 1];
  if (
    !/^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|space|escape|tab|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|enter|comma|period|slash|backslash|bracketleft|bracketright|minus|equal)$/i.test(
      key,
    )
  )
    return "该按键格式不受支持，请使用字母、数字、功能键或常用编辑键";
  const normalized = [...keys.slice(0, -1).sort(), key].join("+");
  if (reserved.has(normalized))
    return "该快捷键与应用内操作或系统常用操作冲突，请换一个组合";
  if (
    ["c", "v", "x", "a", "z", "y", "f", "s", "w", "t", "n", "p"].includes(
      key,
    ) &&
    keys.includes("control") &&
    !keys.includes("shift")
  )
    return "该快捷键可能覆盖常用编辑或窗口操作，请选择不冲突的组合";
  return "";
}
