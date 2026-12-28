/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/arc/prescribe.ts —— 全书结构**处方**（从 panorama.mjs 的 prescribe 适配）。
 *
 * 把线束/张力/在场/伏笔四路体检结论翻成「接下来几章做什么」：
 * 每条带 why（数字依据）与 window（作用章范围），可复算、可驳回。
 * 边界：处方是结构建议，不是质量判决——算得出「这条线饿了」，算不出「这一章该写什么情节」。
 */
import type { StrandResult } from './strand'
import type { TensionResult } from './tension'
import type { PresenceResult } from './voice'
import type { ThreadsResult } from '../foreshadow'

export type PrescriptionLevel = 'BLOCK' | 'WARN' | 'INFO'

export interface PrescriptionItem {
  code: string
  level: PrescriptionLevel
  /** 接下来几章做什么（可执行动作） */
  action: string
  /** 数字依据 */
  why: string
  /** 作用章范围 [from, to] */
  window: [number, number]
}

const LEVEL_RANK: Record<string, number> = { BLOCK: 3, WARN: 2, INFO: 1 }

export function prescribe(input: {
  strands?: StrandResult | null
  tension?: TensionResult | null
  presence?: PresenceResult | null
  threads?: ThreadsResult | null
  current: number
  horizon?: number
}): PrescriptionItem[] {
  const { strands, tension, presence, threads } = input
  const current = input.current
  const horizon = Number(input.horizon) || 5
  const out: PrescriptionItem[] = []
  const push = (code: string, level: PrescriptionLevel, action: string, why: string, window: [number, number]): void => {
    out.push({ code, level, action, why, window })
  }

  // 一、线束：先补最饿的线，再解连排
  if (strands?.ok) {
    const worst = strands.starvation[0]
    if (worst && worst.score > 0.05) {
      const need = Math.max(1, Math.ceil(worst.deficit * horizon - 1e-9))
      push(
        'ARC_STRAND_FILL',
        worst.score >= 0.4 ? 'WARN' : 'INFO',
        `接下来 ${horizon} 章里给「${worst.strand}」线至少 ${need} 章`,
        `${worst.strand}占比 ${(worst.ratio * 100).toFixed(1)}%，目标下限 ${((worst.ratio + worst.deficit) * 100).toFixed(0)}%，缺 ${(worst.deficit * 100).toFixed(1)} 点`,
        [current + 1, current + horizon]
      )
    }
    for (const v of strands.violations.filter((x) => x.code === 'STRAND_RUN')) {
      push(
        'ARC_STRAND_BREAK',
        'WARN',
        `下一章必须切出「${v.strand ?? '该线'}」`,
        `已连排 ${v.value} 章（限 ${v.bound ?? '?'} 章）`,
        [current + 1, current + 1]
      )
    }
    for (const v of strands.violations.filter((x) => x.code === 'STRAND_GAP_TAIL')) {
      push(
        'ARC_STRAND_BACK',
        'WARN',
        `尽快安排一次「${v.strand ?? '该线'}」`,
        `断档 ${v.value} 章（限 ${v.bound ?? '?'} 章），读者已经忘了这条线`,
        [current + 1, current + 3]
      )
    }
    if (strands.alternation < 0.15 && strands.total >= 10) {
      push(
        'ARC_STRAND_MONOTONE',
        'INFO',
        '考虑一章切一条线，别让同一条线连着推',
        `线别切换率只有 ${strands.alternation}（10 章里切不到 2 次）`,
        [current + 1, current + 10]
      )
    }
  }

  // 二、张力：该起峰 / 该转折
  if (tension?.ok && tension.stats && tension.config) {
    if (tension.lastPeak === null || tension.lastPeak === undefined) {
      push(
        'ARC_PEAK_NONE',
        'WARN',
        `在第 ${current + 1}–${current + 2} 章安排一个明确的峰`,
        `全书 ${tension.stats.n} 章没有 ≥${tension.config.peakFloor} 的峰，最高才 ${tension.stats.max}`,
        [current + 1, current + 2]
      )
    } else if (tension.peakDue !== null && tension.peakDue !== undefined && current >= tension.peakDue - 1) {
      push(
        'ARC_PEAK_DUE',
        'WARN',
        `在第 ${current + 1}–${current + 2} 章起一个峰`,
        `上一个峰在第 ${tension.lastPeak} 章，已 ${current - tension.lastPeak} 章无峰（限 ${tension.config.peakGapMax} 章）`,
        [current + 1, current + 2]
      )
    }
    for (const f of (tension.flats ?? []).slice(0, 2)) {
      push(
        'ARC_NEEDS_TURN',
        'INFO',
        `第 ${f.from}–${f.to} 章强度几乎不动，需要一个转折或一次代价`,
        `窗口极差 ${f.spread}（限 ${tension.config.flatSpread}），均值 ${f.mean}`,
        [f.from, f.to]
      )
    }
    const declining = tension.violations.find((v) => v.code === 'DECLINING')
    if (declining) {
      push(
        'ARC_DECLINE',
        'WARN',
        '最近这一段在长坡下滑，安排一次反转把曲线抬回来',
        `每章 ${declining.value}（连续 ${Math.max(5, Math.round(tension.stats.n * 0.3))} 章）`,
        [current + 1, current + 3]
      )
    }
  }

  // 三、在场：谁该露面
  if (presence?.ok) {
    const absent = presence.problems.filter((p) => p.code === 'ABSENT').slice(0, 3)
    for (const a of absent) {
      const row = presence.rows.find((r) => r.name === a.who)
      push(
        'ARC_ABSENT',
        a.level === 'BLOCK' ? 'WARN' : 'INFO',
        `让「${a.who}」露面`,
        `从第 ${row?.lastAt ?? '?'} 章起 ${a.value ?? '?'} 章没出现（限 ${a.bound ?? '?'} 章）`,
        [current + 1, current + 3]
      )
    }
  }

  // 四、伏笔：先还最贵的那笔
  if (threads?.ok) {
    for (const r of threads.top.slice(0, 2)) {
      if (r.overdueBy > 0) {
        push(
          'ARC_THREAD_PAY',
          r.tier === '核心' ? 'WARN' : 'INFO',
          `优先收 ${r.id}（${r.tier}）`,
          `逾期 ${r.overdueBy} 章，埋于第 ${r.plantedAt ?? '?'} 章、计划第 ${r.plan ?? '?'} 章`,
          [current + 1, current + 3]
        )
      } else if (r.status === '紧急') {
        push(
          'ARC_THREAD_URGENT',
          'INFO',
          `给 ${r.id} 安排回收或一次「提醒性回扣」`,
          `紧急度 ${r.urgency ?? '?'}（≥2 即紧急），计划第 ${r.plan ?? '?'} 章`,
          [current + 1, Math.max(current + 1, r.plan ?? current + 2)]
        )
      }
    }
  }

  return out.sort((a, b) => (LEVEL_RANK[b.level] ?? 0) - (LEVEL_RANK[a.level] ?? 0) || a.code.localeCompare(b.code))
}
