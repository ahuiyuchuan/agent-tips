/**
 * 行内动作和排序播报共用同一份短名称。不把稳定标识、正文、路径或工单链接放入读屏名称。
 * @author ahui
 */

/**
 * @param rows 当前实际展示顺序，已经完成排序与筛选。
 * @returns 只在可见名称相同时补充列表位置的取名函数。序号只供辨认，后续操作仍由原对象及其业务 ID 决定。
 */
export function rowLabels<T extends { name: string }>(rows: readonly T[]) {
  const counts = new Map<string, number>();
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1);
  const repeated = new Map<T, string>();
  rows.forEach((row, index) => {
    if ((counts.get(row.name) ?? 0) > 1)
      repeated.set(row, `${row.name} · 第 ${index + 1} 项`);
  });
  return (row: T) => repeated.get(row) ?? row.name;
}
