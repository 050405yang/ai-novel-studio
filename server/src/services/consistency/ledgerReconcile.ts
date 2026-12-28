/**
 * consistency/ledgerReconcile.ts —— 账本到期提醒与对账（P1 熔炼，clean-room）。
 *
 * 借鉴 webnovel-writer 的 due-ledger / reconcileLedger 方向：
 *   · 到期：伏笔（analyzeNovelForeshadow 的 urgency/remaining/overdueBy）+ 承诺（ledger_entry kind=pledge 未关闭）；
 *   · 对账：已回收但缺口/计划过期/事实近似重复 → 只产可执行建议，不改任何正文与账本（确定性、零模型）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeNovelForeshadow } from './novelForeshadow'

export interface DueItem {
  ledger: 'foreshadow' | 'pledge'
  id: string
  content: string
  dueChapter: number | null
  remaining: number | null
  overdueBy: number
  tier?: string
  urgency?: number
}

export interface ReconcileItem {
  ledger: 'foreshadow' | 'fact' | 'pledge'
  id: string | number
  action: 'close' | 'fill-payoff' | 'remind' | 'dedupe'
  detail: string
}

export interface LedgerReconcileResult {
  ok: boolean
  novelId: number
  currentChapter: number
  due: DueItem[]
  reconcile: ReconcileItem[]
  counts: { due: number; reconcile: number }
  report: string
}

function bigrams(text: string): Set<string> {
  const clean = String(text ?? '').replace(/[\s，。！？、；：「」『』…—"'（）()]/g, '')
  const out = new Set<string>()
  for (let i = 0; i + 2 <= clean.length; i++) out.add(clean.slice(i, i + 2))
  return out
}
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter += 1
  return inter / (a.size + b.size - inter)
}

export function reconcileLedgerVolume(
  db: DatabaseSync,
  novelId: number,
  options: { currentChapter?: number; dueWithin?: number } = {}
): LedgerReconcileResult {
  const dueWithin = Math.max(0, Number(options.dueWithin ?? 5))
  const threads = analyzeNovelForeshadow(db, novelId, { currentChapter: options.currentChapter })
  const currentChapter = threads.currentChapter
  const due: DueItem[] = []
  const reconcile: ReconcileItem[] = []

  for (const r of threads.rows ?? []) {
    const resolved = r.status === '已回收' || r.payoff !== null
    if (!resolved && r.remaining !== null && r.remaining <= dueWithin) {
      due.push({ ledger: 'foreshadow', id: r.id, content: r.setup, dueChapter: r.plan, remaining: r.remaining, overdueBy: r.overdueBy })
    } else if (!resolved && r.overdueBy > 0) {
      due.push({ ledger: 'foreshadow', id: r.id, content: r.setup, dueChapter: r.plan, remaining: r.remaining, overdueBy: r.overdueBy })
    }
    if (!resolved && r.plan !== null && r.plan < currentChapter) {
      reconcile.push({ ledger: 'foreshadow', id: r.id, action: 'remind', detail: `计划第 ${r.plan} 章回收，当前已到第 ${currentChapter} 章（逾期 ${currentChapter - r.plan} 章）` })
    }
  }

  try {
    const paidNoChapter = db
      .prepare(
        `SELECT id FROM foreshadow WHERE novel_id = ?
           AND status IN ('paid', '已回收', 'resolved') AND payoff_chapter IS NULL ORDER BY id`
      )
      .all(novelId) as unknown as Array<{ id: number }>
    for (const p of paidNoChapter) {
      reconcile.push({ ledger: 'foreshadow', id: p.id, action: 'fill-payoff', detail: `已回收但未记录回收章：请补 payoffChapter（当前章 ${currentChapter}）` })
    }
  } catch { /* ignore */ }

  // 已开承诺（pledge）：未关闭且已到 chapter 目标 → 提醒
  try {
    const pledges = db
      .prepare("SELECT id, key, value, chapter, note, status FROM ledger_entry WHERE novel_id = ? AND kind = 'pledge' ORDER BY id")
      .all(novelId) as unknown as Array<{ id: number; key: string; value: string; chapter: number | null; note: string; status: string }>
    for (const p of pledges) {
      const closed = /(closed|done|已兑现|已还|paid|resolved)/i.test(`${p.status} ${p.note}`)
      if (!closed && p.chapter != null && p.chapter <= currentChapter) {
        due.push({ ledger: 'pledge', id: String(p.id), content: `${p.key}${p.value ? `：${p.value}` : ''}`, dueChapter: p.chapter, remaining: 0, overdueBy: currentChapter - p.chapter })
      }
    }
  } catch { /* ignore */ }

  // 事实近似重复（同书 confirmed fact）
  try {
    const facts = db
      .prepare('SELECT id, content FROM fact WHERE novel_id = ? ORDER BY id')
      .all(novelId) as unknown as Array<{ id: number; content: string }>
    const sets = new Map<number, Set<string>>()
    for (const f of facts) sets.set(f.id, bigrams(f.content))
    for (let i = 0; i < facts.length; i++) {
      for (let j = i + 1; j < facts.length; j++) {
        const jac = jaccard(sets.get(facts[i].id)!, sets.get(facts[j].id)!)
        if (jac >= 0.8) {
          reconcile.push({ ledger: 'fact', id: facts[j].id, action: 'dedupe', detail: `与事实#${facts[i].id}近似重复（Jaccard ${jac.toFixed(2)}）：合并/删除一条` })
        }
      }
    }
  } catch { /* ignore */ }

  const lines = [
    `账本到期与对账：第 ${currentChapter} 章（即将到期 ≤${dueWithin} 章）`,
    `到期 ${due.length} 条：`,
    ...due.slice(0, 10).map((d) => `  · [${d.ledger}#${d.id}] 第 ${d.dueChapter ?? '?'} 章${d.remaining !== null ? `（剩 ${d.remaining} 章）` : ''}${d.overdueBy > 0 ? ` 逾期 ${d.overdueBy} 章` : ''}：${d.content.slice(0, 50)}`),
    `对账建议 ${reconcile.length} 条：`,
    ...reconcile.slice(0, 10).map((d) => `  · [${d.ledger}#${d.id}] ${d.action}：${d.detail}`)
  ]
  return { ok: true, novelId, currentChapter, due, reconcile, counts: { due: due.length, reconcile: reconcile.length }, report: lines.join('\n') }
}
