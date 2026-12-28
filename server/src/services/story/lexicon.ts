/**
 * story/lexicon.ts —— 词料库纯函数核心（素材层：词/短语/句/名物/灵感，只存摘录不写正文）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/story/lexicon.mjs。
 * 约束：只收摘录级短条目（text ≤ 200 字，超长拒写不静默截断）；稳定 id、去重加后缀。
 */
import { text, list, strings } from './shared'

export const LEXICON_KINDS = ['word', 'phrase', 'sentence', 'name', 'idea']
export const LEXICON_TEXT_MAX = 200
const NOTE_MAX = 300
const SOURCE_MAX = 120
const TAG_MAX = 24
const TAGS_MAX = 12
const ID_MAX = 60

export interface LexiconEntry {
  id: string
  text: string
  kind: string
  tags: string[]
  note: string
  source: string
}

export interface LexiconProblem {
  code: string
  id?: string
  max?: number
}

export function normalizeLexiconEntries(entries: unknown): LexiconEntry[] {
  const used = new Set<string>()
  return list<Record<string, unknown>>(entries)
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
    .map((entry, index) => {
      const base = text(entry.id, ID_MAX) || `lex-${String(index + 1).padStart(4, '0')}`
      let id = base
      let suffix = 2
      while (used.has(id)) id = `${base}-${suffix++}`
      used.add(id)
      const tags = [...new Set(strings(entry.tags).map((t) => text(t, TAG_MAX)).filter(Boolean))].slice(0, TAGS_MAX)
      return {
        id,
        text: text(entry.text, LEXICON_TEXT_MAX + 1),
        kind: LEXICON_KINDS.includes(String(entry.kind)) ? String(entry.kind) : 'word',
        tags,
        note: text(entry.note, NOTE_MAX),
        source: text(entry.source, SOURCE_MAX),
      }
    })
}

export function validateLexiconEntries(entries: unknown): { ok: boolean; problems: LexiconProblem[] } {
  const rows = list<Record<string, unknown>>(entries)
  const problems: LexiconProblem[] = []
  const seen = new Set<string>()
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problems.push({ code: 'LEXICON_ENTRY_INVALID' }); continue }
    if (typeof entry.id !== 'string' || !entry.id) { problems.push({ code: 'LEXICON_ID_REQUIRED' }); continue }
    if (seen.has(entry.id)) problems.push({ code: 'LEXICON_ID_DUPLICATE', id: entry.id })
    seen.add(entry.id)
    if (typeof entry.text !== 'string' || !entry.text.trim()) problems.push({ code: 'LEXICON_TEXT_REQUIRED', id: entry.id })
    else if (entry.text.length > LEXICON_TEXT_MAX) problems.push({ code: 'LEXICON_TEXT_TOO_LONG', id: entry.id, max: LEXICON_TEXT_MAX })
  }
  return { ok: problems.length === 0, problems }
}

export interface LexiconRecall {
  rows: LexiconEntry[]
  total: number
  limit: number
}

export function recallLexicon(entries: unknown, opts: { tags?: unknown; kind?: string; query?: string; limit?: number } = {}): LexiconRecall {
  const wanted = strings(opts.tags).map((t) => t.toLowerCase())
  const k = typeof opts.kind === 'string' && LEXICON_KINDS.includes(opts.kind) ? opts.kind : ''
  const q = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : ''
  const n = Number(opts.limit)
  const cap = Math.min(30, Math.max(1, Number.isFinite(n) ? Math.floor(n) : 8))
  const rows = normalizeLexiconEntries(entries)
    .filter((e) => !k || e.kind === k)
    .map((e) => {
      const hay = [e.text, e.note, e.source, ...e.tags].join('\n').toLowerCase()
      const hitTags = wanted.filter((t) => e.tags.some((x) => x.toLowerCase() === t)).length
      return { e, hitTags, hitQuery: q ? hay.includes(q) : false }
    })
    .filter(({ hitTags, hitQuery }) => (!wanted.length || hitTags > 0) && (!q || hitQuery))
    .sort((a, b) => b.hitTags - a.hitTags || (a.e.text < b.e.text ? -1 : a.e.text > b.e.text ? 1 : 0))
  return { rows: rows.slice(0, cap).map((r) => r.e), total: rows.length, limit: cap }
}

export interface ParsedLexiconLine {
  text: string
  kind: string
  tags: string[]
  source: string
  note: string
}

const KIND_ALIASES: Record<string, string> = {
  词: 'word',
  词条: 'word',
  短语: 'phrase',
  词组: 'phrase',
  句: 'sentence',
  句子: 'sentence',
  名物: 'name',
  名字: 'name',
  名称: 'name',
  灵感: 'idea',
  点子: 'idea'
}

/** 粘贴导入解析（纯文本，不联网）：每行一条 `词条 | 类型 | 标签 | 来源 | 备注`（后四项可省略）。 */
export function parseLexiconLines(raw: unknown): ParsedLexiconLine[] {
  const out: ParsedLexiconLine[] = []
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const parts = s.split(/[|｜]/).map((p) => p.trim())
    const [entry = '', kindRaw = '', tags = '', source = '', ...rest] = parts
    const kindKey = kindRaw.toLowerCase()
    out.push({
      text: entry,
      kind: KIND_ALIASES[kindRaw] ?? (LEXICON_KINDS.includes(kindKey) ? kindKey : 'word'),
      tags: tags ? tags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean) : [],
      source,
      note: rest.join(' | ').trim(),
    })
  }
  return out
}
