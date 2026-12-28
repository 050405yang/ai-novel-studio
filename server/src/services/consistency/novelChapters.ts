/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelChapters.ts —— 全书章节的统一读取层（按卷序 + 章序）。
 *
 * P2-2 修复（体检）：此前 7 个 novel*.ts 各自内联 `ORDER BY COALESCE(volume_id,0), id`，
 * 按卷 id 而非卷 order_index 排（卷重排后会乱序）；且 structuralCheck 一次调用重复读全书 6 次。
 * 统一走这里：SELECT id,title,content FROM chapter JOIN volume ORDER BY volume.order_index, chapter.id。
 */
import type { DatabaseSync } from 'node:sqlite'

export interface OrderedChapter {
  id: number
  title: string
  content: string
}

/** 读全书有正文的章节，按 卷 order_index → 章 id 排序。 */
export function loadOrderedNovelChapters(db: DatabaseSync, novelId: number): OrderedChapter[] {
  return db
    .prepare(
      `SELECT c.id, c.title, c.content
       FROM chapter c
       LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? AND c.content != ''
       ORDER BY COALESCE(v.order_index, 999999), c.id`
    )
    .all(novelId) as unknown as OrderedChapter[]
}

/** 只取 (id, content)，带章号数组 [{ number, title, text }]（1 起连续）。 */
export function loadOrderedChapterTexts(db: DatabaseSync, novelId: number): Array<{ number: number; title: string; text: string }> {
  return loadOrderedNovelChapters(db, novelId).map((r, i) => ({ number: i + 1, title: r.title, text: r.content }))
}
