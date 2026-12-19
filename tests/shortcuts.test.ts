// @vitest-environment jsdom
/**
 * 只使用模拟时间和键盘事件验证前台手势。后台由 Windows 服务独立判定。
 * @author ahui
 */
import { describe, expect, it } from "vitest";
import { doubleShift } from "../src/lib/shortcuts";
import { librarySchema } from "../src/lib/prompts";
import { defaults } from "../src/data/defaults";

function keyboard() {
  const { handle, reset } = doubleShift();
  const key = (
    time: number,
    type: "keydown" | "keyup",
    opts: KeyboardEventInit = {},
  ) =>
    handle(
      new KeyboardEvent(type, { key: "Shift", code: "ShiftLeft", ...opts }),
      time,
    );
  const tap = (time: number, hold = 40, code = "ShiftLeft") => {
    key(time - hold, "keydown", { code });
    return key(time, "keyup", { code });
  };
  return { key, tap, reset };
}

describe("双击 Shift", () => {
  it("旧偏好只继承桌面开关，不启用旧快捷键", () => {
    expect(
      librarySchema.parse({
        ...defaults,
        globalSearch: { enabled: false, accelerator: "Alt+Space" },
      }).globalSearch,
    ).toEqual({ enabled: false });
    expect(
      librarySchema.parse({ ...defaults, globalSearch: undefined })
        .globalSearch,
    ).toEqual({ enabled: true });
  });
  it("松开第二次才触发，允许左右交替以及边界时间，抑制连按", () => {
    const { tap } = keyboard();
    expect(tap(250, 250)).toBe(false);
    expect(tap(650, 250, "ShiftRight")).toBe(true);
    expect(tap(750)).toBe(false);
    expect(tap(800)).toBe(false);
    expect(tap(1500)).toBe(false);
    expect(tap(1560)).toBe(true);
  });
  it("超时可重新计数，长按、失焦、左右同时按均打断手势", () => {
    const { tap, reset, key } = keyboard();
    expect(tap(100)).toBe(false);
    expect(tap(501)).toBe(false);
    expect(tap(780, 251)).toBe(false);
    expect(tap(850)).toBe(false);
    reset();
    expect(tap(900)).toBe(false);
    key(910, "keydown");
    key(915, "keydown", { code: "ShiftRight" });
    expect(key(920, "keyup")).toBe(false);
    expect(tap(1000)).toBe(false);
  });
  it.each([
    { key: "Enter" },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { repeat: true },
    { isComposing: true },
  ])("组合、重复或正在输入时不计入手势 %j", (options) => {
    const { tap, key } = keyboard();
    expect(tap(50)).toBe(false);
    key(60, "keydown", options);
    expect(key(90, "keyup")).toBe(false);
    expect(tap(150)).toBe(false);
  });
});
