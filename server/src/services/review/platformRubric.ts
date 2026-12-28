// 战役十 A7-2（D179）：平台 rubric 表驱动规则引擎（纯函数、零 DB、零路由、零模型）
// 机制参考：general-novel-skill references/craft/corpus-baseline.md:172-197,209-240,400-404（MIT）
// 与 fanqie-novel-skills skills/fanqie-review/scripts/fanqie-lint.mjs:162-165（MIT）；仅参考量级与结构，未复制代码。
// 平台 key 复用基线 server/src/data/platformProfiles.ts:5 的 PlatformKey；qimao 为 rubric 专用扩展 key（基线无此平台）。
import {
  LONG_SENTENCE_CHARS,
  PLATFORM_RUBRIC_KEYS,
  PLATFORM_RUBRIC_NOTICE,
  PLATFORM_RUBRICS,
  RUBRIC_METRIC_KEYS,
  type PlatformRubric,
  type PlatformRubricInput,
  type PlatformRubricOptions,
  type PlatformRubricResult,
  type RubricChapterInput,
  type RubricChapterMetrics,
  type RubricFinding,
  type RubricMetricKey,
  type RubricMetricRule,
  type RubricMetricStat,
  type RubricSeverity,
  type RubricVerdict
} from "../../data/platformRubrics"

export * from "../../data/platformRubrics"

const SEV_RANK: Record<RubricSeverity, number> = { info: 0, warn: 1, block: 2 }

function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function hanCount(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}

