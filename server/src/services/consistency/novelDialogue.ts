/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelDialogue.ts —— 从 Studio 数据库读章节，跑对白工程审计（只读）。
 *
 * P4 迁移：DSH suite_dialogue 落到 Studio 的数据层适配。
 * 只读（SELECT），不改正文；零模型调用；同书同结果。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import { analyzeDialogue, type DialogueResult } from './dialogue'

export interface NovelDialogueReport extends DialogueResult {
  novelId: number
  checkedChapters: number
}

export function analyzeNovelDialogue(
  db: DatabaseSync,
  novelId: number,
  options: {
    characters?: string[]
    mode?: string
    maxReport?: number
    maxQuoteChars?: number
    runLines?: number
    flatAvg?: number
    minLines?: number
    swapWarn?: number
    minBorrow?: number
    /** 复用调用方已加载的章节行（见 novelTimeline） */
    rows?: OrderedChapter[]
  } = {}
): NovelDialogueReport {
  const rows = options.rows ?? loadOrderedNovelChapters(db, novelId)

  let characters = options.characters
  if (!characters) {
    try {
      const rowsC = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
      characters = rowsC.map((c) => c.name).filter(Boolean)
    } catch {
      characters = []
    }
  }

  const chapters = rows.map((r, i) => ({ number: i + 1, text: r.content }))
  const result = analyzeDialogue({
    chapters,
    characters,
    mode: options.mode,
    maxReport: options.maxReport,
    maxQuoteChars: options.maxQuoteChars,
    runLines: options.runLines,
    flatAvg: options.flatAvg,
    minLines: options.minLines,
    swapWarn: options.swapWarn,
    minBorrow: options.minBorrow,
  })
  return { ...result, novelId, checkedChapters: chapters.length }
}
