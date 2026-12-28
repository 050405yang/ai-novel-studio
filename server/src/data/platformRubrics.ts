// 战役十 A7-2（D179）：平台 rubric 表驱动数据（四平台五指标阈值表；纯数据、零依赖）
// 机制参考：general-novel-skill references/craft/corpus-baseline.md:172-197,209-240,400-404（MIT）
// 与 fanqie-novel-skills skills/fanqie-review/scripts/fanqie-lint.mjs:162-165（MIT）；仅参考量级与结构，未复制代码。
// 平台 key 复用基线 server/src/data/platformProfiles.ts:5 的 PlatformKey；qimao 为 rubric 专用扩展 key（基线无此平台）。

export type RubricSeverity = 'block' | 'warn' | 'info'
export type RubricVerdict = 'APPROVE' | 'CONCERNS' | 'REJECT'

export type RubricMetricKey =
  | 'chapterWords'
  | 'avgParagraphLength'
  | 'longSentenceRatio'
  | 'endingHookRate'
  | 'payoffDensity'

export const PLATFORM_RUBRIC_NOTICE =
  '经验基线、非官方：数值来自公开网文调研与本项目自查口径，仅作创作提示，不是平台官方规则；正式投稿前请按平台后台最新要求核对。'

export const PLATFORM_RUBRIC_KEYS = ['fanqie', 'qidian', 'jinjiang', 'qimao'] as const
export type RubricPlatformKey = (typeof PLATFORM_RUBRIC_KEYS)[number]

export const RUBRIC_METRIC_KEYS: RubricMetricKey[] = [
  'chapterWords',
  'avgParagraphLength',
  'longSentenceRatio',
  'endingHookRate',
  'payoffDensity'
]

export interface RubricMetricRule {
  key: RubricMetricKey
  label: string
  unit: string
  min: number | null
  max: number | null
  tolerance: number
  consecutive: number
  severity: RubricSeverity
  /** 观测窗口章数；仅 endingHookRate 使用，其它为 1 */
  window: number
  /** derived = 可由正文直接算出；input = 需要外部提供（钩子判定/爽点计数） */
  computable: 'derived' | 'input'
  /** 口径说明 */
  note: string
}

export interface PlatformRubric {
  key: RubricPlatformKey
  name: string
  status: 'reference'
  notice: string
  metrics: Record<RubricMetricKey, RubricMetricRule>
}

const rule = (
  key: RubricMetricKey,
  label: string,
  unit: string,
  bounds: { min?: number; max?: number },
  tolerance: number,
  consecutive: number,
  severity: RubricSeverity,
  computable: 'derived' | 'input',
  note: string,
  window = 1
): RubricMetricRule => ({
  key,
  label,
  unit,
  min: bounds.min ?? null,
  max: bounds.max ?? null,
  tolerance,
  consecutive,
  severity,
  window,
  computable,
  note
})

export const LONG_SENTENCE_CHARS = 50

function profile(
  key: RubricPlatformKey,
  name: string,
  metrics: Record<RubricMetricKey, RubricMetricRule>
): PlatformRubric {
  return { key, name, status: 'reference', notice: PLATFORM_RUBRIC_NOTICE, metrics }
}

