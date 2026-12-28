/**
 * story/memory.ts —— 作者级（跨书）+ 本书级长期记忆（P0 熔炼，clean-room 重写）。
 *
 * 借鉴 webnovel-writer 的作者记忆（文风/决策/对话/灵感）与本书记忆分库、内容哈希去重、
 * 写前注入 + 写后从既有账本/事实沉淀的原则；落在本项目 SQLite（memory_entry，迁移 v31）：
 *   · owner='author' 记忆 novel_id=0（跨书共享）；owner='book' 记忆绑定 novel_id；
 *   · 同 owner+novel+kind+text_hash 唯一（upsert 幂等去重）；
 *   · 模型自动抽取留作后续 job，本轮提供手动记录 + 从 fact/ledger_entry 确定性同步；
 *   · 写前上下文可变区注入【长期记忆（作者偏好与本书决定）】（include key=memory，低优先可裁剪）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

export type MemoryOwner = 'author' | 'book'
export type MemoryLayer = 'book' | 'genre' | 'workflow'
export const MEMORY_LAYERS: MemoryLayer[] = ['book', 'genre', 'workflow']
export const MEMORY_LAYER_LABEL: Record<MemoryLayer, string> = {
  book: '本书决定与事实', genre: '题材记忆（跨书）', workflow: '写作流程记忆（跨书）'
}
export const AUTHOR_MEMORY_KINDS = ['style', 'decision', 'dialogue', 'idea'] as const
export const BOOK_MEMORY_KINDS = ['decision', 'fact', 'character', 'plot'] as const
export type MemoryKind = (typeof AUTHOR_MEMORY_KINDS)[number] | (typeof BOOK_MEMORY_KINDS)[number]

export const MEMORY_KIND_LABEL: Record<string, string> = {
  style: '文风', decision: '决策', dialogue: '对话', idea: '灵感',
  fact: '事实', character: '人物', plot: '剧情'
}

export interface MemoryEntry {
  id: number
  owner: MemoryOwner
  novelId: number
  kind: string
  text: string
  source: string
  chapterId: number | null
  status: string
  note: string
  layer: string
  createdAt: string
  updatedAt: string
}

interface MemoryRow {
  id: number
  owner: string
  novel_id: number
  kind: string
  text: string
  text_hash: string
  source: string
  chapter_id: number | null
  status: string
  note: string
  layer: string
  created_at: string
  updated_at: string
}

export function normalizeMemoryText(text: unknown): string {
  return String(text ?? '').replace(/\r\n/g, '\n').trim()
}

export function memoryTextHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32)
}

function toEntry(row: MemoryRow): MemoryEntry {
  return {
    id: row.id,
    owner: row.owner === 'author' ? 'author' : 'book',
    novelId: row.novel_id,
    kind: row.kind,
    text: row.text,
    source: row.source,
    chapterId: row.chapter_id,
    status: row.status,
    note: row.note,
    layer: String(row.layer ?? ''),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function bad(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}

export function listMemory(
  db: DatabaseSync,
  novelId: number,
  options: { owner?: string; kind?: string; layer?: string; limit?: number } = {}
): MemoryEntry[] {
  const owner = options.owner === 'author' || options.owner === 'book' ? options.owner : undefined
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 200))
  const where: string[] = ["status = 'active'", "((owner = 'author' AND novel_id = 0) OR (owner = 'book' AND novel_id = ?))"]
  const params: Array<string | number> = [novelId]
  if (owner === 'author') where.push("owner = 'author'")
  else if (owner === 'book') where.push("owner = 'book'")
  if (options.kind) {
    where.push('kind = ?')
    params.push(String(options.kind))
  }
  if (options.layer) {
    if (options.layer === 'book') where.push("layer IN ('', 'book')")
    else { where.push('layer = ?'); params.push(String(options.layer)) }
  }
  const rows = db
    .prepare(`SELECT * FROM memory_entry WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ?`)
    .all(...params, limit) as unknown as MemoryRow[]
  return rows.map(toEntry)
}

export function upsertMemory(
  db: DatabaseSync,
  novelId: number,
  input: { owner?: string; kind: string; text: string; source?: string; chapterId?: number | null; note?: string; layer?: string }
): { ok: boolean; entry: MemoryEntry } {
  const owner: MemoryOwner = input.owner === 'author' ? 'author' : 'book'
  const kind = String(input.kind ?? '').trim()
  const allowed: readonly string[] = owner === 'author' ? AUTHOR_MEMORY_KINDS : BOOK_MEMORY_KINDS
  if (!allowed.includes(kind)) throw bad(`${owner === 'author' ? '作者' : '本书'}记忆 kind 必须是 ${allowed.join('/')}`)
  const text = normalizeMemoryText(input.text)
  if (!text) throw bad('记忆内容不能为空')
  if (text.length > 2000) throw bad('单条记忆不能超过 2000 字')
  const hash = memoryTextHash(text)
  const storedNovelId = owner === 'author' ? 0 : novelId
  const layerRaw = String(input.layer ?? '').trim()
  if (layerRaw && !(MEMORY_LAYERS as string[]).includes(layerRaw)) throw bad(`记忆层必须是 ${MEMORY_LAYERS.join('/')}`)
  const layer = layerRaw || (owner === 'book' ? 'book' : '')
  const chapterId = input.chapterId === undefined || input.chapterId === null ? null : Number(input.chapterId)
  if (chapterId !== null && (!Number.isSafeInteger(chapterId) || chapterId <= 0)) throw bad('chapterId 必须为正整数')
  db.prepare(
    `INSERT INTO memory_entry (owner, novel_id, kind, text, text_hash, source, chapter_id, note, layer)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner, novel_id, kind, text_hash) DO UPDATE SET
       text = excluded.text, source = excluded.source, chapter_id = excluded.chapter_id,
       note = excluded.note, layer = excluded.layer, status = 'active', updated_at = datetime('now')`
  ).run(owner, storedNovelId, kind, text, hash, String(input.source ?? 'manual').slice(0, 80), chapterId, String(input.note ?? '').slice(0, 300), layer)
  const row = db
    .prepare('SELECT * FROM memory_entry WHERE owner = ? AND novel_id = ? AND kind = ? AND text_hash = ?')
    .get(owner, storedNovelId, kind, hash) as unknown as MemoryRow
  return { ok: true, entry: toEntry(row) }
}

export function deleteMemory(db: DatabaseSync, novelId: number, entryId: number): { ok: boolean; deleted: boolean } {
  if (!Number.isSafeInteger(entryId) || entryId <= 0) throw bad('entryId 必须为正整数')
  const res = db
    .prepare("DELETE FROM memory_entry WHERE id = ? AND ((owner = 'author' AND novel_id = 0) OR (owner = 'book' AND novel_id = ?))")
    .run(entryId, novelId)
  return { ok: true, deleted: Number(res.changes) > 0 }
}

/** 写后确定性沉淀：把已确认事实与账本（关系/弧线/承诺）同步为本书记忆（幂等去重）。 */
export function syncBookMemoryFromState(db: DatabaseSync, novelId: number): {
  ok: boolean
  facts: number
  ledger: number
  upserted: number
} {
  let facts = 0
  let ledger = 0
  let upserted = 0
  const factRows = db
    .prepare('SELECT id, content, chapter_id FROM fact WHERE novel_id = ? AND confirmed = 1 ORDER BY id LIMIT 80')
    .all(novelId) as Array<{ id: number; content: string; chapter_id: number | null }>
  for (const f of factRows) {
    const text = normalizeMemoryText(f.content)
    if (!text) continue
    facts += 1
    upsertMemory(db, novelId, { owner: 'book', kind: 'fact', text: text.slice(0, 500), source: `fact:${f.id}`, chapterId: f.chapter_id })
    upserted += 1
  }
  const ledgerRows = db
    .prepare(
      `SELECT id, kind, subject, object, value, chapter
       FROM ledger_entry WHERE novel_id = ? AND kind IN ('relation', 'pledge', 'arc') ORDER BY id LIMIT 60`
    )
    .all(novelId) as Array<{ id: number; kind: string; subject: string; object: string; value: string; chapter: number | null }>
  for (const l of ledgerRows) {
    const head = l.object ? `${l.subject} × ${l.object}` : l.subject
    const text = normalizeMemoryText(`${l.kind}：${head}${l.value ? ` — ${l.value}` : ''}`)
    if (!text || text.length < 3) continue
    ledger += 1
    upsertMemory(db, novelId, { owner: 'book', kind: 'plot', text: text.slice(0, 500), source: `ledger:${l.id}`, chapterId: null })
    upserted += 1
  }
  return { ok: true, facts, ledger, upserted }
}

