/**
 * story/materialRecall.ts —— 素材召回（词料库/热点库 → 写前上下文）。
 *
 * 词料/热点是全局素材库（不隶属某一本书），整库塞入提示词既超预算又会淹没正文要求；
 * 所以写前只注入「与本章相关」的条目：标签或词条原文出现在本章任务单文本
 * （标题 + 摘要 + 目标 JSON）里才算命中，没命中就不出现（零 token）。
 * 纯函数、离线、确定性：同一素材库 + 同一任务文本 → 同一的文本与顺序。
 */
import type { DatabaseSync } from 'node:sqlite'
import { listHotspots, listLexicon } from './materialsStore'
import { formatHotspotRecall, formatLexiconRecall } from './recall'
import type { HotspotCard } from './hotspot'
import type { LexiconEntry } from './lexicon'

/** 注入段起始标记（动态上下文 / 预算裁剪 / 上下文预览共用同一串） */
export const MATERIALS_BLOCK_HEADER = '【素材参考（词料/热点，按需择用）】'

const MIN_TERM = 2

export interface MaterialHit<T> {
  item: T
  /** 命中的标签或原文（去重，保持原顺序） */
  hits: string[]
  score: number
}

/** 在 query 里找出现的术语（大小写不敏感；短于 2 字的标签太泛，不参与命中） */
function hitTerms(terms: string[], q: string): string[] {
  const out: string[] = []
  for (const raw of terms) {
    const t = String(raw ?? '').trim()
    if (t.length < MIN_TERM) continue
    if (q.includes(t.toLowerCase()) && !out.includes(t)) out.push(t)
  }
  return out
}

/** 词料召回：词条原文出现在任务文本里（权重 2），标签命中（权重 1）。 */
export function recallLexiconForText<T extends LexiconEntry>(
  entries: T[],
  queryText: string,
  limit = 6
): Array<MaterialHit<T>> {
  const q = String(queryText ?? '').toLowerCase()
  if (!q.trim()) return []
  const cap = Math.max(1, Math.floor(limit))
  return entries
    .map((item) => {
      const textHits = hitTerms([item.text], q)
      const tagHits = hitTerms(item.tags ?? [], q)
      const hits = [...textHits, ...tagHits.filter((t) => !textHits.includes(t))]
      return { item, hits, score: textHits.length * 2 + tagHits.length }
    })
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    .slice(0, cap)
}

/** 热点召回：标签命中（权重 1），卡片标题整句出现在任务文本里（权重 2）。 */
export function recallHotspotsForText<T extends HotspotCard>(
  cards: T[],
  queryText: string,
  limit = 5
): Array<MaterialHit<T>> {
  const q = String(queryText ?? '').toLowerCase()
  if (!q.trim()) return []
  const cap = Math.max(1, Math.floor(limit))
  return cards
    .map((item) => {
      const titleHits = hitTerms([item.title], q)
      const tagHits = hitTerms(item.tags ?? [], q)
      const hits = [...titleHits, ...tagHits.filter((t) => !titleHits.includes(t))]
      return { item, hits, score: titleHits.length * 2 + tagHits.length }
    })
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    .slice(0, cap)
}

/** 组装注入块正文（无命中返回空串）。 */
export function buildMaterialsBlock<T extends LexiconEntry, H extends HotspotCard>(
  lexicon: T[],
  hotspots: H[],
  queryText: string,
  opts: { lexiconLimit?: number; hotspotLimit?: number } = {}
): string {
  const lex = recallLexiconForText(lexicon, queryText, opts.lexiconLimit ?? 6)
  const hot = recallHotspotsForText(hotspots, queryText, opts.hotspotLimit ?? 5)
  if (lex.length === 0 && hot.length === 0) return ''
  const parts: string[] = []
  if (lex.length > 0) {
    parts.push(`词料（可借用措辞，不必照抄）：\n${formatLexiconRecall(lex.map((h) => h.item))}`)
  }
  if (hot.length > 0) {
    parts.push(`热点（可择一化用，不必照搬）：\n${formatHotspotRecall(hot.map((h) => h.item))}`)
  }
  return parts.join('\n')
}

/** 写前注入用：本章素材参考块（没有命中时返回空串）。chapterId 为章节 DB id。 */
export function materialsBlockForChapter(db: DatabaseSync, novelId: number, chapterId: number): string {
  try {
    const ch = db
      .prepare('SELECT title, summary, goal_json FROM chapter WHERE id = ? AND novel_id = ?')
      .get(chapterId, novelId) as { title?: string | null; summary?: string | null; goal_json?: string | null } | undefined
    if (!ch) return ''
    const query = `${ch.title ?? ''} ${ch.summary ?? ''} ${ch.goal_json ?? ''}`
    const body = buildMaterialsBlock(listLexicon(db), listHotspots(db), query)
    return body ? `${MATERIALS_BLOCK_HEADER}\n${body}` : ''
  } catch {
    return ''
  }
}
