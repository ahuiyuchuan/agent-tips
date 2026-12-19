/**
 * 有序列表按稳定标识重排。拖拽目标可能在快速增删后失效，因此先校验两端索引，
 * 再生成副本；无效目标不会改变原数组，也不会让主项或相邻业务列表被误改。
 * @author ahui
 */

/**
 * 将一个条目移动到另一个条目的当前位置。
 * @param items 当前有序条目，调用方数组不会被修改。
 * @param fromId 被拖动条目的稳定标识。
 * @param toId 放置目标条目的稳定标识。
 * @returns 有效时返回重排副本；目标缺失或相同时返回原顺序副本。
 */
export function reorderById<T extends { id: string }>(
  items: readonly T[],
  fromId: string,
  toId: string,
): T[] {
  const from = items.findIndex((item) => item.id === fromId);
  const to = items.findIndex((item) => item.id === toId);
  const next = [...items];
  if (from < 0 || to < 0 || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * 对提示词 ID 列表进行安全重排，供工作台和弹窗使用相同的拖拽边界规则。
 * @param ids 当前顺序，不会被修改。
 * @param fromId 被移动的提示词标识。
 * @param toId 放置目标提示词标识。
 * @returns 重排后的新数组；越界或失效标识会保持原顺序。
 */
export function reorderIds(
  ids: readonly string[],
  fromId: string,
  toId: string,
): string[] {
  return reorderById(
    ids.map((id) => ({ id })),
    fromId,
    toId,
  ).map(({ id }) => id);
}
