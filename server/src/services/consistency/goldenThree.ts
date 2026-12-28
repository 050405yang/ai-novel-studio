// 战役七（D176）：黄金三章量化体检（纯函数、确定性、零模型）
// 阈值与口径全部本项目自定并写进文档；思路参考 oh-story stage1-golden-chapters（MIT），未复制阈值表/文案。
import { isOpeningReference, OPENING_STYLES, type OpeningPreferences } from '../../../../shared/src/openingCheck'
import { classifyHook, type HookResult } from './quality/engine'
import { classifyOpeningHookType } from '../../data/hookTypes'
import { CONFLICT_PATTERN, findGoldenFinger } from '../../data/openingSignals'
export { GOLDEN_FINGER_KEYWORDS } from '../../data/openingSignals'

export interface GoldenThreeConfig extends OpeningPreferences {
  charsMin: number
  charsMax: number
  medianParaMin: number
  medianParaMax: number
  shortParaRatioMin: number
  shortParaRatioMax: number
  longParaRatioMax: number
  dialogueRatioMin: number
  dialogueRatioMax: number
  firstParaMax: number
  firstDialoguePosMax: number
  firstConflictPosMax: number
  hookRateMin: number
  goldenFingerMaxChapter: number
}
export const GOLDEN_THREE_DEFAULTS: GoldenThreeConfig = {
  charsMin: 1500, charsMax: 3500, medianParaMin: 18, medianParaMax: 90,
  shortParaRatioMin: 0.25, shortParaRatioMax: 0.75, longParaRatioMax: 0.2,
  dialogueRatioMin: 0.15, dialogueRatioMax: 0.65, firstParaMax: 120,
  firstDialoguePosMax: 300, firstConflictPosMax: 300, hookRateMin: 0.67, goldenFingerMaxChapter: 3
}
/** 旧版字词及标点计数保留原口径，仅用于历史比较，不能作情节判断。 */
export const CONFLICT_TRIGGERS = ['杀', '打', '骂', '滚', '逼', '威胁', '抢', '夺', '拒绝', '冷笑', '怒', '吼', '恨', '血', '死', '刀', '拳', '踹', '质问', '争吵', '冲突', '危机', '危险', '逃', '追', '背叛', '撕', '砸', '拦', '喝', '斥', '嘲', '！', '？']

export interface GoldenMetric { value: number | null; threshold: string; pass: boolean; reason: string }
export interface GoldenChapterInput { chapterId?: number | null; chapterNo?: number; title?: string; content: string }
export interface GoldenThreeInput { chapters: GoldenChapterInput[]; n?: number; selected?: boolean; config?: Partial<GoldenThreeConfig> }

export interface GoldenChapterReport {
  chapterId: number | null
  chapterNo: number
  title: string
  chars: number
  paragraphs: number
  metrics: {
    chars: GoldenMetric
    paragraphMedian: GoldenMetric
    shortParaRatio: GoldenMetric
    longParaRatio: GoldenMetric
    dialogueRatio: GoldenMetric
    firstParagraphChars: GoldenMetric
    firstDialoguePos: GoldenMetric
    firstConflictPos: GoldenMetric
    endingHook: GoldenMetric
  }
  hook: HookResult & { typeName: string }
  openingHook: ReturnType<typeof classifyOpeningHookType>
  goldenFinger: { chapterNo: number; keyword: string; excerpt: string } | null
  issues: Array<{ chapterNo: number; metric: string; message: string; value: number | null; threshold: string }>
}
export interface GoldenThreeReport {
  ok: true
  n: number
  config: GoldenThreeConfig
  chapters: GoldenChapterReport[]
  summary: {
    chapterCount: number
    totalChars: number
    totalIssues: number
    pass: boolean
    hookRate: GoldenMetric
    goldenFingerReveal: GoldenMetric
    avgDialogueRatio: GoldenMetric
    issues: Array<{ chapterNo: number | null; metric: string; message: string; value: number | null; threshold: string }>
  }
}

