/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelLore.ts —— 从 Studio 数据库读章节，跑设定一致性审计（只读）。
 *
 * P2 迁移：DSH suite_lore 落到 Studio 的数据层适配。
 * 只读（SELECT），不改正文；零模型调用；同书同结果。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import { analyzeLore, type LoreResult } from './lore'

export interface NovelLoreReport extends LoreResult {
  novelId: number
  checkedChapters: number
}

export function analyzeNovelLore(
  db: DatabaseSync,
  novelId: number,
  options: {
    terms?: string[]
    aliases?: Record<string, string>
    ladder?: string[]
    mode?: string
    minCount?: number
    tolerance?: number
    flood?: number
    maxReport?: number
    /** 复用调用方已加载的章节行（见 novelTimeline） */
    rows?: OrderedChapter[]
  } = {}
): NovelLoreReport {
  const rows = options.rows ?? loadOrderedNovelChapters(db, novelId)

  const chapters = rows.map((r, i) => ({ number: i + 1, title: r.title, text: r.content }))
  const result = analyzeLore({
    chapters,
    terms: options.terms,
    aliases: options.aliases,
    ladder: options.ladder,
    mode: options.mode,
    minCount: options.minCount,
    tolerance: options.tolerance,
    flood: options.flood,
    maxReport: options.maxReport,
  })
  return { ...result, novelId, checkedChapters: chapters.length }
}
