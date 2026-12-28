// 上下文域预算裁剪（重构计划 R6.1 / P20 C5/C6）：段切分与按优先序裁剪的唯一实现。
import { estimateTokens } from './hash'

// 段起始标记全集（含动态 marker 前缀，用于段边界识别）
const SEGMENT_STARTS = [
  '【书级合约】',
  '【世界观手册】',
  '【势力】',
  '【地图】',
  '【时间线】',
  '【角色账本】',
  '【外部资料】',
  '【创作引导】',
  '【写作要求】',
  '【本次引导】',
  '【未回收伏笔',
  '【已确认事实',
  '【流派节奏模板',
  '【爽点兑现方式】',
  '【本章三方会审约束',
  '【绑定写法要求',
  '【本章写作技法',
  '【信息边界',
  '【本章角色特写',
  '【素材参考',
  '【上一章章尾钩子】',
  '【长期记忆（作者偏好与本书决定）】',
  '【知识库检索',
  '【当前定位】',
  '【时间线（最近事件）】',
  '【本章任务单】',
  '【补充材料（作者手工补充，必须参考）】',
  '【反 AI 写作规则（默认全局生效）】',
  '【风格样本（7 场景抽样，仅作语感参考）】',
  '【写作知识卡（按相关性 TopK）】',
  '【前文回顾】',
  '【前文摘要检索（按相关性）】',
  '【本章篇幅要求】',
  '【目标平台要求（'
]

/** 将文本按段起始标记切分为段（段 = 从标记到下一边界） */
function splitSegments(text: string): string[] {
  const segments: string[] = []
  let rest = text
  for (;;) {
    if (!rest.trim()) break
    let bestIdx = -1
    for (const s of SEGMENT_STARTS) {
      const idx = rest.indexOf(s)
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) bestIdx = idx
    }
    if (bestIdx === -1) {
      segments.push(rest)
      break
    }
    if (bestIdx > 0) {
      const head = rest.slice(0, bestIdx)
      if (head.trim()) segments.push(head)
      rest = rest.slice(bestIdx)
    }
    let end = rest.length
    for (const s of SEGMENT_STARTS) {
      const idx = rest.indexOf(s, 1)
      if (idx !== -1 && idx < end) end = idx
    }
    if (end <= 0) {
      segments.push(rest)
      break
    }
    segments.push(rest.slice(0, end))
    rest = rest.slice(end)
  }
  return segments
}

/**
 * 预算裁剪：按 markers（裁剪优先序）从尾到头的目标段逐段删除。
 * v0.8.0（审查 #4）：只删"目标段本身"（marker 到下一段边界），
 * 不再 slice(0, markerIdx) 把物理位于其后的其他段（如【本章任务单】）连带整段删除。
 */
export function trimFromEnd(text: string, markers: string[], budget: number): string {
  if (estimateTokens(text) <= budget) return text
  const kept = splitSegments(text)
  for (const m of markers) {
    if (estimateTokens(kept.join('\n')) <= budget) break
    let foundIdx = -1
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i].startsWith(m)) {
        foundIdx = i
        break
      }
    }
    if (foundIdx !== -1) kept.splice(foundIdx, 1)
  }
  return kept.join('\n')
}

// ---------- 战役八（D177）：生成前任务预算规划（纯函数，不调用模型） ----------
// 思路参考 Pagekin task-budget-planner.ts:4-121（GPL-3.0，仅预算/拆分/原因码概念，实现与阈值全部自写）。
export type BudgetJobKind = 'chapter_draft' | 'rewrite' | 'review' | 'settle' | 'whole_book'
export interface BudgetPlanInput {
  jobKind?: BudgetJobKind
  /** 单章目标汉字数 */
  chapterWordTarget?: number
  /** 草稿单元数（默认按目标字数/2200 向上取整） */
  draftUnits?: number
  /** 结构化项数量（候选/审读发现/候选实体等） */
  structuredItems?: number
  /** 上下文 token 预算上限（默认按 jobKind 自定） */
  budgetLimit?: number
}
export interface BudgetSplit { index: number; units: number; estimatedTokens: number; hint: string }
export interface BudgetPlan {
  ok: boolean
  jobKind: BudgetJobKind
  decision: 'ready' | 'split-required'
  estimatedTokens: number
  budgetLimit: number
  breakdown: { draftUnits: number; draftUnitTokens: number; draftTokens: number; structuredItems: number; structuredItemTokens: number; structuredTokens: number; templateOverhead: number }
  reasonCodes: string[]
  splits: BudgetSplit[]
  suggestion: string
}

