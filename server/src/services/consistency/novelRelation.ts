/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelRelation.ts —— 从 Studio 数据库读章节，跑人物关系审计（只读）。
 *
 * P2 迁移：DSH suite_relation 落到 Studio 的数据层适配。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import { analyzeRelation, type RelationResult } from './relation'

export interface NovelRelationReport extends RelationResult {
  novelId: number
  checkedChapters: number
}

export function analyzeNovelRelation(
  db: DatabaseSync,
  novelId: number,
  options: {
    characters?: string[]
    mode?: string
    window?: number
    minLines?: number
    trendSegments?: number
    focusPairs?: number
    /** 复用调用方已加载的章节行（见 novelTimeline） */
    rows?: OrderedChapter[]
  } = {}
): NovelRelationReport {
  const rows = options.rows ?? loadOrderedNovelChapters(db, novelId)

  // 人物名单默认取 character 表（书内角色名）
  let characters = options.characters
  if (!characters) {
    try {
      const rowsC = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
      characters = rowsC.map((c) => c.name).filter(Boolean)
    } catch {
      characters = []
    }
  }

  const chapters = rows.map((r, i) => ({ number: i + 1, title: r.title, text: r.content }))
  const result = analyzeRelation({
    chapters,
    characters,
    mode: options.mode,
    window: options.window,
    minLines: options.minLines,
    trendSegments: options.trendSegments,
    focusPairs: options.focusPairs,
  })
  return { ...result, novelId, checkedChapters: chapters.length }
}
