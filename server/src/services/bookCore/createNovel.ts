import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { resolveNovelTitle } from '../novelTitle'
import { createNovelFromElements } from './sevenNovel'

export const sevenElementsSchema = z.object({
  coreIdea: z.string().min(1).max(500),
  protagonistDesire: z.string().min(1).max(500),
  coreConflict: z.string().max(500).optional(),
  worldHook: z.string().max(500).optional(),
  tone: z.string().max(200).optional(),
  sellingPoint: z.string().max(500).optional(),
  forbidden: z.string().max(500).optional()
})

export const createNovelSchema = z.object({
  inspiration: z.string().min(1).max(2000).optional(),
  title: z.string().max(120).optional(),
  inspirationId: z.number().int().positive().optional(),
  sevenElements: sevenElementsSchema.optional(),
  constraints: z.array(z.object({
    id: z.string().trim().min(1),
    text: z.string().trim().min(1),
    level: z.enum(['must', 'should']),
    enabled: z.boolean(),
    createdAt: z.string().min(1),
    keyword: z.string().optional(),
    replaceWith: z.string().optional()
  })).optional()
})

type NewNovel = z.infer<typeof createNovelSchema>
type CreatedNovel = { id: number; title: string }

function createBase(db: DatabaseSync, input: NewNovel): CreatedNovel {
  if (input.sevenElements) {
    return createNovelFromElements(db, { ...input, sevenElements: input.sevenElements })
  }
  if (!input.inspiration) throw Object.assign(new Error('inspiration 或 sevenElements 必填'), { status: 400 })
  const title = resolveNovelTitle(input.title, input.inspiration)
  const result = db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run(input.inspiration, title)
  const id = Number(result.lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(id)
  if (input.inspirationId) {
    db.prepare("UPDATE inspiration SET novel_id = ?, status = 'adopted', updated_at = datetime('now') WHERE id = ?")
      .run(id, input.inspirationId)
  }
  return { id, title }
}

/** 仅当作品、世界、契约、灵感归属与作者约束均已写入，才允许进入新书工作区。 */
export function createNovel(db: DatabaseSync, input: NewNovel): CreatedNovel {
  db.exec('SAVEPOINT create_novel')
  try {
    const created = createBase(db, input)
    if (input.constraints?.length) {
      db.prepare('UPDATE novel SET constraints_json = ? WHERE id = ?').run(JSON.stringify(input.constraints), created.id)
    }
    db.exec('RELEASE create_novel')
    return created
  } catch (error) {
    db.exec('ROLLBACK TO create_novel; RELEASE create_novel')
    throw error
  }
}
