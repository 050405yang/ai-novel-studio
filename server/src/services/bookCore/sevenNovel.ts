import type { DatabaseSync } from 'node:sqlite'
import { saveContractPart } from './contracts.ts'
import { sevenElementsParts, type SevenElementsInput } from '../inspire/inspirations.ts'

// 战役四（D170）：七要素建书（仅核心创意/主角欲望必填；其余留白合法）
export function createNovelFromElements(
  db: DatabaseSync,
  input: { title?: string; inspiration?: string; sevenElements: SevenElementsInput; inspirationId?: number }
): { id: number; title: string } {
  const el = input.sevenElements
  if (!String(el.coreIdea ?? '').trim()) throw Object.assign(new Error('核心创意（coreIdea）必填'), { status: 400 })
  if (!String(el.protagonistDesire ?? '').trim()) throw Object.assign(new Error('主角欲望（protagonistDesire）必填'), { status: 400 })
  const fallbackTitle = `未命名小说`
  const rawTitle = String(input.title ?? '').trim()
  const derived = `${String(el.coreIdea).trim().slice(0, 12)}`
  const title = rawTitle || derived || fallbackTitle
  const inspiration = String(input.inspiration ?? '').trim() || `${el.coreIdea}；主角欲望：${el.protagonistDesire}`
  const r = db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run(inspiration.slice(0, 2000), title.slice(0, 120))
  const novelId = Number(r.lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  for (const p of sevenElementsParts(el)) {
    saveContractPart(db, novelId, p.key, { body: p.body, state: p.state })
  }
  if (input.inspirationId) {
    db.prepare("UPDATE inspiration SET novel_id = ?, status = 'adopted', updated_at = datetime('now') WHERE id = ?").run(novelId, input.inspirationId)
  }
  return { id: novelId, title }
}
