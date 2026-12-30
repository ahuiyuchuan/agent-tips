/**
 * 在线列表及详情共用同一套操作约定。选择范围按当前编辑组计算，保存本地始终针对整个目录项。
 * @author ahui
 */
import type { OnlineLibrary } from "../../hooks/useOnlinePrompts";
import type {
  OnlineItem,
  OnlinePrompt,
  OnlineStatus,
} from "../../lib/online/catalog";
import type { PreviewSourceSegment } from "../../lib/prompts";

/** 仅在本地写入成功后通知仍打开的详情，查看动作绑定实际提交的本地 ID。 */
export type DetailSaved = (message: string, view?: () => void) => void;

/** 确认时复查完整条目与有序依赖，试填窗口仍以主动使用时的当前版本为准。 */
export interface OnlineSelection {
  owner: OnlineItem;
  /** 只有真正使用成功时才关闭试填窗口，工作台校验失败和取消确认仍可返回修改。 */
  applied?: () => void;
  /** 已取消成员独有的非空字段仅供提示，不传值也不合并进工作台。 */
  hidden?: string[];
  /** 尚在试填且选中项和输入均未改变。列表直接应用时没有此限制。 */
  matches?: () => boolean;
}

/** 列表和详情共用的操作，复制及持久化都交回工作台已有的确认、锁定与历史逻辑。 */
export interface OnlineActions {
  online: OnlineLibrary;
  /** 只在最上层可见列表或详情中展示，重试只补写历史。 */
  copyFeedback?: React.ReactNode;
  /** 混合工单下使用实际选中的编辑组，不能由列表自行推断作用范围。 */
  scope?: string;
  hasMain?: boolean;
  onCheckUpdate?: () => void;
  viewLocal?: (item: OnlineItem) => void;
  status: (item: OnlineItem) => OnlineStatus;
  save: (item: OnlineItem, saved?: DetailSaved) => void;
  useItems: (
    items: OnlinePrompt[],
    append: boolean,
    values: Record<string, string> | undefined,
    selection: OnlineSelection,
  ) => void;
  /** 原文直接复制，生成结果须在实际派发前比对输入并复用工作台的冲突确认。 */
  copy: (
    name: string,
    text: string,
    done?: () => void,
    result?: {
      conflict: boolean;
      matches: () => boolean;
      segments: PreviewSourceSegment[];
    },
  ) => void;
  busy: boolean;
}

/**
 * @param count 实际参与本次操作的成员数，来自有序选择，不取整套目录的总数。
 * @param combo 当前查看的是组合或单条提示词。
 * @param scope 工作台或混合工单中正在编辑的分组。
 * @param hasMain 当前组已有主模板时，追加保留主项；空白组由第一项成为主项。
 * @param unavailable 本动作实际不可用的原因，优先于普通提示。
 * @returns 供原按钮的悬停说明、读屏描述共同使用的文案，不带入用户试填值。
 */
export function onlineUsage(
  count: number,
  combo: boolean,
  scope = "工作台",
  hasMain = true,
  unavailable = "",
) {
  if (unavailable) return { use: unavailable, append: unavailable };
  const prefix = combo ? `所选 ${count} 项，` : "";
  if (!hasMain) {
    const apply =
      prefix +
      (count === 1
        ? `设为${scope}主提示词`
        : `首项设为${scope}主提示词，其余按目录顺序追加`);
    return { use: apply, append: apply };
  }
  return {
    use:
      prefix +
      (count === 1
        ? `更换${scope}主提示词，保留其他片段`
        : `按目录顺序替换${scope}的主提示词和附加片段`),
    append:
      prefix + `保留当前内容，追加到${scope === "工作台" ? "组合" : scope}末尾`,
  };
}