function countCjk(s: string): number { return (s.match(/[\u4e00-\u9fff]/g) ?? []).length }
function splitParas(s: string): string[] { return String(s ?? '').split(/\n+/).map((p) => p.trim()).filter(Boolean) }
function median(nums: number[]): number {
  if (!nums.length) return 0
  const a = [...nums].sort((x, y) => x - y)
  const m = Math.floor(a.length / 2)
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2)
}
function ratio(n: number, d: number): number { return d > 0 ? Number((n / d).toFixed(3)) : 0 }
export function dialogueCharsOf(s: string): number {
  let n = 0
  for (const m of s.matchAll(/[“"「『]([^”"」』]*)[”"」』]/g)) n += countCjk(m[1])
  return n
}

export function analyzeGoldenThree(input: GoldenThreeInput): GoldenThreeReport {
  const cfg: GoldenThreeConfig = { ...GOLDEN_THREE_DEFAULTS, ...(input.config ?? {}) }
  const defaults = cfg.openingStyle && OPENING_STYLES[cfg.openingStyle]
  cfg.expectConflict ??= defaults?.expectConflict ?? true
  cfg.expectPower ??= defaults?.expectPower ?? true
  const n = Math.max(1, Math.min(10, Number.isFinite(Number(input.n)) ? Math.trunc(Number(input.n)) : 3))
  const list = (Array.isArray(input.chapters) ? input.chapters : [])
    .filter((c) => String(c?.content ?? '').trim())
    .slice(0, n)

  const reports: GoldenChapterReport[] = list.map((c, idx) => {
    const src = String(c.content ?? '')
    const chapterNo = Number.isFinite(Number(c.chapterNo)) ? Number(c.chapterNo) : idx + 1
    const title = String(c.title ?? '')
    const chars = countCjk(src)
    const paras = splitParas(src)
    const paraLens = paras.map(countCjk)
    const pMedian = median(paraLens)
    const shortRatio = ratio(paraLens.filter((x) => x <= 30).length, paraLens.length)
    const longRatio = ratio(paraLens.filter((x) => x > 80).length, paraLens.length)
    const dlgChars = dialogueCharsOf(src)
    const dlgRatio = ratio(dlgChars, chars)
    const firstParaChars = paraLens[0] ?? 0
    const quoteMatch = src.match(/[“"「『]/)
    const firstDialoguePos = quoteMatch && quoteMatch.index !== undefined ? quoteMatch.index : null
    const conflict = CONFLICT_PATTERN.exec(src)
    const firstConflictPos = conflict?.index ?? null
    const hook = classifyHook(src, 220)
    const hookTypeName = hook.hookType ? (hook.hookType) : ''
    const openingHook = classifyOpeningHookType(src, 260)
    const gf = findGoldenFinger(src)

    const metrics: GoldenChapterReport['metrics'] = {
      chars: { value: chars, threshold: `${cfg.charsMin}–${cfg.charsMax}`, pass: chars >= cfg.charsMin && chars <= cfg.charsMax, reason: chars < cfg.charsMin ? '字数低于下限' : chars > cfg.charsMax ? '字数高于上限' : '字数在目标区间' },
      paragraphMedian: { value: pMedian, threshold: `${cfg.medianParaMin}–${cfg.medianParaMax} 字`, pass: pMedian >= cfg.medianParaMin && pMedian <= cfg.medianParaMax, reason: pMedian < cfg.medianParaMin ? '段落过碎' : pMedian > cfg.medianParaMax ? '段落偏长' : '段长中位数合适' },
      shortParaRatio: { value: shortRatio, threshold: `${cfg.shortParaRatioMin}–${cfg.shortParaRatioMax}`, pass: shortRatio >= cfg.shortParaRatioMin && shortRatio <= cfg.shortParaRatioMax, reason: shortRatio < cfg.shortParaRatioMin ? '短段太少，阅读压迫感强' : shortRatio > cfg.shortParaRatioMax ? '短段过多，信息密度低' : '短段占比合适' },
      longParaRatio: { value: longRatio, threshold: `≤${cfg.longParaRatioMax}`, pass: longRatio <= cfg.longParaRatioMax, reason: longRatio > cfg.longParaRatioMax ? '长段占比过高，手机阅读吃力' : '长段占比可接受' },
      dialogueRatio: { value: dlgRatio, threshold: `${cfg.dialogueRatioMin}–${cfg.dialogueRatioMax}`, pass: dlgRatio >= cfg.dialogueRatioMin && dlgRatio <= cfg.dialogueRatioMax, reason: dlgRatio < cfg.dialogueRatioMin ? '对话偏少，叙述占比高' : dlgRatio > cfg.dialogueRatioMax ? '对话偏多，场景可能空心' : '对话占比合适' },
      firstParagraphChars: { value: firstParaChars, threshold: `≤${cfg.firstParaMax}`, pass: firstParaChars > 0 && firstParaChars <= cfg.firstParaMax, reason: firstParaChars > cfg.firstParaMax ? '首段过长，首屏抓力弱' : '首段长度适合首屏' },
      firstDialoguePos: { value: firstDialoguePos, threshold: `≤${cfg.firstDialoguePosMax} 字`, pass: firstDialoguePos !== null && firstDialoguePos <= cfg.firstDialoguePosMax, reason: firstDialoguePos === null ? '前文无对话' : firstDialoguePos > cfg.firstDialoguePosMax ? '首句对话出现偏晚' : '对话进入及时' },
      firstConflictPos: { value: firstConflictPos, threshold: `≤${cfg.firstConflictPosMax} 字`, pass: firstConflictPos !== null && firstConflictPos <= cfg.firstConflictPosMax, reason: conflict ? `识别到“${conflict[0]}”，请结合情境确认` : '未识别到直接冲突，含蓄的对抗请自行复核' },
      endingHook: { value: hook.kind === 'none' ? 0 : hook.strength, threshold: 'hook.kind != none', pass: hook.kind !== 'none', reason: hook.kind === 'none' ? '章末未识别到常见钩子，请复核收束意图' : `章末钩子：${hook.label}（${hookTypeName}，强度 ${hook.strength}）` }
    }
    const issues: GoldenChapterReport['issues'] = []
    for (const [key, m] of Object.entries(metrics)) {
      if (key === 'firstConflictPos' && cfg.expectConflict === false) continue
      if (isOpeningReference(cfg.openingStyle, key)) continue
      if (!m.pass) issues.push({ chapterNo, metric: key, message: m.reason, value: m.value, threshold: m.threshold })
    }
    return {
      chapterId: c.chapterId ?? null, chapterNo, title, chars, paragraphs: paras.length,
      metrics, hook: { ...hook, typeName: hookTypeName }, openingHook,
      goldenFinger: gf ? { chapterNo, keyword: gf.keyword, excerpt: gf.excerpt } : null, issues
    }
  })

  const hookHits = reports.filter((r) => r.hook.kind !== 'none').length
  const hookRate = ratio(hookHits, reports.length)
  const firstGf = reports.find((r) => r.goldenFinger)
  const gfChapter = firstGf ? firstGf.chapterNo : null
  // 自选片段按所查章节的阅读顺序判断，展示位置仍然用全书章号。
  const gfPosition = firstGf && input.selected ? reports.indexOf(firstGf) + 1 : gfChapter
  const avgDlg = ratio(reports.reduce((s, r) => s + Number(r.metrics.dialogueRatio.value ?? 0), 0), reports.length)
  const summaryMetrics: Record<string, GoldenMetric> = {
    hookRate: { value: hookRate, threshold: `≥${cfg.hookRateMin}`, pass: reports.length > 0 && hookRate >= cfg.hookRateMin, reason: `${hookHits}/${reports.length} 章识别到常见章尾钩子` },
    goldenFingerReveal: { value: gfChapter, threshold: input.selected ? `所选前${cfg.goldenFingerMaxChapter}章内` : `≤第${cfg.goldenFingerMaxChapter}章`, pass: gfPosition !== null && gfPosition <= cfg.goldenFingerMaxChapter, reason: gfChapter === null ? '所查章节未识别到特殊能力，如无此设定可忽略' : `第 ${gfChapter} 章出现可能的特殊能力线索“${firstGf!.goldenFinger!.keyword}”` },
    avgDialogueRatio: { value: avgDlg, threshold: `${cfg.dialogueRatioMin}–${cfg.dialogueRatioMax}`, pass: avgDlg >= cfg.dialogueRatioMin && avgDlg <= cfg.dialogueRatioMax, reason: '所查章节的平均对话占比' }
  }
  const summaryIssues: GoldenThreeReport['summary']['issues'] = []
  for (const r of reports) for (const i of r.issues) summaryIssues.push({ ...i })
  for (const [metric, m] of Object.entries(summaryMetrics)) {
    if (!reports.length || isOpeningReference(cfg.openingStyle, metric)) continue
    if (metric === 'goldenFingerReveal' && cfg.expectPower === false) continue
    if (!m.pass) summaryIssues.push({ chapterNo: null, metric, message: m.reason, value: m.value, threshold: m.threshold })
  }
  return {
    ok: true, n, config: cfg, chapters: reports,
    summary: {
      chapterCount: reports.length, totalChars: reports.reduce((s, r) => s + r.chars, 0),
      totalIssues: summaryIssues.length, pass: reports.length > 0 && summaryIssues.length === 0,
      hookRate: summaryMetrics.hookRate, goldenFingerReveal: summaryMetrics.goldenFingerReveal,
      avgDialogueRatio: summaryMetrics.avgDialogueRatio, issues: summaryIssues
    }
  }
}
