import type { DatabaseSync } from 'node:sqlite'

// 战役二（D168）：章节生命周期状态机（planned → outlined → drafted → reviewed → polished → settled）
export const CHAPTER_STAGES = ['planned', 'outlined', 'drafted', 'reviewed', 'polished', 'settled'] as const
export type ChapterStage = (typeof CHAPTER_STAGES)[number]

export const STAGE_LABELS: Record<ChapterStage, string> = {
  planned: '已规划',
  outlined: '已细化',
  drafted: '已写正文',
  reviewed: '已审读',
  polished: '已润色',
  settled: '已沉淀'
}

export const ALLOWED_TRANSITIONS: Record<ChapterStage, ChapterStage[]> = {
  planned: ['outlined', 'drafted'],
  outlined: ['drafted', 'planned'],
  drafted: ['reviewed', 'outlined'],
  reviewed: ['polished', 'drafted'],
  polished: ['settled', 'reviewed', 'drafted'],
  settled: ['drafted']
}

export interface StageHistoryEntry {
  from: string
  to: string
  at: string
  by: string
  reason?: string
}

export interface StageState {
  chapterId: number
  stage: ChapterStage
  history: StageHistoryEntry[]
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}
function notFound(message: string): Error {
  return Object.assign(new Error(message), { status: 404 })
}
function stageError(message: string, code = 'STAGE_TRANSITION_INVALID'): Error {
  return Object.assign(new Error(message), { status: 409, code })
}

export function stageFromStatus(status: string): ChapterStage {
  if (status === 'done') return 'settled'
  if (status === 'reviewed') return 'reviewed'
  if (status === 'written' || status === 'imported') return 'drafted'
  return 'planned'
}

export function isLegalTransition(from: ChapterStage, to: ChapterStage): boolean {
  if (from === to) return true
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false
}

export function parseHistory(raw: unknown): StageHistoryEntry[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? (v as StageHistoryEntry[]) : []
  } catch {
    return []
  }
}

export function getChapterStage(db: DatabaseSync, chapterId: number): StageState {
  const row = db.prepare('SELECT stage, stage_history_json FROM chapter WHERE id = ?').get(chapterId) as
    | { stage: string; stage_history_json: string }
    | undefined
  if (!row) throw notFound('章节不存在')
  const stage = (CHAPTER_STAGES as readonly string[]).includes(String(row.stage))
    ? (row.stage as ChapterStage)
    : 'planned'
  return { chapterId, stage, history: parseHistory(row.stage_history_json) }
}

export function setChapterStage(
  db: DatabaseSync,
  chapterId: number,
  to: ChapterStage,
  opts: { by?: string; reason?: string } = {}
): StageState {
  if (!(CHAPTER_STAGES as readonly string[]).includes(String(to))) {
    throw badRequest(`stage 必须是 ${CHAPTER_STAGES.join('/')}`)
  }
  const cur = getChapterStage(db, chapterId)
  if (cur.stage === to) return cur
  if (!isLegalTransition(cur.stage, to)) {
    throw stageError(`章节阶段不能从 ${cur.stage} 直接变为 ${to}（允许：${ALLOWED_TRANSITIONS[cur.stage].join('/') || '无'}）`)
  }
  const entry: StageHistoryEntry = {
    from: cur.stage,
    to,
    at: new Date().toISOString(),
    by: String(opts.by ?? 'system').slice(0, 40),
    ...(opts.reason ? { reason: String(opts.reason).slice(0, 200) } : {})
  }
  const history = [...cur.history, entry].slice(-100)
  db.prepare("UPDATE chapter SET stage = ?, stage_history_json = ?, updated_at = datetime('now') WHERE id = ?").run(
    to, JSON.stringify(history), chapterId
  )
  return { chapterId, stage: to, history }
}

/** 写入路径守卫：按事件推进阶段（内容写入→drafted；审读完成→reviewed；沉淀→settled）；目标已达成/不回退时不报错 */
export function advanceStageSafely(
  db: DatabaseSync,
  chapterId: number,
  to: ChapterStage,
  opts: { by?: string; reason?: string } = {}
): StageState {
  const cur = getChapterStage(db, chapterId)
  const order = CHAPTER_STAGES.indexOf(cur.stage)
  const target = CHAPTER_STAGES.indexOf(to)
  if (target < 0 || cur.stage === to) return cur
  // 允许跨级推进：若目标在更后，直接补一条合法链（如 planned→drafted 允许）
  if (target > order && isLegalTransition(cur.stage, to)) return setChapterStage(db, chapterId, to, opts)
  if (target > order) {
    // 跨级：通过合法路径推进（最多两跳）
    let state = cur
    const path = computePath(cur.stage, to)
    for (const step of path) state = setChapterStage(db, chapterId, step, opts)
    return state
  }
  return cur
}

function computePath(from: ChapterStage, to: ChapterStage): ChapterStage[] {
  const queue: ChapterStage[][] = [[from]]
  const seen = new Set<string>([from])
  while (queue.length > 0) {
    const path = queue.shift()!
    const last = path[path.length - 1]
    for (const next of ALLOWED_TRANSITIONS[last] ?? []) {
      if (next === to) return [...path.slice(1), next]
      if (!seen.has(next)) {
        seen.add(next)
        queue.push([...path, next])
      }
    }
  }
  return []
}

/** 启动/迁移回填：旧数据按 status 推导 stage（不重复写历史） */
export function backfillChapterStages(db: DatabaseSync): number {
  const rows = db.prepare('SELECT id, status, stage FROM chapter').all() as Array<{ id: number; status: string; stage: string }>
  let changed = 0
  for (const r of rows) {
    const derived = stageFromStatus(r.status)
    if (r.stage === derived) continue
    const order = CHAPTER_STAGES.indexOf(r.stage as ChapterStage)
    const dOrder = CHAPTER_STAGES.indexOf(derived)
    if (order < 0 || r.stage === 'planned' || (dOrder >= 0 && order < dOrder)) {
      db.prepare('UPDATE chapter SET stage = ? WHERE id = ?').run(derived, r.id)
      changed += 1
    }
  }
  return changed
}