export const MEMORY_BLOCK_HEADER = '【长期记忆（作者偏好与本书决定）】'

/** 按任务 kind 选择记忆层顺序（可解释；未知 kind 回落默认顺序） */
export function resolveMemoryLayers(taskKind?: string): { layers: MemoryLayer[]; reason: string } {
  const k = String(taskKind ?? '').toLowerCase()
  if (/draft|prose|write|chapter|rewrite|polish/.test(k)) {
    return { layers: ['workflow', 'genre', 'book'], reason: '写作类任务：先流程约束，再题材口径，最后本书事实' }
  }
  if (/plan|outline|volume|opening|direction|macro|brief/.test(k)) {
    return { layers: ['genre', 'workflow', 'book'], reason: '规划类任务：先题材读者预期，再流程口径，最后本书事实' }
  }
  if (/review|audit|check|settle|extract/.test(k)) {
    return { layers: ['workflow', 'book', 'genre'], reason: '审读/沉淀类任务：先流程口径，再本书事实，最后题材参考' }
  }
  return { layers: ['book', 'workflow', 'genre'], reason: '未指定任务类型：默认本书 → 流程 → 题材' }
}

/** 写前注入块：作者级（跨书偏好）+ 本书/题材/流程分层记忆，限量防挤占正文预算。 */
export function memoryBlockForNovel(db: DatabaseSync, novelId: number, { maxChars = 1800, taskKind = '' }: { maxChars?: number; taskKind?: string } = {}): string {
  try {
    const author = listMemory(db, novelId, { owner: 'author', limit: 8 })
    const { layers, reason } = resolveMemoryLayers(taskKind)
    const seen = new Set<number>()
    const layered = layers.map((layer) => ({
      layer,
      entries: listMemory(db, novelId, { owner: 'book', layer, limit: layer === 'book' ? 14 : 6 })
        .filter((e) => { if (seen.has(e.id)) return false; seen.add(e.id); return true })
    }))
    const total = author.length + layered.reduce((a, l) => a + l.entries.length, 0)
    if (total === 0) return ''
    const lines: string[] = [MEMORY_BLOCK_HEADER]
    lines.push(`- 取层顺序：${layers.join(' → ')}（${reason}）`)
    const pushList = (title: string, entries: MemoryEntry[]): void => {
      if (entries.length === 0) return
      if (lines.length > 1) lines.push('')
      lines.push(title)
      for (const e of entries) {
        const body = e.text.replace(/\s+/g, ' ').slice(0, 220)
        const line = `- [${MEMORY_KIND_LABEL[e.kind] ?? e.kind}] ${body}`
        if (lines.join('\n').length + line.length + 1 > maxChars) break
        lines.push(line)
      }
    }
    pushList('作者偏好（跨书，若与本书决定冲突以本书为准）：', author)
    for (const { layer, entries } of layered) {
      pushList(`${MEMORY_LAYER_LABEL[layer]}：`, entries)
    }
    return lines.join('\n')
  } catch {
    return ''
  }
}
