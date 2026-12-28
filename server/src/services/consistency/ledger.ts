/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/ledger.ts —— 账本扩展（P4）：从 P1–P4 确定性分析结果显式入账。
 *
 * 在 Studio 已有 fact/foreshadow 基础上增量加：relation（关系）/ arc（弧线）/ pledge（契约）/
 * cognition（认知）/ ladder（阶梯），统一落在 ledger_entry（通用账本行，按 kind 过滤）。
 * 纪律：入账是显式动作（sync），幂等（按 (novel_id, kind, key) 覆盖更新）；只写账本不碰正文。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeNovelRelation } from './novelRelation'
import { analyzeNovelArc } from './novelArc'
import { analyzeNovelTimeline } from './novelTimeline'
import { analyzeNovelLore } from './novelLore'

export const LEDGER_KINDS = ['relation', 'arc', 'pledge', 'cognition', 'ladder'] as const
export type LedgerKind = (typeof LEDGER_KINDS)[number]

export interface LedgerEntryInput {
  kind: LedgerKind
  subject?: string
  object?: string
  key: string
  value?: string
  chapter?: number | null
  note?: string
  status?: string
  source?: string
}

export interface LedgerEntry extends Required<Omit<LedgerEntryInput, 'chapter'>> {
  id: number
  novelId: number
  chapter: number | null
}

export function isLedgerKind(k: unknown): k is LedgerKind {
  return typeof k === 'string' && (LEDGER_KINDS as readonly string[]).includes(k)
}

function upsert(db: DatabaseSync, novelId: number, e: LedgerEntryInput): void {
  db.prepare(
    `INSERT INTO ledger_entry (novel_id, kind, subject, object, key, value, chapter, note, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(novel_id, kind, key) DO UPDATE SET
       subject=excluded.subject, object=excluded.object, value=excluded.value,
       chapter=excluded.chapter, note=excluded.note, status=excluded.status, source=excluded.source,
       updated_at=datetime('now')`
  ).run(
    novelId, e.kind, e.subject ?? '', e.object ?? '', e.key, e.value ?? '',
    e.chapter ?? null, e.note ?? '', e.status ?? '', e.source ?? ''
  )
}

export function listLedgerEntries(db: DatabaseSync, novelId: number, kind?: string): LedgerEntry[] {
  const rows = kind
    ? db.prepare('SELECT * FROM ledger_entry WHERE novel_id = ? AND kind = ? ORDER BY kind, key').all(novelId, kind)
    : db.prepare('SELECT * FROM ledger_entry WHERE novel_id = ? ORDER BY kind, key').all(novelId)
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id),
    novelId: Number(r.novel_id),
    kind: String(r.kind) as LedgerKind,
    subject: String(r.subject ?? ''),
    object: String(r.object ?? ''),
    key: String(r.key),
    value: String(r.value ?? ''),
    chapter: r.chapter == null ? null : Number(r.chapter),
    note: String(r.note ?? ''),
    status: String(r.status ?? ''),
    source: String(r.source ?? ''),
  }))
}

export interface LedgerSyncResult {
  ok: boolean
  total: number
  byKind: Array<{ kind: LedgerKind; count: number }>
  durationMs: number
}

/** 从 P1–P4 确定性分析结果显式入账（幂等；P2-1：清理失效旧条目 + 天数取整 + 耗时）。 */
export function syncLedgerFromAnalysis(db: DatabaseSync, novelId: number): LedgerSyncResult {
  const startedAt = Date.now()
  const inputs: LedgerEntryInput[] = []

  // relation ← 人物关系（配对 + 称谓漂移）
  const rel = analyzeNovelRelation(db, novelId)
  if (rel.ok) {
    for (const p of rel.pairs ?? []) {
      inputs.push({
        kind: 'relation', subject: p.a, object: p.b, key: `${p.a}|${p.b}`,
        value: `${p.chapters}章`, chapter: p.lastChapter, note: `共现 ${p.windows} 窗`, status: '共现', source: 'relation',
      })
    }
    for (const a of rel.appellations ?? []) {
      inputs.push({
        kind: 'relation', subject: a.name, object: '', key: `appellation:${a.name}`,
        value: String(a.shift), chapter: null, note: `称谓漂移 ${a.early}→${a.late}`, status: a.shift > 0 ? '趋于亲近' : a.shift < 0 ? '趋于疏远' : '平稳', source: 'relation',
      })
    }
  }

  // arc ← 人物在场（缺席）
  const arc = analyzeNovelArc(db, novelId)
  if (arc.presence.ok) {
    for (const r of arc.presence.rows) {
      inputs.push({
        kind: 'arc', subject: r.name, key: `presence:${r.name}`,
        value: `出场${r.chapters}章`, chapter: r.lastAt,
        note: `末次第 ${r.lastAt} 章｜缺席 ${r.tailGap} 章`, status: r.tailGap > 0 ? '缺席中' : '在场', source: 'arc',
      })
    }
  }

  // pledge ← 时间线期限（承诺未兑现）
  const tl = analyzeNovelTimeline(db, novelId)
  for (const d of tl.deadlines ?? []) {
    const days = Math.round((d.dueAfter / 1440) * 100) / 100
    inputs.push({
      kind: 'pledge', subject: d.verb ?? '', object: '', key: `pledge:${d.chapter}:${(d.sentence ?? '').slice(0, 20)}`,
      value: `${days}天`, chapter: d.chapter, note: (d.sentence ?? '').slice(0, 80),
      status: d.status, source: 'timeline',
    })
  }

  // cognition / ladder ← 设定一致性（交代 / 等级阶梯）
  const lore = analyzeNovelLore(db, novelId)
  for (const b of lore.brief?.rows ?? []) {
    inputs.push({
      kind: 'cognition', subject: b.term, key: `cognition:${b.term}`,
      value: b.status, chapter: b.firstChapter, note: b.status === 'ok' ? `第 ${b.explainChapter} 章交代` : '未交代/交代晚', status: b.status, source: 'lore',
    })
  }
  for (const l of lore.ladder ?? []) {
    inputs.push({
      kind: 'ladder', subject: l.term, key: `ladder:${l.term}`,
      value: String(l.level), chapter: l.firstChapter, note: `等级片 ${l.count} 次`, status: '已排阶梯', source: 'lore',
    })
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    for (const e of inputs) upsert(db, novelId, e)
    // P2-1：清理失效旧条目——只删本次分析来源（source ∈ 分析类）且本次未再出现的行，不误删手工行
    const keep = new Set(inputs.map((e) => `${e.kind}\u0000${e.key}`))
    const existing = db.prepare("SELECT id, kind, key, source FROM ledger_entry WHERE novel_id = ? AND source IN ('relation','arc','timeline','lore')").all(novelId) as unknown as Array<{ id: number; kind: string; key: string; source: string }>
    const del = db.prepare('DELETE FROM ledger_entry WHERE id = ?')
    for (const row of existing) {
      if (!keep.has(`${row.kind}\u0000${row.key}`)) del.run(row.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  const byKind = LEDGER_KINDS.map((k) => ({ kind: k, count: inputs.filter((e) => e.kind === k).length })).filter((x) => x.count > 0)
  const total = (db.prepare('SELECT COUNT(*) AS c FROM ledger_entry WHERE novel_id = ?').get(novelId) as { c: number }).c
  return { ok: true, total, byKind, durationMs: Date.now() - startedAt }
}
