/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelStyle.ts —— 从 Studio 数据库读章节，跑文风体检（只读）。
 *
 * P5 迁移：DSH style（二十维指纹/基线偏离/AI 味离散命中/跨章收尾装置）落到 Studio。
 * 纪律：只读（SELECT）、零模型调用、同书同结果；不输出分数、不排 AI 概率。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import { analyzeStyle, type Baseline, type StyleResult } from './style'

export interface NovelStyleReport extends StyleResult {
  novelId: number
  checkedChapters: number
}

export function analyzeNovelStyle(
  db: DatabaseSync,
  novelId: number,
  options: {
    mode?: string
    characters?: string[]
    baseline?: Baseline
    syncChapters?: number
    minSync?: number
    maxReport?: number
    /** 复用调用方已加载的章节行（见 novelTimeline） */
    rows?: OrderedChapter[]
  } = {}
): NovelStyleReport {
  const rows = options.rows ?? loadOrderedNovelChapters(db, novelId)
  const chapters = rows.map((r, i) => ({ number: i + 1, title: r.title, text: r.content }))

  let characters = options.characters
  if (!characters) {
    try {
      const rowsC = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
      characters = rowsC.map((c) => c.name).filter(Boolean)
    } catch {
      characters = []
    }
  }

  const result = analyzeStyle({
    chapters,
    characters,
    baseline: options.baseline,
    mode: options.mode,
    syncChapters: options.syncChapters,
    minSync: options.minSync,
    maxReport: options.maxReport,
  })
  return { ...result, novelId, checkedChapters: chapters.length }
}
