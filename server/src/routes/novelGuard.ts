import type { DatabaseSync } from 'node:sqlite'
import type { Response } from 'express'

/** 校验 :novelId 参数：非法 → 400；不存在 → 404；合法返回 id。 */
export function guardNovel(db: DatabaseSync, rawId: string | string[], res: Response): number | null {
  const novelId = Number(rawId)
  if (!Number.isSafeInteger(novelId) || novelId <= 0) {
    res.status(400).json({ error: 'novelId 必须为正整数' })
    return null
  }
  if (!db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId)) {
    res.status(404).json({ error: 'novel not found' })
    return null
  }
  return novelId
}
