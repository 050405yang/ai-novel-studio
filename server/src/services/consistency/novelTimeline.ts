/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelTimeline.ts —— 从 Studio 数据库读章节，跑时间线审计（只读）。
 *
 * P1 迁移：DSH suite_timeline 落到 Studio 的数据层适配。
 * 纪律：只读（SELECT），不改任何正文；零模型调用；同书同结果。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import { buildTimeline, type TimelineCharacterInput, type TimelineConflict, type TimelineResult } from './timeline'

export interface NovelTimelineReport extends TimelineResult {
  novelId: number
  checkedChapters: number
}

interface CharacterRow {
  name: string
  age: number | null
}

/**
 * @param db Studio DatabaseSync
 * @param novelId 书 id
 * @param options 可选：characters（角色年龄基准，默认从 character 表读）；toleranceDays/gapDays/maxConflicts/mode/era 透传
 */
export function analyzeNovelTimeline(
  db: DatabaseSync,
  novelId: number,
  options: {
    toleranceDays?: number
    gapDays?: number
    maxConflicts?: number
    mode?: 'check' | 'scan'
    era?: { year?: number; month?: number; day?: number }
    characters?: TimelineCharacterInput[]
    /** 复用调用方已按卷序/章序加载的章节行（长篇统一读取，避免每路分析器各读一次全书） */
    rows?: OrderedChapter[]
  } = {}
): NovelTimelineReport {
  const rows = options.rows ?? loadOrderedNovelChapters(db, novelId)

  const chapters = rows.map((r, i) => ({
    number: i + 1,
    title: r.title,
    text: r.content,
  }))

  let characters = options.characters
  if (!characters) {
    // character 表的年龄字段：仅当存在且有非空值时作为基准（表结构不含年龄时为空数组）
    characters = []
    try {
      const cols = db.prepare("PRAGMA table_info('character')").all() as Array<{ name: string }>
      const ageCol = cols.find((c) => c.name === 'age')
      if (ageCol) {
        const chs = db
          .prepare('SELECT name, age FROM character WHERE novel_id = ? AND age IS NOT NULL')
          .all(novelId) as unknown as CharacterRow[]
        characters = chs
          .filter((c) => c.name && Number.isFinite(Number(c.age)))
          .map((c) => ({ name: c.name, age: Number(c.age) }))
      }
    } catch {
      characters = []
    }
  }

  const result = buildTimeline({
    chapters,
    characters,
    toleranceDays: options.toleranceDays,
    gapDays: options.gapDays,
    maxConflicts: options.maxConflicts,
    mode: options.mode,
    era: options.era,
  })

  return { ...result, novelId, checkedChapters: chapters.length }
}

/** 冲突列表按严重度过滤（供路由查询参数使用）。 */
export function filterConflicts(conflicts: TimelineConflict[], level?: string): TimelineConflict[] {
  if (level !== 'block' && level !== 'warn' && level !== 'info') return conflicts
  return conflicts.filter((c) => c.level === level)
}
