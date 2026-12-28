// 战役六（D175）：按段修稿合同（[1]..[N] replace/insert_after/delete；skipped 需理由/证据；作者总体指导不可 skipped）
// 机制参考：Pagekin services/workflows/commands/refine-from-review.command.ts:45-100（GPL-3.0，仅「按段动作 + 跳过需理由 + 保真/长度约束」思路，未复制代码/文案）
import type { DatabaseSync } from 'node:sqlite'
import { checkFidelity } from '../polish/fidelity.ts'
import { persistSnapshotVersion } from '../chapterGeneration/persistence.ts'
import { advanceStageSafely } from '../settle/stage.ts'
import { hashContent } from './identity.ts'

export interface DraftUnit { index: number; text: string; start: number; end: number }
export interface RevisionInstruction {
  target: number
  action: 'replace' | 'insert_after' | 'delete'
  text: string
  linked: string[]
  reason: string
  skipped: boolean
  evidence: string
}
export interface RevisionContract { authorGuidance: string; authorGuidanceSkipped: boolean; instructions: RevisionInstruction[] }
export interface ContractIssue { code: string; message: string; index?: number }
export interface LengthReport { before: number; after: number; ratio: number; inRange: boolean; minRatio: number; maxRatio: number }

export const MIN_REVISION_RATIO = 0.7
export const MAX_REVISION_RATIO = 1.3
const ACTIONS = ['replace', 'insert_after', 'delete'] as const

export function splitDraftUnits(content: string): DraftUnit[] {
  const text = String(content ?? '')
  const out: DraftUnit[] = []
  const re = /[^\n]+(?:\n(?!\s*\n)[^\n]*)*/g
  let m: RegExpExecArray | null
  let idx = 0
  while ((m = re.exec(text)) !== null) {
    if (!m[0].trim()) continue
    idx += 1
    out.push({ index: idx, text: m[0], start: m.index, end: m.index + m[0].length })
  }
  return out
}

function parseTarget(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw
  if (typeof raw === 'string') {
    const m = raw.trim().match(/^\[?\s*(\d+)\s*\]?$/)
    if (m) { const n = Number(m[1]); return n > 0 ? n : null }
  }
  return null
}

export function normalizeRevisionContract(raw: unknown): { contract: RevisionContract; shapeErrors: ContractIssue[] } {
  const issues: ContractIssue[] = []
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!obj) {
    return { contract: { authorGuidance: '', authorGuidanceSkipped: false, instructions: [] }, shapeErrors: [{ code: 'EMPTY_CONTRACT', message: '修稿合同必须是 JSON 对象' }] }
  }
  let guidance = ''
  let guidanceSkipped = false
  const g = obj.authorGuidance ?? obj.author_guidance ?? obj.guidance
  if (typeof g === 'string') guidance = g.trim()
  else if (g && typeof g === 'object') {
    const go = g as Record<string, unknown>
    guidance = String(go.text ?? go.content ?? '').trim()
    guidanceSkipped = go.skipped === true || go.skipped === 1 || go.skipped === 'true'
  }
  if (guidanceSkipped) {
    issues.push({ code: 'AUTHOR_GUIDANCE_SKIPPED', message: '作者总体指导不可跳过（skipped 被拒）' })
  }
  const listRaw = Array.isArray(obj.instructions) ? obj.instructions : Array.isArray(obj.segments) ? obj.segments : []
  const instructions: RevisionInstruction[] = []
  listRaw.forEach((it, i) => {
    const o = it && typeof it === 'object' ? (it as Record<string, unknown>) : {}
    const targetRaw = o.target ?? o.segment ?? o.unit ?? o.index
    const target = parseTarget(targetRaw)
    if (target === null) issues.push({ code: 'INVALID_TARGET', message: `第 ${i + 1} 条指令 target 必须是段落编号（1..N 或 [n]）`, index: i })
    const action = String(o.action ?? '').trim()
    if (!(ACTIONS as readonly string[]).includes(action)) issues.push({ code: 'INVALID_ACTION', message: `第 ${i + 1} 条指令 action 必须是 replace/insert_after/delete`, index: i })
    const skipped = o.skipped === true || o.skipped === 1 || o.skipped === 'true'
    const text = String(o.text ?? o.content ?? o.replacement ?? '').trim()
    const reason = String(o.reason ?? '').trim()
    const evidence = String(o.evidence ?? o.evidenceQuote ?? '').trim()
    const linkedRaw = o.linked ?? o.linkedFindings ?? []
    const linked = Array.isArray(linkedRaw) ? linkedRaw.map(String).filter(Boolean) : typeof linkedRaw === 'string' && linkedRaw.trim() ? [linkedRaw.trim()] : []
    if (!skipped && (action === 'replace' || action === 'insert_after') && !text) {
      issues.push({ code: 'MISSING_TEXT', message: `第 ${i + 1} 条 ${action} 指令缺少 text`, index: i })
    }
    if (skipped && reason.length < 2 && !evidence) {
      issues.push({ code: 'SKIP_REASON_REQUIRED', message: `第 ${i + 1} 条跳过指令必须带 reason 或 evidence`, index: i })
    }
    instructions.push({
      target: target ?? 0, action: (ACTIONS as readonly string[]).includes(action) ? (action as RevisionInstruction['action']) : 'replace',
      text, linked, reason, skipped, evidence
    })
  })
  // 指令里若把作者总体指导标为 skipped 或 target 指向 guidance，也视为不可跳过
  for (let i = 0; i < listRaw.length; i += 1) {
    const o = listRaw[i] && typeof listRaw[i] === 'object' ? (listRaw[i] as Record<string, unknown>) : {}
    const kind = String(o.kind ?? o.type ?? '')
    const skipped = o.skipped === true || o.skipped === 1 || o.skipped === 'true'
    if (skipped && (kind === 'author_guidance' || kind === 'guidance' || String(o.target ?? '') === 'authorGuidance')) {
      if (!issues.some((x) => x.code === 'AUTHOR_GUIDANCE_SKIPPED')) issues.push({ code: 'AUTHOR_GUIDANCE_SKIPPED', message: '作者总体指导不可跳过（skipped 被拒）', index: i })
    }
  }
  if (instructions.length === 0 && !guidance) {
    issues.push({ code: 'EMPTY_CONTRACT', message: '合同至少包含作者总体指导或一条段落指令' })
  }
  return { contract: { authorGuidance: guidance, authorGuidanceSkipped: guidanceSkipped, instructions }, shapeErrors: issues }
}