function nonEmptyParagraphs(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function sentencesOf(content: string): string[] {
  return content
    .split(/[。！？!?…]+|\r?\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function avgParagraphLengthOf(content: string): number | null {
  const paras = nonEmptyParagraphs(content)
  if (!paras.length) return null
  const total = paras.reduce((sum, p) => sum + hanCount(p), 0)
  return total / paras.length
}

function longSentenceRatioOf(content: string): number | null {
  const ss = sentencesOf(content)
  if (!ss.length) return null
  const long = ss.filter((s) => hanCount(s) > LONG_SENTENCE_CHARS).length
  return long / ss.length
}

function sanitizeRule(base: RubricMetricRule, over: Partial<RubricMetricRule> | undefined): RubricMetricRule {
  if (!over || typeof over !== 'object') return base
  const min = 'min' in over ? num(over.min) : base.min
  const max = 'max' in over ? num(over.max) : base.max
  const tol = num(over.tolerance)
  const cons = num(over.consecutive)
  const win = num(over.window)
  const sev = over.severity && ['block', 'warn', 'info'].includes(String(over.severity))
    ? (over.severity as RubricSeverity)
    : base.severity
  return {
    ...base,
    ...over,
    key: base.key,
    min,
    max,
    tolerance: tol !== null && tol >= 0 ? tol : base.tolerance,
    consecutive: cons !== null && cons >= 1 ? Math.floor(cons) : base.consecutive,
    window: win !== null && win >= 1 ? Math.floor(win) : base.window,
    severity: sev,
    computable: base.computable
  }
}

function applyOverrides(
  rubric: PlatformRubric,
  overrides: PlatformRubricOptions['overrides']
): PlatformRubric {
  if (!overrides || typeof overrides !== 'object') return rubric
  const metrics = { ...rubric.metrics }
  for (const key of RUBRIC_METRIC_KEYS) {
    metrics[key] = sanitizeRule(rubric.metrics[key], overrides[key])
  }
  return { ...rubric, metrics }
}

function hookFlag(m: RubricChapterMetrics | undefined): number | null {
  if (!m || typeof m !== 'object') return null
  const v = m.endingHook
  if (typeof v === 'boolean') return v ? 1 : 0
  const n = num(v)
  return n === null ? null : n > 0 ? 1 : 0
}

function metricValue(
  key: RubricMetricKey,
  chapter: RubricChapterInput,
  content: string | null,
  hookFlags: Array<number | null>,
  idx: number,
  window: number
): number | null {
  const m = chapter.metrics && typeof chapter.metrics === 'object' ? chapter.metrics : {}
  if (key === 'chapterWords') {
    const explicit = num(m.chapterWords)
    if (explicit !== null) return explicit
    return content !== null ? hanCount(content) : null
  }
  if (key === 'avgParagraphLength') {
    const explicit = num(m.avgParagraphLength)
    if (explicit !== null) return explicit
    return content !== null ? avgParagraphLengthOf(content) : null
  }
  if (key === 'longSentenceRatio') {
    const explicit = num(m.longSentenceRatio)
    if (explicit !== null) return explicit
    return content !== null ? longSentenceRatioOf(content) : null
  }
  if (key === 'endingHookRate') {
    const explicit = num(m.endingHookRate)
    if (explicit !== null) return explicit
    if (hookFlags.length === 0) return null
    let hits = 0
    let count = 0
    for (let i = Math.max(0, idx - window + 1); i <= idx; i++) {
      const f = hookFlags[i]
      if (f === null) continue
      count += 1
      hits += f
    }
    return count >= window ? hits / count : null
  }
  // payoffDensity
  const explicitDensity = num(m.payoffDensity)
  if (explicitDensity !== null) return explicitDensity
  const count = num(m.payoffCount)
  if (count === null) return null
  const words = num(m.chapterWords) ?? (content !== null ? hanCount(content) : null)
  if (words === null || words <= 0) return null
  return (count / words) * 1000
}

function fixHintFor(key: RubricMetricKey, direction: 'low' | 'high'): string {
  const hints: Record<RubricMetricKey, [string, string]> = {
    chapterWords: ['补足本章内容至平台经验区间（补冲突、对话或结算），或拆章', '本章偏长，按镜头/场景断点拆成两章或压缩枝节'],
    avgParagraphLength: ['一段一意，拆长段或合并碎段至平台经验区间', '段落过密，按动作/对白/视线拆段'],
    longSentenceRatio: ['把超长句按动作、视线、情绪变化拆成短句', '长句偏多，拆短高潮与动作句'],
    endingHookRate: ['章尾补未完成动作、新信息或悬念，提高连续章钩子覆盖', '钩子偏密，留一两章自然收束，避免刻意悬念'],
    payoffDensity: ['补一个满足节点（打脸/揭晓/升级/关系推进），或压缩铺垫', '爽点偏密，留给下一章蓄势，避免读者疲劳']
  }
  return hints[key][direction === 'low' ? 0 : 1]
}

function emptyStats(): Record<RubricMetricKey, RubricMetricStat> {
  const out = {} as Record<RubricMetricKey, RubricMetricStat>
  for (const k of RUBRIC_METRIC_KEYS) out[k] = { evaluated: 0, missing: 0, maxStreak: 0, triggered: 0 }
  return out
}

function unknownResult(platform: string): PlatformRubricResult {
  return {
    platform,
    platformName: '',
    known: false,
    notice: `未知平台 key「${platform}」：未套用任何平台 rubric（可选 ${PLATFORM_RUBRIC_KEYS.join('/')}）。${PLATFORM_RUBRIC_NOTICE}`,
    rubric: null,
    findings: [],
    counts: { block: 0, warn: 0, info: 0, blocking: 0 },
    verdict: 'APPROVE',
    evaluatedChapters: 0,
    stats: emptyStats()
  }
}

export function getPlatformRubric(
  key: unknown,
  opts: { overrides?: PlatformRubricOptions['overrides']; rubricSet?: PlatformRubricOptions['rubricSet'] } = {}
): PlatformRubric | null {
  const k = typeof key === 'string' ? key.trim() : ''
  if (!k) return null
  const set = (opts.rubricSet && typeof opts.rubricSet === 'object' ? opts.rubricSet : PLATFORM_RUBRICS) as Record<string, PlatformRubric>
  const base = Object.prototype.hasOwnProperty.call(set, k) ? set[k] : null
  if (!base || !base.metrics) return null
  return applyOverrides(base, opts.overrides)
}

export function evaluatePlatformRubric(
  input: PlatformRubricInput | null | undefined,
  opts: PlatformRubricOptions = {}
): PlatformRubricResult {
  const platform = typeof input?.platform === 'string' ? input.platform.trim() : ''
  const rubric = getPlatformRubric(platform, opts)
  if (!rubric) return unknownResult(platform)

  const rawChapters = Array.isArray(input?.chapters) ? input!.chapters : []
  const chapters: Array<{ chapterNo: number; chapter: RubricChapterInput; content: string | null }> = []
  for (let i = 0; i < rawChapters.length; i++) {
    const c = rawChapters[i]
    if (!c || typeof c !== 'object') continue
    const n = num(c.chapterNo)
    chapters.push({
      chapterNo: n !== null && n >= 1 ? Math.floor(n) : i + 1,
      chapter: c,
      content: typeof c.content === 'string' ? c.content : null
    })
  }

  const hookFlags: Array<number | null> = chapters.map((c) => hookFlag(c.chapter.metrics))

  const findings: RubricFinding[] = []
  const stats = emptyStats()

  for (const key of RUBRIC_METRIC_KEYS) {
    const r = rubric.metrics[key]
    let streak = 0
    let streakStart = 0
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i]
      const value = metricValue(key, ch.chapter, ch.content, hookFlags, i, r.window)
      if (value === null) {
        stats[key].missing += 1
        streak = 0
        continue
      }
      stats[key].evaluated += 1
      let direction: 'low' | 'high' | null = null
      let rawBound = 0
      let bound = 0
      let excess = 0
      if (r.min !== null && value < r.min - r.tolerance) {
        direction = 'low'
        rawBound = r.min
        bound = r.min - r.tolerance
        excess = bound - value
      } else if (r.max !== null && value > r.max + r.tolerance) {
        direction = 'high'
        rawBound = r.max
        bound = r.max + r.tolerance
        excess = value - bound
      }
      if (!direction) {
        streak = 0
        continue
      }
      if (streak === 0) streakStart = ch.chapterNo
      streak += 1
      stats[key].maxStreak = Math.max(stats[key].maxStreak, streak)
      if (streak !== r.consecutive) continue
      stats[key].triggered += 1
      const cmpWord = direction === 'low' ? '低于' : '高于'
      const unitSuffix = r.unit === '比例' ? '' : r.unit
      const message =
        `第${ch.chapterNo}章 ${r.label} ${value}${unitSuffix}，${cmpWord}平台「${rubric.name}」经验${direction === 'low' ? '下限' : '上限'} ${rawBound}${unitSuffix}` +
        `（容差 ${r.tolerance}${unitSuffix} → 有效界 ${bound}${unitSuffix}），越线 ${excess}${unitSuffix}；连续 ${streak} 章越线（从第${streakStart}章起）`
      const code = `RUBRIC_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}_${direction.toUpperCase()}`
      findings.push({
        module: 'platform_readability',
        code,
        metric: key,
        chapterNo: ch.chapterNo,
        value,
        direction,
        rawBound,
        tolerance: r.tolerance,
        bound,
        excess,
        severity: r.severity,
        consecutive: streak,
        streakStartChapterNo: streakStart,
        message,
        fixHint: fixHintFor(key, direction)
      })
    }
  }

  const counts = { block: 0, warn: 0, info: 0, blocking: 0 }
  for (const f of findings) {
    counts[f.severity] += 1
    if (f.severity === 'block') counts.blocking += 1
  }
  let top = 0
  for (const f of findings) top = Math.max(top, SEV_RANK[f.severity])
  const verdict: RubricVerdict = top >= 2 ? 'REJECT' : top === 1 ? 'CONCERNS' : 'APPROVE'

  return {
    platform,
    platformName: rubric.name,
    known: true,
    notice: rubric.notice,
    rubric,
    findings,
    counts,
    verdict,
    evaluatedChapters: chapters.length,
    stats
  }
}
