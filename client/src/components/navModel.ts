// D161：侧栏资产组默认折叠，只展示 2–3 个高频入口 + 当前所在项；展开后全部可达
export const FREQUENT_ASSET_LABELS = new Set(['工作台（设定/世界/角色）', '写法引擎', '知识库'])

export function filterAssetItems<T extends { label: string; to: string }>(
  items: T[],
  expanded: boolean,
  pathname: string
): T[] {
  if (expanded) return items
  return items.filter(
    (it) => FREQUENT_ASSET_LABELS.has(it.label) || pathname === it.to || pathname.startsWith(it.to + '/')
  )
}
