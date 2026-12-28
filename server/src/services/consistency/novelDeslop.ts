/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelDeslop.ts —— 从 Studio 数据库读章节，跑「去 AI 味」改写工作台（只读）。
 *
 * P5 迁移：DSH style/deslop 落到 Studio。只诊断不改稿；brief 可直接交给作者/模型。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters } from './novelChapters'
import { compileDeslop, type DeslopResult } from './style/deslop'
import { suggestReplacement } from './proposals'

export interface NovelDeslopReport extends DeslopResult {
  novelId: number
  checkedChapters: number
}

export function analyzeNovelDeslop(
  db: DatabaseSync,
  novelId: number,
  options: { characters?: string[]; level?: string; chapterId?: number } = {}
): NovelDeslopReport {
  const rows = loadOrderedNovelChapters(db, novelId)
  const chapters = rows.map((r, i) => ({ id: r.id, number: i + 1, title: r.title, text: r.content }))

  let characters = options.characters
  if (!characters) {
    try {
      const rowsC = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
      characters = rowsC.map((c) => c.name).filter(Boolean)
    } catch {
      characters = []
    }
  }

  const result = compileDeslop({ chapters, characters, level: options.level, chapterId: options.chapterId })
  for (const ins of result.currentInstructions ?? []) {
    if (ins.quote && !suggestReplacement(ins.quote)) delete ins.quote
  }
  return { ...result, novelId, checkedChapters: chapters.length }
}
