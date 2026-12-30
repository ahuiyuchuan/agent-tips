/** @author ahui 桌面根字号为 13px。明确使用逻辑像素，避免按 16px 基准的 rem 再缩小一次。 */
const spacing = {
  1: "4px",
  2: "8px",
  3: "12px",
  4: "16px",
  5: "20px",
  8: "32px",
  12: "48px",
  32: "128px",
  36: "144px",
  40: "160px",
  48: "192px",
  52: "208px",
};
/**
 * Tailwind 的间距刻度同时也会作为 width、height 及 max-height 的取值来源。
 * 留白按 4px 刻度显式配置，而尺寸工具类继续使用原有 rem 映射，避免
 * 修正 padding/gap 时连带扩大工作台编辑区、列表和弹窗的可视尺寸。
 */
const sizing = Object.fromEntries(
  Object.keys(spacing).map((key) => [key, `${Number(key) / 4}rem`]),
);
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // 桌面根字号为 13px，留白使用设计刻度的逻辑像素，避免 rem 缩放。
      spacing,
      width: sizing,
      height: sizing,
      minWidth: sizing,
      minHeight: sizing,
      maxWidth: sizing,
      maxHeight: sizing,
      fontSize: {
        caption: ["var(--fs-caption)", "18px"],
        badge: ["var(--fs-badge)", "16px"],
        section: ["var(--fs-section)", "var(--lh-section)"],
        title: ["var(--fs-title)", "var(--lh-title)"],
      },
    },
  },
};