const DEFAULT_BUDGET_LIMIT: Record<BudgetJobKind, number> = {
  chapter_draft: 30000, rewrite: 36000, review: 24000, settle: 20000, whole_book: 60000
}
const TEMPLATE_OVERHEAD: Record<BudgetJobKind, number> = {
  chapter_draft: 2400, rewrite: 2800, review: 1800, settle: 1400, whole_book: 3000
}

export function planBudget(input: BudgetPlanInput = {}): BudgetPlan {
  const jobKind: BudgetJobKind = input.jobKind && input.jobKind in DEFAULT_BUDGET_LIMIT ? input.jobKind : 'chapter_draft'
  const targetChars = Math.max(200, Math.round(Number(input.chapterWordTarget) || 2200))
  const draftUnits = Math.max(1, Math.round(Number(input.draftUnits) || Math.ceil(targetChars / 2200)))
  const structuredItems = Math.max(0, Math.round(Number(input.structuredItems) || 0))
  const budgetLimit = Math.max(1000, Math.round(Number(input.budgetLimit) || DEFAULT_BUDGET_LIMIT[jobKind]))
  const draftUnitTokens = Math.ceil((targetChars / draftUnits) * 1.2) + 600
  const draftTokens = draftUnits * draftUnitTokens
  const structuredItemTokens = jobKind === 'review' || jobKind === 'settle' ? 260 : 180
  const structuredTokens = structuredItems * structuredItemTokens
  const templateOverhead = TEMPLATE_OVERHEAD[jobKind]
  const estimatedTokens = draftTokens + structuredTokens + templateOverhead
  const breakdown = {
    draftUnits, draftUnitTokens, draftTokens, structuredItems, structuredItemTokens, structuredTokens, templateOverhead
  }
  if (estimatedTokens <= budgetLimit) {
    return { ok: true, jobKind, decision: 'ready', estimatedTokens, budgetLimit, breakdown, reasonCodes: [], splits: [], suggestion: '预算充足，可直接执行' }
  }
  const reasonCodes: string[] = ['ESTIMATED_EXCEEDS_BUDGET']
  if (structuredTokens + templateOverhead >= budgetLimit) reasonCodes.push('STRUCTURED_ITEMS_OVER_BUDGET')
  if (draftUnits > 1) reasonCodes.push('MULTI_DRAFT_UNIT')
  const usable = Math.max(1, budgetLimit - structuredTokens - templateOverhead)
  const maxUnitsPerChunk = Math.max(1, Math.floor(usable / draftUnitTokens))
  const splits: BudgetSplit[] = []
  let left = draftUnits
  let index = 1
  while (left > 0) {
    const units = Math.min(maxUnitsPerChunk, left)
    splits.push({
      index, units, estimatedTokens: units * draftUnitTokens + templateOverhead + Math.ceil(structuredTokens / Math.ceil(draftUnits / maxUnitsPerChunk)),
      hint: `第 ${index} 批：处理 ${units} 个草稿单元（约 ${units * Math.round(targetChars / draftUnits)} 字）`
    })
    left -= units
    index += 1
  }
  return {
    ok: true, jobKind, decision: 'split-required', estimatedTokens, budgetLimit, breakdown, reasonCodes, splits,
    suggestion: `估算 ${estimatedTokens} tokens 超过上限 ${budgetLimit}：建议拆为 ${splits.length} 批，每批 ≤${maxUnitsPerChunk} 个草稿单元；或提高上下文预算/减少结构化项`
  }
}