// 番茄：基线章长 platformProfiles.ts:82，均段/长句参考 corpus-baseline.md:168-170 与 fanqie-lint.mjs:162-165，
// 钩子率取 goldenThree.ts:26 的 hookRateMin=0.67，爽点密度取 corpus-baseline.md:230。
const FANQIE: PlatformRubric = profile('fanqie', '番茄小说', {
  chapterWords: rule(
    'chapterWords', '章字数', '字', { min: 1800, max: 2600 }, 200, 2, 'warn', 'derived',
    '汉字数；基线排纲刻度 1800–2600，容差 ±200 来自 corpus-baseline.md:180'
  ),
  avgParagraphLength: rule(
    'avgParagraphLength', '平均段长', '字/段', { min: 18, max: 45 }, 5, 3, 'info', 'derived',
    '非空段汉字均值；竖屏短段 28–42 为舒适区，>52 密段、<18 碎段（corpus-baseline.md:168-170）'
  ),
  longSentenceRatio: rule(
    'longSentenceRatio', '超长句占比', '比例', { max: 0.15 }, 0.05, 3, 'info', 'derived',
    `超过 ${LONG_SENTENCE_CHARS} 字的句子占比；参考 fanqie-lint.mjs T06/T07（50 字句、连续 3 长句），占比阈值本项目自定`
  ),
  endingHookRate: rule(
    'endingHookRate', '章尾钩子率', '比例', { min: 0.67 }, 0.05, 2, 'warn', 'input',
    '3 章滑动窗口内有可归类章尾钩子的章占比；阈值取 goldenThree.ts:26 hookRateMin=0.67，钩子判定需外部提供',
    3
  ),
  payoffDensity: rule(
    'payoffDensity', '爽点密度', '个/千字', { min: 1 }, 0.2, 2, 'warn', 'input',
    '每千字读者满足节点数；番茄每 800–1000 字 1 个（corpus-baseline.md:230），需要外部计数或人工标注'
  )
})

// 起点：基线 platformProfiles.ts:108 [2400,3600]；均段上限 60 来自 corpus-baseline.md:168「传统长篇中位上限 40–60」；
// 爽点密度 1/1000–1500 字（corpus-baseline.md:231）；起点允许慢热（library.ts:501），钩子率门槛低于番茄。
const QIDIAN: PlatformRubric = profile('qidian', '起点中文网', {
  chapterWords: rule(
    'chapterWords', '章字数', '字', { min: 2400, max: 3600 }, 200, 2, 'warn', 'derived',
    '汉字数；基线排纲刻度 2400–3600，容差 ±200'
  ),
  avgParagraphLength: rule(
    'avgParagraphLength', '平均段长', '字/段', { min: 18, max: 60 }, 5, 3, 'info', 'derived',
    '非空段汉字均值；传统长篇中位上限 40–60（corpus-baseline.md:168）'
  ),
  longSentenceRatio: rule(
    'longSentenceRatio', '超长句占比', '比例', { max: 0.2 }, 0.05, 3, 'info', 'derived',
    `超过 ${LONG_SENTENCE_CHARS} 字的句子占比；付费长篇允许少量长句，阈值本项目自定`
  ),
  endingHookRate: rule(
    'endingHookRate', '章尾钩子率', '比例', { min: 0.5 }, 0.05, 2, 'warn', 'input',
    '3 章滑动窗口内有可归类章尾钩子的章占比；起点可慢热（library.ts:501），门槛较番茄放宽',
    3
  ),
  payoffDensity: rule(
    'payoffDensity', '爽点密度', '个/千字', { min: 0.7 }, 0.15, 2, 'warn', 'input',
    '每千字读者满足节点数；起点每 1000–1500 字 1 个（corpus-baseline.md:231）'
  )
})

// 晋江：基线 platformProfiles.ts:134 [2600,3800]；均段上限 60；情绪点同爽点（corpus-baseline.md:232）。
const JINJIANG: PlatformRubric = profile('jinjiang', '晋江文学城', {
  chapterWords: rule(
    'chapterWords', '章字数', '字', { min: 2600, max: 3800 }, 300, 2, 'warn', 'derived',
    '汉字数；基线排纲刻度 2600–3800，容差参考 corpus-baseline.md:182 的 ±500 量级收紧到 ±300'
  ),
  avgParagraphLength: rule(
    'avgParagraphLength', '平均段长', '字/段', { min: 20, max: 60 }, 5, 3, 'info', 'derived',
    '非空段汉字均值；女频传统长段，下限 20 略高于免费平台'
  ),
  longSentenceRatio: rule(
    'longSentenceRatio', '超长句占比', '比例', { max: 0.2 }, 0.05, 3, 'info', 'derived',
    `超过 ${LONG_SENTENCE_CHARS} 字的句子占比；晋江重文采，阈值较番茄放宽`
  ),
  endingHookRate: rule(
    'endingHookRate', '章尾钩子率', '比例', { min: 0.5 }, 0.05, 2, 'warn', 'input',
    '3 章滑动窗口内有可归类章尾钩子的章占比；女频长章钩子要求较免费平台宽松',
    3
  ),
  payoffDensity: rule(
    'payoffDensity', '情绪点密度', '个/千字', { min: 0.7 }, 0.15, 2, 'warn', 'input',
    '每千字情绪点/爽点数；晋江每 1000–1500 字 1 个（corpus-baseline.md:232）'
  )
})

