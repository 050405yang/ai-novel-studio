/**
 * story/hookChain.ts —— 章尾钩子链：上一章钩子类型 → 本章写前提示（钩子十三式：不连续同型）。
 * 只读、零模型；钩子归类走 consistency/quality/engine 的 classifyHook（启发式，线索不是判决）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { classifyHook, HOOK_KIND_LABELS, type HookKind } from '../consistency/quality/engine'

export const HOOK_HINT_HEADER = '【上一章章尾钩子】'

interface ChapterRow {
  id: number
  title: string
  content: string
}

const SUGGESTABLE: HookKind[] = [
  'reveal', 'crisis', 'unfinished', 'identity', 'dilemma', 'clue',
  'deadline', 'threat', 'vanish', 'subtext', 'image', 'echo', 'blank'
]

/** 按卷序 → 章序取上一章（有正文的）章尾钩子，生成写前提示；本章没有上一章正文时返回空串。 */
export function previousHookHint(db: DatabaseSync, novelId: number, chapterId: number): string {
  // 长篇纪律：只按索引取当前章的排序键与上一章，禁止把全书正文读进内存再 findIndex（800 章时 ~60ms/次）
  const cur = db
    .prepare(
      `SELECT c.id, COALESCE(v.order_index, 999999) AS ord
       FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? AND c.id = ?`
    )
    .get(novelId, chapterId) as { id: number; ord: number } | undefined
  if (!cur) return ''
  const prev = db
    .prepare(
      `SELECT c.id, c.title, c.content
       FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? AND TRIM(c.content) != '' AND c.id != ?
         AND (
           COALESCE(v.order_index, 999999) < ?
           OR (COALESCE(v.order_index, 999999) = ? AND c.id < ?)
         )
       ORDER BY COALESCE(v.order_index, 999999) DESC, c.id DESC
       LIMIT 1`
    )
    .get(novelId, cur.id, cur.ord, cur.ord, cur.id) as ChapterRow | undefined
  if (!prev) return ''

  const hook = classifyHook(prev.content, 220)
  const title = prev.title || '未命名'
  if (hook.kind === 'none') {
    return `${HOOK_HINT_HEADER}\n上一章《${title}》章尾未识别出可归类的钩子——本章请给出明确钩子（十三式任选其一，别用总结/升华收尾）。`
  }
  const alts = SUGGESTABLE.filter((k) => k !== hook.kind).map((k) => HOOK_KIND_LABELS[k])
  return [
    HOOK_HINT_HEADER,
    `上一章《${title}》章尾钩子：${hook.label}（例：「${hook.excerpt.slice(-36)}」）`,
    `本章钩子请换型：不要连续两章用「${hook.label}」；可换：${alts.join(' / ')}。`
  ].join('\n')
}
