import type { DatabaseSync } from 'node:sqlite'

// 战役二（D168）：章节补充材料（作者手工补充，写入 chapter_material 并注入写作上下文）
export function supplementBlockForChapter(db: DatabaseSync, novelId: number, chapterId: number): string {
  try {
    const rows = db
      .prepare('SELECT section_key, content FROM chapter_material WHERE novel_id = ? AND chapter_id = ? ORDER BY id LIMIT 20')
      .all(novelId, chapterId) as Array<{ section_key: string; content: string }>
    if (rows.length === 0) return ''
    const lines = rows.map((r) => `- [${r.section_key}] ${String(r.content).slice(0, 800)}`)
    return `【补充材料（作者手工补充，必须参考）】\n${lines.join('\n')}`
  } catch {
    return ''
  }
}