// 七猫：基线 PlatformKey 无此平台（platformProfiles.ts:5,173），rubric 专用扩展 key；无直接基准表，
// 按免费派系（platform-guide.md:45「大盘体量仅次于番茄的免费阅读平台」）与「章节短平快」量级外推。
const QIMAO: PlatformRubric = profile('qimao', '七猫免费小说', {
  chapterWords: rule(
    'chapterWords', '章字数', '字', { min: 1500, max: 2500 }, 200, 2, 'warn', 'derived',
    '汉字数；免费短章路线，按番茄量级外推（无直接基准）'
  ),
  avgParagraphLength: rule(
    'avgParagraphLength', '平均段长', '字/段', { min: 18, max: 45 }, 5, 3, 'info', 'derived',
    '非空段汉字均值；同番茄竖屏短段区间'
  ),
  longSentenceRatio: rule(
    'longSentenceRatio', '超长句占比', '比例', { max: 0.15 }, 0.05, 3, 'info', 'derived',
    `超过 ${LONG_SENTENCE_CHARS} 字的句子占比；免费平台按番茄同档`
  ),
  endingHookRate: rule(
    'endingHookRate', '章尾钩子率', '比例', { min: 0.67 }, 0.05, 2, 'warn', 'input',
    '3 章滑动窗口内有可归类章尾钩子的章占比；免费平台按番茄同档',
    3
  ),
  payoffDensity: rule(
    'payoffDensity', '爽点密度', '个/千字', { min: 1 }, 0.2, 2, 'warn', 'input',
    '每千字读者满足节点数；免费下沉市场按番茄同档外推'
  )
})

export const PLATFORM_RUBRICS: Record<RubricPlatformKey, PlatformRubric> = {
  fanqie: FANQIE,
  qidian: QIDIAN,
  jinjiang: JINJIANG,
  qimao: QIMAO
}

export interface RubricChapterMetrics {
  chapterWords?: number
  avgParagraphLength?: number
  longSentenceRatio?: number
  endingHookRate?: number
  endingHook?: number | boolean
  payoffDensity?: number
  payoffCount?: number
}

export interface RubricChapterInput {
  chapterNo?: number
  title?: string
  content?: string
  metrics?: RubricChapterMetrics
}

export interface PlatformRubricInput {
  platform?: string
  chapters?: RubricChapterInput[]
}

export interface PlatformRubricOptions {
  overrides?: Partial<Record<RubricMetricKey, Partial<RubricMetricRule>>>
  rubricSet?: Record<string, PlatformRubric>
}

export interface RubricFinding {
  module: 'platform_readability'
  code: string
  metric: RubricMetricKey
  chapterNo: number
  value: number
  direction: 'low' | 'high'
  rawBound: number
  tolerance: number
  bound: number
  excess: number
  severity: RubricSeverity
  consecutive: number
  streakStartChapterNo: number
  message: string
  fixHint: string
}

export interface RubricMetricStat {
  evaluated: number
  missing: number
  maxStreak: number
  triggered: number
}

export interface PlatformRubricResult {
  platform: string
  platformName: string
  known: boolean
  notice: string
  rubric: PlatformRubric | null
  findings: RubricFinding[]
  counts: { block: number; warn: number; info: number; blocking: number }
  verdict: RubricVerdict
  evaluatedChapters: number
  stats: Record<RubricMetricKey, RubricMetricStat>
}
