import type { DatabaseSync } from 'node:sqlite'
import { buildGenreProfiles, type GenreProfileSeed } from '../../data/genreProfiles.ts'

// 战役四（D170）：题材 profile（15 canonical + 子类参数化五组参数）
export function seedGenreProfiles(db: DatabaseSync): number {
  const list = buildGenreProfiles()
  const insert = db.prepare(
    `INSERT OR IGNORE INTO genre_profile
      (genre_key, label, canonical, aliases_json, subtypes_json, hook_config_json, coolpoint_config_json, micropayoff_config_json, pacing_config_json, override_config_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  let added = 0
  for (const p of list) {
    const r = insert.run(
      p.genreKey, p.label, p.canonical, JSON.stringify(p.aliases), JSON.stringify(p.subtypes),
      JSON.stringify(p.hook), JSON.stringify(p.coolpoint), JSON.stringify(p.micropayoff),
      JSON.stringify(p.pacing), JSON.stringify(p.override)
    )
    if (Number(r.changes) > 0) added += 1
  }
  return added
}

export interface GenreProfile extends GenreProfileSeed {
  updatedAt?: string
}
function parse<T>(raw: unknown, fallback: T): T {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return (v ?? fallback) as T
  } catch {
    return fallback
  }
}
function mapRow(r: Record<string, unknown>): GenreProfile {
  return {
    genreKey: String(r.genre_key), label: String(r.label), canonical: String(r.canonical ?? r.genre_key),
    aliases: parse<string[]>(r.aliases_json, []), subtypes: parse<GenreProfileSeed['subtypes']>(r.subtypes_json, []),
    hook: parse<GenreProfileSeed['hook']>(r.hook_config_json, { types: [], strength: 0.8, chapterEndRequired: true, transitionExempt: 1 }),
    coolpoint: parse<GenreProfileSeed['coolpoint']>(r.coolpoint_config_json, { modes: [], densityPer10: 3, maxGap: 3 }),
    micropayoff: parse<GenreProfileSeed['micropayoff']>(r.micropayoff_config_json, { modes: [], everyChapters: 2 }),
    pacing: parse<GenreProfileSeed['pacing']>(r.pacing_config_json, { stallThreshold: 2, threadGapMax: 4, transitionMax: 2 }),
    override: parse<GenreProfileSeed['override']>(r.override_config_json, { allowExempt: true, debtMultiplier: 1.2, repayWindow: 6 }),
    updatedAt: String(r.updated_at ?? '')
  }
}

export function listGenreProfiles(db: DatabaseSync): GenreProfile[] {
  const rows = db.prepare('SELECT * FROM genre_profile ORDER BY genre_key').all() as Array<Record<string, unknown>>
  return rows.map(mapRow)
}

export function getGenreProfile(db: DatabaseSync, key: string): GenreProfile | null {
  const row = db.prepare('SELECT * FROM genre_profile WHERE genre_key = ? OR canonical = ?').get(key, key) as Record<string, unknown> | undefined
  return row ? mapRow(row) : null
}

export function updateGenreProfile(db: DatabaseSync, key: string, patch: Partial<GenreProfile>): GenreProfile | null {
  const cur = getGenreProfile(db, key)
  if (!cur) return null
  const next = { ...cur, ...patch, genreKey: cur.genreKey }
  db.prepare(
    `UPDATE genre_profile SET label = ?, aliases_json = ?, subtypes_json = ?, hook_config_json = ?, coolpoint_config_json = ?,
       micropayoff_config_json = ?, pacing_config_json = ?, override_config_json = ?, updated_at = datetime('now')
     WHERE genre_key = ?`
  ).run(
    next.label, JSON.stringify(next.aliases), JSON.stringify(next.subtypes), JSON.stringify(next.hook), JSON.stringify(next.coolpoint),
    JSON.stringify(next.micropayoff), JSON.stringify(next.pacing), JSON.stringify(next.override), cur.genreKey
  )
  return getGenreProfile(db, cur.genreKey)
}
