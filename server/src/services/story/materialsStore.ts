/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/materialsStore.ts —— 素材库（词料库/热点库）的 DB 读写层。
 *
 * P6 迁移：把 DSH 的 story/lexicon 与 story/hotspot 纯函数接到 Studio SQLite。
 * 纪律：表是全局素材库（不隶属某一本书）；写入走校验（问题非空整批拒写），不静默截断。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  normalizeLexiconEntries, validateLexiconEntries, recallLexicon, parseLexiconLines,
  type LexiconEntry, type LexiconProblem, type LexiconRecall,
} from './lexicon'
import {
  normalizeHotspots, validateHotspots, parseHotspotLines, recallHotspots,
  type HotspotCard, type HotspotProblem, type HotspotRecall,
} from './hotspot'
import { formatLexiconRecall, formatHotspotRecall } from './recall'
import {
  deleteHotspotRow,
  deleteLexiconRow,
  listHotspotRows,
  listLexiconRows,
  upsertHotspotRows,
  upsertLexiconRows,
} from './materialsRepository'

export interface LexiconRow extends LexiconEntry {
  createdAt: string
  updatedAt: string
}

export interface HotspotRow extends HotspotCard {
  createdAt: string
  updatedAt: string
}

function parseTags(json: string): string[] {
  try {
    const v = JSON.parse(json || '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function listLexicon(db: DatabaseSync): LexiconRow[] {
  const rows = listLexiconRows(db) as Array<{ id: string; text: string; kind: string; tags_json: string; note: string; source: string; createdAt: string; updatedAt: string }>
  return rows.map((r) => ({ id: r.id, text: r.text, kind: r.kind, tags: parseTags(r.tags_json), note: r.note, source: r.source, createdAt: r.createdAt, updatedAt: r.updatedAt }))
}

/** 批量导入（先归一化再校验；有问题整批拒写，返回 problems）。 */
export function importLexicon(db: DatabaseSync, entries: unknown): { ok: boolean; imported: number; problems: LexiconProblem[] } {
  const normalized = normalizeLexiconEntries(entries)
  const v = validateLexiconEntries(normalized)
  if (!v.ok) return { ok: false, imported: 0, problems: v.problems }
  upsertLexiconRows(db, normalized.map((e) => ({ ...e, tagsJson: JSON.stringify(e.tags) })))
  return { ok: true, imported: normalized.length, problems: [] }
}

export function deleteLexicon(db: DatabaseSync, id: string): boolean {
  return deleteLexiconRow(db, id)
}

/** 粘贴导入：解析纯文本行 → 补 id / 归一类型 → 校验 → 写入（有问题整批拒写）。 */
export function importLexiconText(db: DatabaseSync, raw: string): { ok: boolean; imported: number; problems: LexiconProblem[] } {
  return importLexicon(db, parseLexiconLines(raw))
}

export function recallLexiconStore(db: DatabaseSync, opts: { tags?: unknown; kind?: string; query?: string; limit?: number } = {}): LexiconRecall & { text: string } {
  const r = recallLexicon(listLexicon(db), opts)
  return { ...r, text: formatLexiconRecall(r.rows) }
}

export function listHotspots(db: DatabaseSync): HotspotRow[] {
  const rows = listHotspotRows(db) as Array<{ id: string; title: string; source: string; date: string; category: string; url: string; tags_json: string; note: string; createdAt: string; updatedAt: string }>
  return rows.map((r) => ({ id: r.id, title: r.title, source: r.source, date: r.date, category: r.category, url: r.url, tags: parseTags(r.tags_json), note: r.note, createdAt: r.createdAt, updatedAt: r.updatedAt }))
}

export function importHotspots(db: DatabaseSync, cards: unknown): { ok: boolean; imported: number; problems: HotspotProblem[] } {
  const normalized = normalizeHotspots(cards)
  const v = validateHotspots(normalized)
  if (!v.ok) return { ok: false, imported: 0, problems: v.problems }
  upsertHotspotRows(db, normalized.map((c) => ({ ...c, tagsJson: JSON.stringify(c.tags) })))
  return { ok: true, imported: normalized.length, problems: [] }
}

/** 粘贴导入：解析纯文本行 → 补 id/分类归一 → 校验 → 写入。 */
export function importHotspotsText(db: DatabaseSync, raw: string): { ok: boolean; imported: number; problems: HotspotProblem[] } {
  return importHotspots(db, parseHotspotLines(raw))
}

export function deleteHotspot(db: DatabaseSync, id: string): boolean {
  return deleteHotspotRow(db, id)
}

export function recallHotspotsStore(db: DatabaseSync, opts: { tags?: unknown; query?: string; since?: string; until?: string; category?: string; limit?: number } = {}): HotspotRecall & { text: string } {
  const r = recallHotspots(listHotspots(db), opts)
  return { ...r, text: formatHotspotRecall(r.rows) }
}
