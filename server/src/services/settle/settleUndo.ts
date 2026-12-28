import type { DatabaseSync } from 'node:sqlite'
import { problem, textHash, type Change } from './settleChange.ts'
import type { SettleCandidate } from './settleRunner.ts'

const tables = new Map([
  ['chapter_summary', 'chapter'], ['character_update', 'character'],
  ['world_entry_new', 'world_entry'], ['world_fact', 'world_fact'],
  ['character_new', 'character'], ['character_relation', 'character_relation'],
  ['timeline_event', 'timeline_event'], ['foreshadow', 'foreshadow'],
  ['memory_entry', 'memory_entry'], ['state_delta', 'state_delta']
])

function fieldFor(c: SettleCandidate) {
  if (c.kind === 'chapter_summary') return 'summary'
  if (c.kind !== 'character_update') return
  const field = String(c.payload.field ?? 'background')
  if (!['background', 'goal', 'weakness', 'personality'].includes(field)) throw problem(409, '无法识别原始资料字段')
  return field
}

// 新增资料删除前必须对比整行。字段更新仅还原本次改动，保留作者对其他字段的编辑。
function stamp(db: DatabaseSync, c: SettleCandidate, table: string, id: number, before: unknown) {
  const field = fieldFor(c)
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND novel_id = ?`).get(id, c.novelId)
  if (!row) throw problem(409, '找不到采纳时的资料，已停止撤销')
  const data = field ? [row.name ?? row.title, field, row[field]] : row
  return textHash(JSON.stringify([c.id, c.novelId, c.kind, table, id, before, data]))
}

export function describeUndo(db: DatabaseSync, c: SettleCandidate, change: Change, id: number) {
  return stamp(db, c, change.targetType, id, change.before)
}

function ensureUnreferenced(db: DatabaseSync, c: SettleCandidate, table: string, id: number) {
  // 即便旧库中有错误归属的关联行，也不得触发 SQLite 的级联删除。
  if (table === 'world_entry' && db.prepare('SELECT 1 FROM world_fact WHERE entry_id = ? LIMIT 1').get(id)) {
    throw problem(409, '该条目已有关联事实，撤销会删除事实，已保留资料')
  }
  if (table === 'character' && db.prepare('SELECT 1 FROM character_relation WHERE from_id = ? OR to_id = ? LIMIT 1').get(id, id)) {
    throw problem(409, '该角色已有角色关系，撤销会删除关系，已保留资料')
  }
  if (db.prepare(`SELECT 1 FROM settle_candidate WHERE novel_id = ? AND id <> ?
    AND status IN ('adopted', 'merged') AND target_type = ? AND target_id = ? LIMIT 1`)
    .get(c.novelId, c.id, table, id)) {
    throw problem(409, '已有其他采纳记录引用这条资料，已停止撤销')
  }
}

export function revertWrite(db: DatabaseSync, c: SettleCandidate) {
  const table = tables.get(c.kind)
  const id = c.targetId
  const { undo, before, canUndo, operation } = c.result
  const field = fieldFor(c)
  if (!table || c.targetType !== table || !id || !undo || canUndo !== true || operation !== (field ? 'update' : 'insert')) {
    throw problem(409, '没有可安全撤销的写入记录')
  }
  if (stamp(db, c, table, id, before) !== undo) {
    throw problem(409, '采纳后资料已修改，已保留最新内容，不能自动撤销')
  }
  if (field) {
    if (typeof before !== 'string') throw problem(409, '缺少采纳前的内容，已停止撤销')
    db.prepare(`UPDATE ${table} SET ${field} = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ?`)
      .run(before, id, c.novelId)
  } else {
    ensureUnreferenced(db, c, table, id)
    db.prepare(`DELETE FROM ${table} WHERE id = ? AND novel_id = ?`).run(id, c.novelId)
  }
}
