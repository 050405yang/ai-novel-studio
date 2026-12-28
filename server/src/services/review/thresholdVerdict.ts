// 战役九（暂存，待集成）：首屏冲突密度 + 纯计数阈值结论（纯函数、确定性、零模型）
// 密集度与阈值调研思路参考 general-novel-skill（MIT）与 fanqie-novel-skills（MIT），阈值/命名/文案本项目自定，未复制代码/文案/规则表。
import { isOpeningReference } from '../../../../shared/src/openingCheck'
import { CONFLICT_TRIGGERS, type GoldenChapterReport, type GoldenThreeReport } from '../consistency/goldenThree'
import { countConflictSignals } from '../../data/openingSignals'

export const FIRST_SCREEN_WINDOW = 300
export const FIRST_SCREEN_MIN_CHARS = 120
export const DEFAULT_P1_BLOCK = 3
export const FIRST_SCREEN_P1_METRICS = ['firstConflictPos', 'firstDialoguePos', 'firstParagraphChars'] as const
const FIRST_SCREEN_P2_METRICS = ['chars', 'paragraphMedian', 'shortParaRatio', 'longParaRatio', 'dialogueRatio', 'endingHook'] as const

export interface FirstScreenConflictDensity {
  window: number
  chars: number
  /** 沿用原版字词、标点计数，供旧报告对照。 */
  hits: number
  lowDensity: boolean
  /** 含具体动作或对抗的线索，当前提示使用这两个值。 */
  signalHits: number
  lowSignalDensity: boolean
}

export interface FirstScreenCounts {
  p0: number
  p1: number
  p2: number
}

export type ThresholdVerdict = 'block' | 'needs_revision' | 'enter_human_review'

export interface ThresholdVerdictOptions {
  p1Block?: number
}

function countTriggerHits(text: string): number {
  let hits = 0
  let from = 0
  while (from < text.length) {
    let best = -1
    let bestLen = 0
    for (const trig of CONFLICT_TRIGGERS) {
      if (!trig) continue
      const i = text.indexOf(trig, from)
      if (i >= 0 && (best < 0 || i < best)) { best = i; bestLen = trig.length }
    }
    if (best < 0) break
    hits++
    from = best + Math.max(1, bestLen)
  }
  return hits
}

export function firstScreenConflictDensity(text: string, window: number = FIRST_SCREEN_WINDOW): FirstScreenConflictDensity {
  const w = Number.isFinite(Number(window)) && Number(window) > 0 ? Math.floor(Number(window)) : FIRST_SCREEN_WINDOW
  // 仍按非空白字符截窗。保留原文间隔，避免把两段首尾拼成冲突短语。
  const src = String(text ?? '')
  let end = 0
  let chars = 0
  while (end < src.length && chars < w) {
    if (!/\s/.test(src[end])) chars++
    end++
  }
  const excerpt = src.slice(0, end)
  const head = excerpt.replace(/\s+/g, '')
  const hits = countTriggerHits(head)
  const signalHits = countConflictSignals(excerpt)
  const eligible = chars >= FIRST_SCREEN_MIN_CHARS
  return { window: w, chars, hits, lowDensity: eligible && hits === 0, signalHits, lowSignalDensity: eligible && signalHits === 0 }
}

function isFailed(metric: { pass?: boolean } | undefined | null): boolean {
  return !metric || metric.pass !== true
}

export function buildFirstScreenCounts(report: GoldenThreeReport): FirstScreenCounts {
  const counts: FirstScreenCounts = { p0: 0, p1: 0, p2: 0 }
  const chapters: GoldenChapterReport[] = Array.isArray(report?.chapters) ? report.chapters : []
  const count = (key: string): boolean => !isOpeningReference(report.config?.openingStyle, key)
  for (const ch of chapters) {
    for (const key of FIRST_SCREEN_P1_METRICS) {
      if (key === 'firstConflictPos' && report.config?.expectConflict === false) continue
      if (count(key) && isFailed(ch.metrics[key])) counts.p1++
    }
    for (const key of FIRST_SCREEN_P2_METRICS) if (count(key) && isFailed(ch.metrics[key])) counts.p2++
  }
  const summary = report?.summary
  if (summary && chapters.length > 0) {
    if (count('hookRate') && isFailed(summary.hookRate)) counts.p1++
    if (report.config?.expectPower !== false && isFailed(summary.goldenFingerReveal)) counts.p2++
    if (count('avgDialogueRatio') && isFailed(summary.avgDialogueRatio)) counts.p2++
  }
  return counts
}

export function verdictFromCounts(counts: { p0?: number; p1?: number; p2?: number }, options: ThresholdVerdictOptions = {}): ThresholdVerdict {
  const p0 = Math.max(0, Math.floor(Number(counts?.p0 ?? 0) || 0))
  const p1 = Math.max(0, Math.floor(Number(counts?.p1 ?? 0) || 0))
  const rawBlock = Number(options?.p1Block)
  const p1Block = Number.isFinite(rawBlock) && rawBlock >= 1 ? Math.floor(rawBlock) : DEFAULT_P1_BLOCK
  if (p0 > 0) return 'block'
  if (p1 >= p1Block) return 'needs_revision'
  return 'enter_human_review'
}
