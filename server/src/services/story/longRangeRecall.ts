/**
 * story/longRangeRecall.ts —— 长篇前文摘要检索（800 章目标补强，零模型、确定性）。
 *
 * 现状：写前上下文只带最近 3 章摘要（getChapterSummary）与最近 12 章正文 few-shot（chapterRetrieval）；
 * 800 章时中前段的伏笔/人物复现缺少轻量召回（只能靠 foreshadow/fact 账本）。
 * 本模块：把已写章节（有正文）的摘要（标题+摘要）建 TF-IDF 索引，按本章任务单召回最相关的 3 章
 * （排除当前章与最近 3 个已写章——它们已由【前文回顾】覆盖），渲染为【前文摘要检索（按相关性）】段。
 * 缓存：按 DatabaseSync 隔离 WeakMap；每次仅读 800 行小字段算内容指纹，摘要未变即命中缓存；
 * 仅新增计划章（空正文）不会重建索引。
 */
import type { DatabaseSync } from 'node:sqlite'
import { TfidfRetriever } from '../retrieval'

export const LONG_RECAP_HEADER = '【前文摘要检索（按相关性）】'

interface SummaryRow {
  id: number
  title: string
  summary: string
  ord: number
}

interface RecallCache {
  rev: string
  retriever: TfidfRetriever
  indexed: Array<{ id: number; title: string; summary: string }>
}

const recallCache = new WeakMap<DatabaseSync, Map<number, RecallCache>>()
const RECALL_CACHE_MAX = 8
const TOP_K = 3
const RECENT_SKIP = 3

function fnv(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

function loadWrittenRows(db: DatabaseSync, novelId: number): SummaryRow[] {
  return db
    .prepare(
      `SELECT c.id, c.title, c.summary, COALESCE(v.order_index, 999999) AS ord
       FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? AND c.content != ''
       ORDER BY COALESCE(v.order_index, 999999), c.id`
    )
    .all(novelId) as unknown as SummaryRow[]
}

function signatureOf(rows: SummaryRow[]): string {
  let h = 0x811c9dc5
  const mix = (n: number): void => { h = Math.imul(h ^ (n >>> 0), 0x01000193) >>> 0 }
  mix(rows.length)
  for (const r of rows) {
    mix(fnv(String(r.id)))
    mix(fnv(String(r.title ?? '')))
    mix(fnv(String(r.summary ?? '')))
  }
  return String(h)
}

function getIndex(db: DatabaseSync, novelId: number, rows: SummaryRow[]): { cache: RecallCache; rev: string } {
  const rev = signatureOf(rows)
  let perDb = recallCache.get(db)
  if (!perDb) {
    perDb = new Map()
    recallCache.set(db, perDb)
  }
  const hit = perDb.get(novelId)
  if (hit && hit.rev === rev) {
    perDb.delete(novelId)
    perDb.set(novelId, hit)
    return { cache: hit, rev }
  }
  const indexed = rows
    .filter((r) => String(r.summary ?? '').trim().length > 0)
    .map((r) => ({ id: Number(r.id), title: String(r.title ?? ''), summary: String(r.summary ?? '') }))
  const retriever = new TfidfRetriever()
  retriever.indexNow(indexed.map((r) => ({ id: r.id, title: r.title, content: r.summary })))
  const entry: RecallCache = { rev, retriever, indexed }
  perDb.delete(novelId)
  perDb.set(novelId, entry)
  if (perDb.size > RECALL_CACHE_MAX) {
    const oldest = perDb.keys().next().value
    if (oldest !== undefined) perDb.delete(oldest)
  }
  return { cache: entry, rev }
}

/**
 * 当前章之前的旧章节摘要召回（排除最近 RECENT_SKIP 个已写章与当前章之后）。
 * 没有足够候选或无命中时返回空串（零 token）。
 */
export function longRangeRecallForChapter(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  opts: { query?: string; topK?: number; recentSkip?: number } = {}
): string {
  try {
    const cur = db
      .prepare(
        `SELECT c.id, COALESCE(v.order_index, 999999) AS ord
         FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
         WHERE c.novel_id = ? AND c.id = ?`
      )
      .get(novelId, chapterId) as { id: number; ord: number } | undefined
    if (!cur) return ''

    const rows = loadWrittenRows(db, novelId)
    const prior = rows.filter((r) => r.ord < cur.ord || (r.ord === cur.ord && Number(r.id) < Number(cur.id)))
    const skip = Math.max(0, opts.recentSkip ?? RECENT_SKIP)
    const cutoff = prior.length - skip
    if (cutoff <= 0) return ''
    const allowedRows = prior.slice(0, cutoff)
    const allowed = new Set(allowedRows.map((r) => Number(r.id)))
    const { cache } = getIndex(db, novelId, rows)
    const candidateCount = cache.indexed.reduce((n, r) => n + (allowed.has(r.id) ? 1 : 0), 0)
    if (candidateCount === 0) return ''

    let query = String(opts.query ?? '').trim()
    if (!query) {
      const ch = db
        .prepare('SELECT title, summary, goal_json FROM chapter WHERE id = ? AND novel_id = ?')
        .get(chapterId, novelId) as { title?: string; summary?: string; goal_json?: string } | undefined
      query = `${ch?.title ?? ''} ${ch?.summary ?? ''} ${ch?.goal_json ?? ''}`.trim()
    }
    if (!query) return ''

    const topK = Math.max(1, opts.topK ?? TOP_K)
    // 全书摘要规模 ~800 条：打分全量后在允许集合里取 topK（避免最近章/未来章挤占召回名额）
    const hits = cache.retriever.searchNow(query, cache.indexed.length || 1)
      .filter((h) => allowed.has(Number(h.id)))
      .slice(0, topK)
    if (hits.length === 0) return ''
    const lines = hits.map((h) => {
      const summary = String(h.content ?? '').replace(/\s+/g, ' ').slice(0, 140)
      return `- 《${h.title || '未命名'}》：${summary}`
    })
    return `${LONG_RECAP_HEADER}\n${lines.join('\n')}`
  } catch {
    return ''
  }
}
