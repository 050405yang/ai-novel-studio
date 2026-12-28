import type { DatabaseSync } from 'node:sqlite'
import { buildCraftCards, CRAFT_CARD_CATEGORIES } from '../../data/craftCards.ts'

// 战役四（D170）：写作知识卡（craft_card）入库 + 检索 TopK 3–8 + 写作上下文注入
export const CRAFT_CARDS_BLOCK_HEADER = '【写作知识卡（按相关性 TopK）】'

export function seedCraftCards(db: DatabaseSync): number {
  const cards = buildCraftCards()
  const insert = db.prepare(
    `INSERT OR IGNORE INTO craft_card
      (code, category, title, keywords, intend_phrases, genres_json, instruction, summary, detail, good_example, bad_example, pitfalls, extra_json, source, status, weight)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'builtin', 'active', ?)`
  )
  let added = 0
  for (const c of cards) {
    const r = insert.run(
      c.code, c.category, c.title, c.keywords, c.intendPhrases, JSON.stringify(c.genres),
      c.instruction, c.summary, c.detail, c.goodExample, c.badExample, c.pitfalls, c.weight
    )
    if (Number(r.changes) > 0) added += 1
  }
  return added
}

export interface CraftCard {
  id: number
  code: string
  category: string
  title: string
  keywords: string
  intendPhrases: string
  genres: string[]
  instruction: string
  summary: string
  detail: string
  goodExample: string
  badExample: string
  pitfalls: string
  source: string
  status: string
  weight: number
}

function parseArr(raw: unknown): string[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}
function mapCard(r: Record<string, unknown>): CraftCard {
  return {
    id: Number(r.id), code: String(r.code), category: String(r.category), title: String(r.title),
    keywords: String(r.keywords ?? ''), intendPhrases: String(r.intend_phrases ?? ''), genres: parseArr(r.genres_json),
    instruction: String(r.instruction ?? ''), summary: String(r.summary ?? ''), detail: String(r.detail ?? ''),
    goodExample: String(r.good_example ?? ''), badExample: String(r.bad_example ?? ''), pitfalls: String(r.pitfalls ?? ''),
    source: String(r.source ?? 'builtin'), status: String(r.status ?? 'active'), weight: Number(r.weight ?? 1)
  }
}

export function listCraftCards(db: DatabaseSync, opts: { q?: string; category?: string; limit?: number } = {}): CraftCard[] {
  const sets = ["status = 'active'"]
  const params: Array<string | number> = []
  if (opts.category) { sets.push('category = ?'); params.push(opts.category) }
  if (opts.q) {
    const like = `%${String(opts.q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    sets.push("(title LIKE ? ESCAPE '\\' OR keywords LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')")
    params.push(like, like, like, like)
  }
  const limit = Math.max(1, Math.min(200, Number(opts.limit ?? 50)))
  const rows = db.prepare(`SELECT * FROM craft_card WHERE ${sets.join(' AND ')} ORDER BY weight DESC, id LIMIT ?`).all(...params, limit) as Array<Record<string, unknown>>
  return rows.map(mapCard)
}

export function craftCardCategories(): Array<{ key: string; label: string; count: number }> {
  return CRAFT_CARD_CATEGORIES.map((c) => ({ key: c.key, label: c.label, count: 30 }))
}

/** 按关键词命中召回 TopK（3–8 条）；无命中返回空 */
export function recallCraftCards(db: DatabaseSync, query: string, limit = 5): CraftCard[] {
  const k = Math.max(3, Math.min(8, limit))
  const text = String(query ?? '')
  if (!text.trim()) return []
  const all = listCraftCards(db, { limit: 400 })
  const scored: Array<{ card: CraftCard; score: number }> = []
  for (const c of all) {
    let score = 0
    for (const part of c.keywords.split(/[,，、]/)) {
      const kw = part.trim()
      if (kw.length >= 2 && text.includes(kw)) score += kw.length >= 3 ? 3 : 2
    }
    const titleWords = c.title.split(/[ ·]/).filter((w) => w.length >= 2)
    for (const w of titleWords) if (text.includes(w)) score += 2
    if (c.summary && [...new Set(c.summary.match(/[\u4e00-\u9fff]{2}/g) ?? [])].some((bg) => text.includes(bg))) score += 1
    if (score > 0) scored.push({ card: c, score: score * c.weight })
  }
  scored.sort((a, b) => b.score - a.score || a.card.id - b.card.id)
  return scored.slice(0, k).map((s) => s.card)
}

export function craftCardsBlockForChapter(db: DatabaseSync, novelId: number, chapterId: number): string {
  try {
    const ch = db.prepare('SELECT title, summary, goal_json FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
      | { title: string; summary: string; goal_json: string } | undefined
    if (!ch) return ''
    const q = `${ch.title ?? ''} ${ch.summary ?? ''} ${ch.goal_json ?? ''}`
    const picked = recallCraftCards(db, q, 5)
    if (picked.length === 0) return ''
    const lines = picked.map((c) => `- 【${c.category}】${c.title}：${c.summary.slice(0, 90)}｜用法：${c.instruction.slice(0, 80)}`)
    return `${CRAFT_CARDS_BLOCK_HEADER}\n${lines.join('\n')}`
  } catch {
    return ''
  }
}
