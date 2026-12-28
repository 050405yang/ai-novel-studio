import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ChapterSaveConflict } from './chapterSave'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** 只按同书同次操作防重。同名另建、旧客户端无编号创建均独立。 */
export function createChapter(
  db: DatabaseSync, novelId: number, input: { title: string; volumeId?: number | null; operationId?: string }
): { id: number; replayed?: true } {
  const title = input.title.trim() || '未命名章节'
  const volumeId = input.volumeId ?? null
  const key = input.operationId && 'chapter-create:v1:' + digest(input.operationId)
  const hash = key && 'cc1:' + digest(JSON.stringify([novelId, title, volumeId]))
  db.exec('BEGIN IMMEDIATE')
  try {
    if (!db.prepare('SELECT 1 FROM novel WHERE id=?').get(novelId)) {
      throw Object.assign(new Error('novel not found'), { status: 404 })
    }
    if (key) {
      // 同一张 v42 回执表还存有正文保存及版本计数，两个字段都要核对。
      const prior = db.prepare(`SELECT c.id, r.request_hash FROM chapter c
        JOIN chapter_save_receipt r ON c.id = r.chapter_id
        WHERE c.novel_id = ? AND r.operation_id = ? AND r.request_hash GLOB 'cc1:*'`)
        .get(novelId, key) as { id: number; request_hash: string } | undefined
      if (prior) {
        if (prior.request_hash !== hash) throw new ChapterSaveConflict('OPERATION_ID_REUSED')
        db.exec('COMMIT')
        return { id: prior.id, replayed: true }
      }
    }
    if (volumeId !== null && !db.prepare('SELECT 1 FROM volume WHERE id=? AND novel_id=?').get(volumeId, novelId)) {
      throw Object.assign(new Error('卷不存在'), { status: 400 })
    }
    const rid = db.prepare(
      "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, '', '{}', '', 'planned')"
    ).run(novelId, volumeId, title)
    const id = Number(rid.lastInsertRowid)
    if (key && hash) {
      db.prepare('INSERT INTO chapter_save_receipt (chapter_id, operation_id, request_hash) VALUES (?, ?, ?)')
        .run(id, key, hash)
    }
    db.exec('COMMIT')
    return { id }
  } catch (error) {
    if (db.isTransaction !== false) db.exec('ROLLBACK')
    throw error
  }
}
