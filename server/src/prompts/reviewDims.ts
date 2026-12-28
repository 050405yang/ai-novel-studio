// 战役三（D169）：8 维审读底本定义（底本全文在 prompt_asset：review_full + review_dim_*，全部自写）
export const REVIEW_DIMENSIONS = [
  { key: 'consistency', label: '一致性', promptTask: 'review_dim_consistency' },
  { key: 'characters', label: '人物（言行/动机/弧线）', promptTask: 'review_dim_characters' },
  { key: 'plot_structure', label: '情节与结构（钩子/节奏/冲突）', promptTask: 'review_dim_plot_structure' },
  { key: 'worldbuilding', label: '设定与世界观', promptTask: 'review_dim_worldbuilding' },
  { key: 'foreshadow', label: '伏笔与回收', promptTask: 'review_dim_foreshadow' },
  { key: 'timeline_facts', label: '时间线与事实', promptTask: 'review_dim_timeline_facts' },
  { key: 'style_anti_ai', label: '文风与去 AI 味', promptTask: 'review_dim_style_anti_ai' },
  { key: 'platform_readability', label: '平台与可读性', promptTask: 'review_dim_platform_readability' }
] as const
export const REVIEW_DIMENSION_KEYS = REVIEW_DIMENSIONS.map((d) => d.key)
export type ReviewDimensionKey = (typeof REVIEW_DIMENSION_KEYS)[number]

export const REVIEW_FULL_TASK = 'review_full'
