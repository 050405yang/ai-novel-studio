import type { DatabaseSync } from 'node:sqlite'

type DbRow = Record<string, unknown>

export function listLexiconRows(db: DatabaseSync): DbRow[] {
  return db
    .prepare('SELECT id, text, kind, tags_json, note, source, created_at AS createdAt, updated_at AS updatedAt FROM lexicon_entry ORDER BY id')
    .all() as unknown as DbRow[]
}

export function upsertLexiconRows(db: DatabaseSync, rows: Array<{ id: string; text: string; kind: string; tagsJson: string; note: string; source: string }>): void {
  const insert = db.prepare(
    `INSERT INTO lexicon_entry (id, text, kind, tags_json, note, source)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET text=excluded.text, kind=excluded.kind, tags_json=excluded.tags_json, note=excluded.note, source=excluded.source, updated_at=datetime('now')`
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) insert.run(row.id, row.text, row.kind, row.tagsJson, row.note, row.source)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function deleteLexiconRow(db: DatabaseSync, id: string): boolean {
  return Number(db.prepare('DELETE FROM lexicon_entry WHERE id = ?').run(id).changes) > 0
}

export function listHotspotRows(db: DatabaseSync): DbRow[] {
  return db
    .prepare('SELECT id, title, source, date, category, url, tags_json, note, created_at AS createdAt, updated_at AS updatedAt FROM hotspot_card ORDER BY date DESC, id')
    .all() as unknown as DbRow[]
}

export function upsertHotspotRows(db: DatabaseSync, rows: Array<{ id: string; title: string; source: string; date: string; category: string; url: string; tagsJson: string; note: string }>): void {
  const insert = db.prepare(
    `INSERT INTO hotspot_card (id, title, source, date, category, url, tags_json, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title=excluded.title, source=excluded.source, date=excluded.date, category=excluded.category, url=excluded.url, tags_json=excluded.tags_json, note=excluded.note, updated_at=datetime('now')`
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) insert.run(row.id, row.title, row.source, row.date, row.category, row.url, row.tagsJson, row.note)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function deleteHotspotRow(db: DatabaseSync, id: string): boolean {
  return Number(db.prepare('DELETE FROM hotspot_card WHERE id = ?').run(id).changes) > 0
}
