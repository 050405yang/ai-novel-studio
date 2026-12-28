// 战役八（D177）：同层参考段的上下文可解释排序（recency / frequency / hookBonus）。
// 纯函数、确定性 tiebreak；不改既有段优先级，只用于「参考/召回类」同层段排序。
export interface RankableSegment {
  key: string
  text: string
  /** 层内基础优先级（越大越靠前；仅同层比较） */
  priority: number
  /** 距当前章的章数（0=本章，越小越新） */
  recency?: number
  /** 命中/复用次数 */
  frequency?: number
  /** 文本是否含钩子/期待词（可省略，由 hookTerms 计算） */
  hook?: boolean
}
export interface RankedSegment extends RankableSegment {
  score: number
  parts: { priority: number; recency: number; frequency: number; hookBonus: number }
}
export const DEFAULT_HOOK_TERMS = ['钩子', '悬念', '伏笔', '爽点', '兑现', '冲突', '期待']
export const RANK_BASIS = ['priority', 'recency', 'frequency', 'hookBonus'] as const

export function scoreContextSegment(
  seg: RankableSegment, opts: { hookTerms?: string[] } = {}
): { score: number; parts: RankedSegment['parts'] } {
  const terms = opts.hookTerms ?? DEFAULT_HOOK_TERMS
  const priority = Math.max(0, Number(seg.priority) || 0)
  const age = Math.max(0, Number(seg.recency ?? 0))
  const recency = Math.max(0, 5 - age) // 最近 5 章内线性衰减
  const frequency = Math.min(5, Math.max(0, Number(seg.frequency ?? 0))) * 0.5
  const hook = seg.hook ?? terms.some((t) => t && seg.text.includes(t))
  const hookBonus = hook ? 2 : 0
  const parts = { priority, recency, frequency, hookBonus }
  // 权重自定：priority 10× 主导同层层级，recency/frequency/hook 仅做同层微调
  const score = Number((priority * 10 + recency + frequency + hookBonus).toFixed(4))
  return { score, parts }
}

export function rankContextSegments<T extends RankableSegment>(
  segments: T[], opts: { hookTerms?: string[] } = {}
): Array<T & { score: number; parts: RankedSegment['parts'] }> {
  return segments
    .map((seg) => ({ ...seg, ...scoreContextSegment(seg, opts) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (b.priority !== a.priority) return b.priority - a.priority
      return a.key.localeCompare(b.key) // 确定性 tiebreak
    })
}
