/**
 * story/hotspot.ts —— 热点库纯函数核心（素材层：热点卡片）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/story/hotspot.mjs。
 * 纯函数、不联网；只收卡片级摘要；三项必填 title/source/date（YYYY-MM-DD 真实日期）。
 */
import { text, list, strings } from './shared'

export const HOTSPOT_TITLE_MAX = 120
export const HOTSPOT_SOURCE_MAX = 120
export const HOTSPOT_URL_MAX = 300
export const HOTSPOT_CATEGORIES = ['title', 'society', 'meme', 'history', 'other']
const CATEGORY_MAX = 20
const NOTE_MAX = 300
const TAG_MAX = 24
const TAGS_MAX = 12
const ID_MAX = 60

export const HOTSPOT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function isHotspotDate(value: unknown): value is string {
  if (typeof value !== 'string' || !HOTSPOT_DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export interface HotspotCard {
  id: string
  title: string
  source: string
  date: string
  category: string
  url: string
  tags: string[]
  note: string
}

export function normalizeHotspots(cards: unknown): HotspotCard[] {
  const used = new Set<string>()
  return list<Record<string, unknown>>(cards)
    .filter((c) => c && typeof c === 'object' && !Array.isArray(c))
    .map((card, index) => {
      const base = text(card.id, ID_MAX) || `hot-${String(index + 1).padStart(4, '0')}`
      let id = base
      let suffix = 2
      while (used.has(id)) id = `${base}-${suffix++}`
      used.add(id)
      const tags = [...new Set(strings(card.tags).map((t) => text(t, TAG_MAX)).filter(Boolean))].slice(0, TAGS_MAX)
      return {
        id,
        title: text(card.title, HOTSPOT_TITLE_MAX + 1),
        source: text(card.source, HOTSPOT_SOURCE_MAX + 1),
        date: text(card.date, 24),
        category: text(card.category, CATEGORY_MAX) || 'other',
        url: text(card.url, HOTSPOT_URL_MAX + 1),
        tags,
        note: text(card.note, NOTE_MAX),
      }
    })
}

export interface HotspotProblem {
  code: string
  id?: string
  max?: number
  date?: string
  category?: string
}

export function validateHotspots(cards: unknown): { ok: boolean; problems: HotspotProblem[] } {
  const rows = list<Record<string, unknown>>(cards)
  const problems: HotspotProblem[] = []
  const seen = new Set<string>()
  for (const card of rows) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) { problems.push({ code: 'HOTSPOT_ENTRY_INVALID' }); continue }
    if (typeof card.id !== 'string' || !card.id) { problems.push({ code: 'HOTSPOT_ID_REQUIRED' }); continue }
    if (seen.has(card.id)) problems.push({ code: 'HOTSPOT_ID_DUPLICATE', id: card.id })
    seen.add(card.id)
    if (typeof card.title !== 'string' || !card.title.trim()) problems.push({ code: 'HOTSPOT_TITLE_REQUIRED', id: card.id })
    else if (card.title.length > HOTSPOT_TITLE_MAX) problems.push({ code: 'HOTSPOT_TITLE_TOO_LONG', id: card.id, max: HOTSPOT_TITLE_MAX })
    if (typeof card.source !== 'string' || !card.source.trim()) problems.push({ code: 'HOTSPOT_SOURCE_REQUIRED', id: card.id })
    else if (card.source.length > HOTSPOT_SOURCE_MAX) problems.push({ code: 'HOTSPOT_SOURCE_TOO_LONG', id: card.id, max: HOTSPOT_SOURCE_MAX })
    if (typeof card.date !== 'string' || !card.date.trim()) problems.push({ code: 'HOTSPOT_DATE_REQUIRED', id: card.id })
    else if (!isHotspotDate(card.date)) problems.push({ code: 'HOTSPOT_DATE_INVALID', id: card.id, date: card.date })
    if (!HOTSPOT_CATEGORIES.includes(String(card.category))) problems.push({ code: 'HOTSPOT_CATEGORY_INVALID', id: card.id, category: String(card.category) })
    if (typeof card.url === 'string' && card.url) {
      if (card.url.length > HOTSPOT_URL_MAX) problems.push({ code: 'HOTSPOT_URL_TOO_LONG', id: card.id, max: HOTSPOT_URL_MAX })
      else if (!/^https?:\/\/\S+$/i.test(card.url)) problems.push({ code: 'HOTSPOT_URL_INVALID', id: card.id })
    }
  }
  return { ok: problems.length === 0, problems }
}

export interface ParsedHotspotLine {
  title: string
  source: string
  date: string
  tags: string[]
  note: string
}

/** 粘贴导入解析（纯文本，不联网）：每行一条 `标题 | 来源 | 日期 | 标签 | 备注`。 */
export function parseHotspotLines(raw: unknown): ParsedHotspotLine[] {
  const out: ParsedHotspotLine[] = []
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const parts = s.split(/[|｜]/).map((p) => p.trim())
    const [title = '', source = '', date = '', tags = '', ...rest] = parts
    out.push({
      title,
      source,
      date,
      tags: tags ? tags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean) : [],
      note: rest.join(' | ').trim(),
    })
  }
  return out
}

export interface HotspotRecall {
  rows: HotspotCard[]
  total: number
  windowed: number
  limit: number
}

export function recallHotspots(cards: unknown, opts: { tags?: unknown; query?: string; since?: string; until?: string; category?: string; limit?: number } = {}): HotspotRecall {
  const wanted = strings(opts.tags).map((t) => t.toLowerCase())
  const wantCat = HOTSPOT_CATEGORIES.includes(String(opts.category)) ? String(opts.category) : ''
  const q = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : ''
  const from = isHotspotDate(opts.since) ? opts.since : ''
  const to = isHotspotDate(opts.until) ? opts.until : ''
  const n = Number(opts.limit)
  const cap = Math.min(30, Math.max(1, Number.isFinite(n) ? Math.floor(n) : 8))
  const inWindow = normalizeHotspots(cards).filter((c) =>
    (!from || (isHotspotDate(c.date) && c.date >= from))
    && (!to || (isHotspotDate(c.date) && c.date <= to)))
  const rows = inWindow
    .map((c) => {
      const hay = [c.title, c.source, c.note, ...c.tags].join('\n').toLowerCase()
      const hitTags = wanted.filter((t) => c.tags.some((x) => x.toLowerCase() === t)).length
      return { c, hitTags, hitQuery: q ? hay.includes(q) : false }
    })
    .filter(({ c, hitTags, hitQuery }) =>
      (!wanted.length || hitTags > 0) && (!q || hitQuery) && (!wantCat || c.category === wantCat)
      && (!from || (isHotspotDate(c.date) && c.date >= from))
      && (!to || (isHotspotDate(c.date) && c.date <= to)))
    .sort((a, b) => (a.c.date < b.c.date ? 1 : a.c.date > b.c.date ? -1 : 0)
      || b.hitTags - a.hitTags
      || (a.c.title < b.c.title ? -1 : a.c.title > b.c.title ? 1 : 0))
  return { rows: rows.slice(0, cap).map((r) => r.c), total: rows.length, windowed: inWindow.length, limit: cap }
}
