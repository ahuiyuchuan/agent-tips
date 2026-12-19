/**
 * 前台仅识别两次完整、独立的 Shift 轻按，不阻止默认输入或系统组合键。
 * 时间阈值与桌面后台监听保持一致，失焦或切换输入上下文后不承接上一次轻按。
 * @author ahui
 */

/**
 * 每个窗口独立维护手势，只保存 Shift 的位置和时间，不保存其它按键。
 * @returns handle 在第二次松键时返回是否应唤起搜索，reset 放弃未完成手势且保留连按冷却。
 */
export function doubleShift() {
  let held: { key: string; start: number } | undefined;
  let previous: number | undefined;
  let cooldown = 0;
  const reset = () => {
    held = undefined;
    previous = undefined;
  };
  return {
    reset,
    handle(event: KeyboardEvent, now = performance.now()) {
      if (
        event.key !== "Shift" ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.defaultPrevented ||
        now < cooldown
      ) {
        reset();
        return false;
      }
      const key = event.code || String(event.location);
      if (event.type === "keydown") {
        if (held) reset();
        else held = { key, start: now };
        return false;
      }
      if (
        event.type !== "keyup" ||
        !held ||
        key !== held.key ||
        now - held.start > 250
      ) {
        reset();
        return false;
      }
      held = undefined;
      if (previous !== undefined && now - previous <= 400) {
        previous = undefined;
        cooldown = now + 500;
        return true;
      }
      previous = now;
      return false;
    },
  };
}
