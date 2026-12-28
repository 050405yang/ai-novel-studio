import type { DatabaseSync } from 'node:sqlite'
import { mapCandidate, type SettleCandidate } from './settleRunner.ts'
import { checkedChange, transaction } from './settleGuard.ts'
import { problem, textHash, type Change } from './settleChange.ts'
import { describeUndo, revertWrite } from './settleUndo.ts'

type Preview = Pick<Change, 'targetType' | 'targetId' | 'before' | 'after' | 'operation' | 'label'> & { revision: string }
export interface AdoptResult extends Preview {
  candidate: SettleCandidate
}

function candidate(db: DatabaseSync, novelId: number, id: number, status?: string) {
  const row = db.prepare('SELECT * FROM settle_candidate WHERE id = ? AND novel_id = ?').get(id, novelId)
  if (!row) throw problem(404, '候选不存在')
  const c = mapCandidate(row)
  if (status && c.status !== status) throw problem(409, '候选已处置，请刷新后查看')
  return c
}

function preview(c: SettleCandidate, change: Change): Preview {
  const { targetType, targetId, before, after, operation, label } = change
  const revision = textHash(JSON.stringify([c.id, c.result.round, c.result.guard, change]))
  return { targetType, targetId, before, after, operation, label, revision }
}

export function previewCandidate(db: DatabaseSync, novelId: number, id: number): Preview {
  const c = candidate(db, novelId, id)
  if (c.status === 'adopted') {
    // 历史记录始终展示采纳时的差异，不能把作者后续的修改显示为本次写入。
    const { before, after, label, operation, revision } = c.result
    return {
      targetType: c.targetType, targetId: c.targetId, before, after,
      label: String(label ?? '采纳记录'), revision: String(revision ?? ''),
      operation: operation === 'unchanged' ? operation : before == null ? 'insert' : 'update'
    }
  }
  if (c.status !== 'pending') throw problem(409, '候选已处置，请刷新后查看')
  return preview(c, checkedChange(db, c))
}

// 表和列只能来自本地 planChange 的固定映射，绝不执行模型或客户端传入的标识符。
function writeChange(db: DatabaseSync, novelId: number, change: Change) {
  const { targetType, targetId, operation, field, values } = change
  if (operation === 'unchanged') return targetId
  if (operation === 'update') {
    if (!field || !targetId) throw problem(409, '资料目标不完整')
    const updated = db.prepare(`UPDATE ${targetType} SET ${field} = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ?`)
      .run(values[field], targetId, novelId)
    if (updated.changes !== 1) throw problem(409, '目标资料已改变')
    return targetId
  }
  const names = Object.keys(values)
  const row = db.prepare(`INSERT INTO ${targetType} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(values))
  return Number(row.lastInsertRowid)
}

export function adoptCandidate(db: DatabaseSync, novelId: number, id: number, revision?: string): { ok: boolean; applied: AdoptResult } {
  return transaction(db, () => {
    const c = candidate(db, novelId, id, 'pending')
    const change = checkedChange(db, c)
    const diff = preview(c, change)
    if (revision !== undefined && revision !== diff.revision) throw problem(409, '预览已过期，请重新查看后再采纳')
    const targetId = writeChange(db, novelId, change)
    const undo = targetId && change.operation !== 'unchanged' ? describeUndo(db, c, change, targetId) : undefined
    const result = { ...c.result, ...diff, targetId, canUndo: !!undo, undo }
    // 一次确认只允许写入预览中的一处。不能顺便流转全书其他伏笔。
    db.prepare(`UPDATE settle_candidate SET status = 'adopted', decided_at = datetime('now'), decision_note = ?,
      target_type = ?, target_id = ?, result_json = ? WHERE id = ? AND novel_id = ? AND status = 'pending'`)
      .run(undo ? '已采纳' : '已有相同资料，未重复写入', change.targetType, targetId, JSON.stringify(result), id, novelId)
    return { ok: true, applied: { ...diff, targetId, candidate: candidate(db, novelId, id, 'adopted') } }
  })
}

export function undoCandidate(db: DatabaseSync, novelId: number, id: number) {
  return transaction(db, () => {
    const c = candidate(db, novelId, id, 'adopted')
    revertWrite(db, c)
    const { origin, guard, round } = c.result
    const result = { origin, guard, round: Number(round ?? 0) + 1 }
    db.prepare(`UPDATE settle_candidate SET status = 'pending', decided_at = NULL, decision_note = '已撤销采纳',
      target_type = '', target_id = NULL, result_json = ? WHERE id = ? AND novel_id = ? AND status = 'adopted'`)
      .run(JSON.stringify(result), id, novelId)
    return { ok: true, candidate: candidate(db, novelId, id, 'pending') }
  })
}

export function rejectCandidate(db: DatabaseSync, novelId: number, id: number, note: string) {
  const reason = String(note ?? '').trim()
  if (!reason) throw problem(400, '拒绝候选必须填写理由')
  return transaction(db, () => {
    candidate(db, novelId, id, 'pending')
    db.prepare(`UPDATE settle_candidate SET status = 'rejected', decided_at = datetime('now'), decision_note = ?
      WHERE id = ? AND novel_id = ? AND status = 'pending'`).run(reason.slice(0, 500), id, novelId)
    return { ok: true, candidate: candidate(db, novelId, id, 'rejected') }
  })
}

export function batchDecide(
  db: DatabaseSync,
  novelId: number,
  ids: number[],
  action: 'adopt' | 'reject',
  note = '',
  revisions?: Record<string, string>
): { ok: boolean; adopted: number[]; rejected: number[]; failed: Array<{ id: number; error: string }> } {
  const adopted: number[] = []
  const rejected: number[] = []
  const failed: Array<{ id: number; error: string }> = []
  for (const id of new Set(ids)) {
    try {
      if (action === 'adopt') {
        if (revisions && !revisions[id]) throw problem(409, '缺少此项预览，请重新查看')
        adoptCandidate(db, novelId, id, revisions?.[id])
        adopted.push(id)
      } else {
        rejectCandidate(db, novelId, id, note || '批量忽略')
        rejected.push(id)
      }
    } catch (err2) {
      failed.push({ id, error: err2 instanceof Error ? err2.message : String(err2) })
    }
  }
  return { ok: failed.length === 0, adopted, rejected, failed }
}
