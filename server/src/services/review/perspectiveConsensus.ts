// 战役九（暂存，待集成）：跨视角弃书点→优先级共识（纯函数、零模型、无 DB）
// 多视角交叉映射思路参考 general-novel-skill review-rubric（MIT），阈值/命名/文案本项目自定，未复制原文。

export type PerspectivePriority = 'P1' | 'P2' | 'P3'
export type CoverageLevel = 'multi_model' | 'multi_session' | 'single_session'

export interface PerspectiveDrop {
  perspective: string
  chapterNo: number
  quote?: string
}

export interface ConsensusItem {
  chapterNo: number
  perspectives: string[]
  priority: PerspectivePriority
}

export interface ConsensusOptions {
  p1Min?: number
  p2Min?: number
}

export const CONSENSUS_P1_MIN = 3
export const CONSENSUS_P2_MIN = 2
export const SINGLE_SOURCE_NOTE = '同源评审，结果仅供参考'

function positiveInt(value: number | undefined, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback
}

export function priorityForPerspectiveCount(count: number, options: ConsensusOptions = {}): PerspectivePriority {
  const p1Min = positiveInt(options?.p1Min, CONSENSUS_P1_MIN)
  const p2Min = Math.min(p1Min, positiveInt(options?.p2Min, CONSENSUS_P2_MIN))
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (n >= p1Min) return 'P1'
  if (n >= p2Min) return 'P2'
  return 'P3'
}

export function consensusPriority(drops: PerspectiveDrop[], options: ConsensusOptions = {}): ConsensusItem[] {
  const byChapter = new Map<number, Set<string>>()
  for (const d of Array.isArray(drops) ? drops : []) {
    const rawChapter = Number(d?.chapterNo)
    if (!Number.isFinite(rawChapter) || rawChapter <= 0) continue
    const chapterNo = Math.floor(rawChapter)
    const perspective = String(d?.perspective ?? '').trim() || 'unknown'
    let set = byChapter.get(chapterNo)
    if (!set) { set = new Set<string>(); byChapter.set(chapterNo, set) }
    set.add(perspective)
  }
  return [...byChapter.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([chapterNo, set]) => {
      const perspectives = [...set].sort()
      return { chapterNo, perspectives, priority: priorityForPerspectiveCount(perspectives.length, options) }
    })
}

export function coverageLabel(level: CoverageLevel | string): string {
  if (level === 'multi_model') return '多模型独立评审'
  if (level === 'multi_session') return '同模型多会话评审'
  return SINGLE_SOURCE_NOTE
}