// APPEND_REVISION

function effectiveLen(text: string): number {
  return String(text ?? '').replace(/\s+/g, '').length
}

export function revisionLength(before: string, after: string): LengthReport {
  const b = effectiveLen(before)
  const a = effectiveLen(after)
  const ratio = b > 0 ? Math.round((a / b) * 10000) / 10000 : 1
  return { before: b, after: a, ratio, inRange: ratio >= MIN_REVISION_RATIO && ratio <= MAX_REVISION_RATIO, minRatio: MIN_REVISION_RATIO, maxRatio: MAX_REVISION_RATIO }
}

export interface RevisionPreview {
  ok: boolean
  errors: ContractIssue[]
  contract: RevisionContract
  units: Array<{ index: number; text: string }>
  before: string
  after: string
  changed: boolean
  fidelity: ReturnType<typeof checkFidelity>
  length: LengthReport
  applied: Array<{ target: number; action: string; text?: string }>
  skipped: Array<{ target: number; reason: string; evidence?: string }>
  warnings: string[]
}

export function previewRevisionContract(content: string, raw: unknown, protectedNames: Array<{ name: string; aliases?: string[] }> = []): RevisionPreview {
  const before = String(content ?? '')
  const units = splitDraftUnits(before)
  const { contract, shapeErrors } = normalizeRevisionContract(raw)
  const errors: ContractIssue[] = [...shapeErrors]
  const opsByTarget = new Map<number, RevisionInstruction[]>()
  contract.instructions.forEach((ins, i) => {
    if (ins.target < 1 || ins.target > units.length) {
      if (!errors.some((e) => e.code === 'INVALID_TARGET' && e.index === i)) {
        errors.push({ code: 'INVALID_TARGET', message: `第 ${i + 1} 条指令段落编号 ${ins.target} 超出范围（1..${units.length}）`, index: i })
      }
      return
    }
    const list = opsByTarget.get(ins.target) ?? []
    list.push(ins)
    opsByTarget.set(ins.target, list)
  })
  const applied: RevisionPreview['applied'] = []
  const skipped: RevisionPreview['skipped'] = []
  const pieces: string[] = []
  for (const unit of units) {
    const ops = opsByTarget.get(unit.index) ?? []
    let text = unit.text
    let deleted = false
    const inserts: string[] = []
    let touched = false
    for (const ins of ops) {
      if (ins.skipped) {
        skipped.push({ target: ins.target, reason: ins.reason || '（证据）', ...(ins.evidence ? { evidence: ins.evidence } : {}) })
        continue
      }
      if (ins.action === 'replace') { text = ins.text; touched = true; applied.push({ target: ins.target, action: ins.action, text: ins.text }) }
      else if (ins.action === 'delete') { deleted = true; touched = true; applied.push({ target: ins.target, action: ins.action }) }
      else if (ins.action === 'insert_after') { inserts.push(ins.text); touched = true; applied.push({ target: ins.target, action: ins.action, text: ins.text }) }
    }
    if (deleted) continue
    if (!touched) pieces.push(unit.text)
    else pieces.push([text, ...inserts].join('\n\n'))
  }
  const after = applied.length === 0 ? before : pieces.join('\n\n')
  const changed = after !== before
  const fidelity = checkFidelity(before, after, protectedNames)
  const length = revisionLength(before, after)
  if (!length.inRange) {
    errors.push({ code: 'length_out_of_range', message: `修稿后长度比 ${Math.round(length.ratio * 100)}% 超出 ${MIN_REVISION_RATIO * 100}%–${MAX_REVISION_RATIO * 100}% 范围` })
  }
  if (!fidelity.ok) {
    const bits: string[] = []
    if (fidelity.missingNames.length) bits.push(`专名缺失 ${fidelity.missingNames.join('、')}`)
    if (fidelity.missingQuotes.length) bits.push(`引号/书名号内容缺失 ${fidelity.missingQuotes.join('、')}`)
    if (fidelity.changedNumbers.length) bits.push('数字变化')
    errors.push({ code: 'fidelity_lost', message: `保真核对未通过：${bits.join('；')}` })
  }
  return { ok: errors.length === 0, errors, contract, units: units.map((u) => ({ index: u.index, text: u.text })), before, after, changed, fidelity, length, applied, skipped, warnings: [] }
}

