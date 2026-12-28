import type { DatabaseSync } from 'node:sqlite'

// 战役三（D169）：风格样本（7 场景，各 0–N 条；生成时按本章场景抽样 3–5 条注入上下文）
export const STYLE_SCENE_TYPES = [
  { key: 'dialogue', label: '对话' },
  { key: 'battle', label: '战斗' },
  { key: 'environment', label: '环境' },
  { key: 'psychology', label: '心理' },
  { key: 'narrative', label: '叙事推进' },
  { key: 'emotional', label: '情感爆发' },
  { key: 'suspense', label: '悬疑' }
] as const
export const STYLE_SCENE_KEYS = STYLE_SCENE_TYPES.map((s) => s.key)
export const STYLE_SAMPLE_BLOCK_HEADER = '【风格样本（7 场景抽样，仅作语感参考）】'

export interface StyleSample {
  id: number
  novelId: number
  chapterId: number | null
  sceneType: string
  text: string
  score: number
  tags: string[]
  source: string
  createdAt: string
}

function err(status: number, message: string): Error {
  return Object.assign(new Error(message), { status })
}
function parseTags(v: unknown): string[] {
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v
    return Array.isArray(x) ? x.map(String) : []
  } catch {
    return []
  }
}
function mapSample(r: Record<string, unknown>): StyleSample {
  return {
    id: Number(r.id), novelId: Number(r.novel_id), chapterId: r.chapter_id == null ? null : Number(r.chapter_id),
    sceneType: String(r.scene_type ?? 'narrative'), text: String(r.text ?? ''), score: Number(r.score ?? 0),
    tags: parseTags(r.tags_json), source: String(r.source ?? 'manual'), createdAt: String(r.created_at ?? '')
  }
}

export function listStyleSamples(db: DatabaseSync, novelId: number, sceneType?: string): StyleSample[] {
  const rows = (sceneType
    ? db.prepare('SELECT * FROM style_sample WHERE novel_id = ? AND scene_type = ? ORDER BY score DESC, id DESC').all(novelId, sceneType)
    : db.prepare('SELECT * FROM style_sample WHERE novel_id = ? ORDER BY score DESC, id DESC').all(novelId)) as Array<Record<string, unknown>>
  return rows.map(mapSample)
}

export function addStyleSample(
  db: DatabaseSync,
  novelId: number,
  input: { sceneType: string; text: string; chapterId?: number | null; score?: number; tags?: string[]; source?: string }
): StyleSample {
  if (!STYLE_SCENE_KEYS.includes(String(input.sceneType) as never)) {
    throw err(400, `sceneType 必须是 ${STYLE_SCENE_KEYS.join('/')}`)
  }
  const text = String(input.text ?? '').trim()
  if (!text) throw err(400, '样本文本不能为空')
  if (input.chapterId != null) {
    const ch = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(input.chapterId, novelId)
    if (!ch) throw err(404, '章节不存在')
  }
  const rid = db.prepare(
    `INSERT INTO style_sample (novel_id, chapter_id, scene_type, text, score, tags_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(novelId, input.chapterId ?? null, input.sceneType, text.slice(0, 5000), Number(input.score ?? 0), JSON.stringify(input.tags ?? []), String(input.source ?? 'manual').slice(0, 40))
  return mapSample(db.prepare('SELECT * FROM style_sample WHERE id = ?').get(Number(rid.lastInsertRowid)) as Record<string, unknown>)
}

export function rateStyleSample(db: DatabaseSync, novelId: number, id: number, score: number): StyleSample {
  const r = db.prepare('UPDATE style_sample SET score = ? WHERE id = ? AND novel_id = ?').run(Number(score) || 0, id, novelId)
  if (Number(r.changes) === 0) throw err(404, '风格样本不存在')
  return mapSample(db.prepare('SELECT * FROM style_sample WHERE id = ?').get(id) as Record<string, unknown>)
}

export function deleteStyleSample(db: DatabaseSync, novelId: number, id: number): { ok: boolean; deleted: boolean } {
  const r = db.prepare('DELETE FROM style_sample WHERE id = ? AND novel_id = ?').run(id, novelId)
  return { ok: true, deleted: Number(r.changes) > 0 }
}

/** 按本章标题/摘要/目标猜场景类型（确定性关键词） */
export function detectSceneType(text: string): string {
  const t = String(text ?? '')
  if (/打斗|交手|战斗|厮杀|剑光|刀|拳|冲锋/.test(t)) return 'battle'
  if (/对话|谈判|争吵|质问|问话/.test(t)) return 'dialogue'
  if (/线索|秘密|疑案|悬疑|真相|跟踪|诡异|失踪/.test(t)) return 'suspense'
  if (/哭|崩溃|怒吼|告白|爆发|痛苦|绝望|激动/.test(t)) return 'emotional'
  if (/犹豫|心想|回忆|沉思|内心|盘算/.test(t)) return 'psychology'
  if (/雨|雪|黄昏|清晨|街|山|风|灯笼|夜/.test(t)) return 'environment'
  return 'narrative'
}

export function pickStyleSamples(db: DatabaseSync, novelId: number, sceneType: string, limit = 4): StyleSample[] {
  const max = Math.max(3, Math.min(5, limit))
  const preferred = listStyleSamples(db, novelId, sceneType)
  const all = listStyleSamples(db, novelId)
  const out: StyleSample[] = []
  const seen = new Set<number>()
  for (const s of [...preferred, ...all]) {
    if (seen.has(s.id)) continue
    seen.add(s.id)
    out.push(s)
    if (out.length >= max) break
  }
  return out
}

export function styleSampleBlockForChapter(db: DatabaseSync, novelId: number, chapterId: number): string {
  try {
    const ch = db.prepare('SELECT title, summary, goal_json FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
      | { title: string; summary: string; goal_json: string } | undefined
    if (!ch) return ''
    const sceneType = detectSceneType(`${ch.title} ${ch.summary} ${ch.goal_json}`)
    const picked = pickStyleSamples(db, novelId, sceneType, 4)
    if (picked.length === 0) return ''
    const labelOf = (k: string): string => STYLE_SCENE_TYPES.find((s) => s.key === k)?.label ?? k
    const lines = picked.map((s) => `- [${labelOf(s.sceneType)}] ${s.text.replace(/\s+/g, ' ').slice(0, 180)}`)
    return `${STYLE_SAMPLE_BLOCK_HEADER}\n${lines.join('\n')}`
  } catch {
    return ''
  }
}