function protectedNamesFor(db: DatabaseSync, novelId: number): Array<{ name: string; aliases: string[] }> {
  const parse = (raw: unknown): string[] => { try { const v = JSON.parse(String(raw ?? '[]')); return Array.isArray(v) ? v.map(String) : [] } catch { return [] } }
  const chars = db.prepare('SELECT name, aliases_json FROM character WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
  const entries = db.prepare('SELECT name, aliases_json FROM world_entry WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
  return [...chars, ...entries].map((r) => ({ name: r.name, aliases: parse(r.aliases_json) }))
}

export function applyRevisionContract(
  db: DatabaseSync, novelId: number, chapterId: number,
  input: { contract: unknown; expectedContentHash?: string; confirmLength?: boolean; acknowledgeFidelityRisk?: boolean }
): {
  ok: boolean; changed: boolean; content: string; wordCount: number; versionId: number | null
  beforeHash: string; afterHash: string; length: LengthReport; fidelity: ReturnType<typeof checkFidelity>
  applied: RevisionPreview['applied']; skipped: RevisionPreview['skipped']; errors: ContractIssue[]
} {
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
  if (!ch) throw Object.assign(new Error('章节不存在'), { status: 404 })
  const before = String(ch.content ?? '')
  const beforeHash = hashContent(before)
  if (input.expectedContentHash && input.expectedContentHash !== beforeHash) {
    throw Object.assign(new Error('正文已变化，请重新预览修稿合同'), { status: 409, code: 'CHAPTER_CONTENT_CONFLICT' })
  }
  const preview = previewRevisionContract(before, input.contract, protectedNamesFor(db, novelId))
  const blocking = preview.errors.filter((e) => {
    if (e.code === 'length_out_of_range' && input.confirmLength === true) return false
    if (e.code === 'fidelity_lost' && input.acknowledgeFidelityRisk === true) return false
    return true
  })
  if (blocking.length > 0) {
    throw Object.assign(new Error(blocking[0].message), { status: 400, code: 'REVISION_CONTRACT_INVALID', details: blocking })
  }
  const after = preview.after
  const afterHash = hashContent(after)
  if (!preview.changed) {
    return { ok: true, changed: false, content: before, wordCount: (before.match(/[\u4e00-\u9fff]/g) ?? []).length, versionId: null, beforeHash, afterHash, length: preview.length, fidelity: preview.fidelity, applied: preview.applied, skipped: preview.skipped, errors: preview.errors }
  }
  const wordCount = (after.match(/[\u4e00-\u9fff]/g) ?? []).length
  db.exec('BEGIN')
  let versionId = 0
  try {
    versionId = persistSnapshotVersion(db, chapterId, before, '按段修稿前快照')
    db.prepare("UPDATE chapter SET content = ?, word_count = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ? AND content = ?")
      .run(after, wordCount, chapterId, novelId, before)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  try { advanceStageSafely(db, chapterId, 'polished', { by: 'revision' }) } catch { /* 阶段不阻断 */ }
  return { ok: true, changed: true, content: after, wordCount, versionId: versionId || null, beforeHash, afterHash, length: preview.length, fidelity: preview.fidelity, applied: preview.applied, skipped: preview.skipped, errors: preview.errors }
}
