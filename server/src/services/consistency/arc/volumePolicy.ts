// 战役七（D176）：卷级张力 policy（起始/峰值/回落 + rewardLevel 目标 + TR 情绪触动点）+ 已写正文锁定
// 思路参考 AI-Novel-Writing-Assistant volumeTensionCurve/policy（AGPL-3.0，仅机制思路，未复制代码/文案）
import type { DatabaseSync } from 'node:sqlite'
import { measureTension } from './tension'
import { getPayoffLoop } from '../../story/payoffLoop'

export interface TrTouchpoint { id: string; chapterNo: number; type: string; note: string }
export interface VolumeTensionTarget {
  volumeId: number
  start: number
  peak: number
  end: number
  rewardLevelTarget: number
  tr: TrTouchpoint[]
}
export interface TensionPolicy {
  version: number
  updatedAt: string
  volumes: VolumeTensionTarget[]
  confirmations: Array<{ at: string; reason: string; affectedChapters: number[] }>
}
export interface TensionEvaluation {
  volumeId: number
  volumeTitle: string
  chapters: number
  written: number
  metrics: { start: number | null; peak: number | null; end: number | null; peakChapter: number | null }
  rewardLevelActual: number | null
  trHits: Array<{ id: string; chapterNo: number; type: string; note: string; exists: boolean; tension: number | null }>
  issues: Array<{ code: string; detail: string }>
}
export interface TensionPolicyView {
  ok: true
  novelId: number
  policy: TensionPolicy
  evaluation: TensionEvaluation[]
  volumes: Array<{ id: number; title: string; orderIndex: number; writtenChapters: number }>
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
function clamp01(n: number): number { return Math.max(0, Math.min(1, Number(n))) }
function err(message: string, status: number, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { status, ...extra })
}
export function defaultVolumePolicy(db: DatabaseSync, novelId: number): TensionPolicy {
  const vols = db.prepare('SELECT id FROM volume WHERE novel_id = ? ORDER BY order_index, id').all(novelId) as Array<{ id: number }>
  return {
    version: 0, updatedAt: '',
    volumes: vols.map((v) => ({ volumeId: v.id, start: 0.35, peak: 0.85, end: 0.45, rewardLevelTarget: 3, tr: [] })),
    confirmations: []
  }
}
function normalizePolicy(raw: unknown, fallback: TensionPolicy): TensionPolicy {
  const obj = raw && typeof raw === 'object' ? raw as Partial<TensionPolicy> : {}
  const vols = Array.isArray(obj.volumes) ? obj.volumes.map((v) => {
    const x = v as Partial<VolumeTensionTarget>
    const num = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Number(v) : d)
    const start = clamp01(num(x.start, 0.35)), peak = clamp01(num(x.peak, 0.85)), end = clamp01(num(x.end, 0.45))
    const rl = num(x.rewardLevelTarget, 3)
    const tr = Array.isArray(x.tr) ? x.tr.map((t, i) => {
      const y = t as Partial<TrTouchpoint>
      return { id: String(y.id ?? `TR-${i + 1}`).slice(0, 40), chapterNo: Number(y.chapterNo ?? 1), type: String(y.type ?? '情绪触动').slice(0, 40), note: String(y.note ?? '').slice(0, 200) }
    }).filter((t) => Number.isInteger(t.chapterNo) && t.chapterNo > 0) : []
    return { volumeId: Number(x.volumeId ?? 0), start, peak, end, rewardLevelTarget: Math.max(1, Math.min(5, Math.round(rl))), tr }
  }).filter((v) => Number.isInteger(v.volumeId) && v.volumeId > 0) : fallback.volumes
  return {
    version: Number(obj.version ?? fallback.version) || 0,
    updatedAt: String(obj.updatedAt ?? fallback.updatedAt ?? ''),
    volumes: vols,
    confirmations: Array.isArray(obj.confirmations) ? (obj.confirmations as TensionPolicy['confirmations']).slice(-50) : []
  }
}
function loadPolicy(db: DatabaseSync, novelId: number): TensionPolicy {
  const row = db.prepare('SELECT tension_policy_json FROM novel WHERE id = ?').get(novelId) as { tension_policy_json?: string } | undefined
  let raw: unknown = {}
  try { raw = JSON.parse(row?.tension_policy_json || '{}') } catch { raw = {} }
  return normalizePolicy(raw, defaultVolumePolicy(db, novelId))
}

function orderedChapters(db: DatabaseSync, novelId: number): Array<{ id: number; chapterNo: number; volumeId: number | null; title: string; content: string }> {
  const rows = db.prepare(
    `SELECT c.id, c.volume_id, c.title, c.content FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
     WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 999999), c.id`
  ).all(novelId) as Array<{ id: number; volume_id: number | null; title: string; content: string }>
  return rows.map((r, i) => ({ id: r.id, chapterNo: i + 1, volumeId: r.volume_id ?? null, title: r.title, content: String(r.content ?? '') }))
}

export function evaluateTensionPolicy(db: DatabaseSync, novelId: number, policy: TensionPolicy, allChapters?: ReturnType<typeof orderedChapters>): TensionEvaluation[] {
  const chapters = allChapters ?? orderedChapters(db, novelId)
  const vols = db.prepare('SELECT id, title FROM volume WHERE novel_id = ? ORDER BY order_index, id').all(novelId) as Array<{ id: number; title: string }>
  let cycles: ReturnType<typeof getPayoffLoop>['cycles'] = []
  try { cycles = getPayoffLoop(db, novelId).cycles } catch { cycles = [] }
  return policy.volumes.map((target) => {
    const vol = vols.find((v) => v.id === target.volumeId)
    const chs = chapters.filter((c) => c.volumeId === target.volumeId)
    const written = chs.filter((c) => c.content.trim())
    const measured = written.map((c) => ({ chapterNo: c.chapterNo, tension: measureTension(c.content).tension }))
    const peakRow = measured.length ? measured.reduce((a, b) => (b.tension > a.tension ? b : a)) : null
    const start = measured.length ? measured[0].tension : null
    const end = measured.length ? measured[measured.length - 1].tension : null
    const peak = peakRow ? peakRow.tension : null
    const issues: TensionEvaluation['issues'] = []
    if (measured.length > 0) {
      if (start !== null && Math.abs(start - target.start) > 0.2) issues.push({ code: 'START_DRIFT', detail: `开篇实测张力 ${start} 与目标 ${target.start} 相差超过 0.2` })
      if (peak !== null && Math.abs(peak - target.peak) > 0.2) issues.push({ code: 'PEAK_DRIFT', detail: `卷内峰值 ${peak}（第 ${peakRow!.chapterNo} 章）与目标 ${target.peak} 相差超过 0.2` })
      if (end !== null && Math.abs(end - target.end) > 0.25) issues.push({ code: 'END_DRIFT', detail: `卷末实测张力 ${end} 与目标回落 ${target.end} 相差超过 0.25` })
      if (measured.length >= 2 && end !== null && start !== null && end > start + 0.15) issues.push({ code: 'END_NOT_FALL', detail: `卷末张力 ${end} 高于开篇 ${start}，没有回落喘息` })
    } else {
      issues.push({ code: 'NO_WRITTEN_CHAPTERS', detail: '该卷尚无已写正文，仅保存目标曲线' })
    }
    const chNos = new Set(chs.map((c) => c.chapterNo))
    const volCycles = cycles.filter((c) => chNos.has(c.payoffChapter))
    const rewardLevelActual = volCycles.length ? Math.max(...volCycles.map((c) => c.intensity)) : null
    if (rewardLevelActual !== null && rewardLevelActual < target.rewardLevelTarget) {
      issues.push({ code: 'REWARD_LEVEL_LOW', detail: `卷内爽点最高强度 ${rewardLevelActual} 低于目标 ${target.rewardLevelTarget}` })
    }
    const trHits = target.tr.map((t) => {
      const hit = measured.find((m) => m.chapterNo === t.chapterNo)
      return { ...t, exists: Boolean(hit), tension: hit ? hit.tension : null }
    })
    for (const tr of trHits) {
      if (!tr.exists) issues.push({ code: 'TR_CHAPTER_MISSING', detail: `情绪触动点 ${tr.id}（第 ${tr.chapterNo} 章）尚无已写正文` })
    }
    return {
      volumeId: target.volumeId, volumeTitle: vol?.title ?? `#${target.volumeId}`,
      chapters: chs.length, written: written.length,
      metrics: { start, peak, end, peakChapter: peakRow ? peakRow.chapterNo : null },
      rewardLevelActual, trHits, issues
    }
  })
}

export function getTensionPolicy(db: DatabaseSync, novelId: number): TensionPolicyView {
  const novel = db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId)
  if (!novel) throw err('作品不存在', 404)
  const policy = loadPolicy(db, novelId)
  const chapters = orderedChapters(db, novelId)
  const volumes = db.prepare(
    `SELECT v.id, v.title, v.order_index AS orderIndex,
       (SELECT COUNT(*) FROM chapter c WHERE c.volume_id = v.id AND TRIM(c.content) != '') AS writtenChapters
     FROM volume v WHERE v.novel_id = ? ORDER BY v.order_index, v.id`
  ).all(novelId) as Array<{ id: number; title: string; orderIndex: number; writtenChapters: number }>
  return { ok: true, novelId, policy, evaluation: evaluateTensionPolicy(db, novelId, policy, chapters), volumes }
}

export function saveTensionPolicy(
  db: DatabaseSync, novelId: number,
  input: { volumes?: unknown; confirmRelease?: boolean; reason?: string }
): TensionPolicyView {
  const novel = db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId)
  if (!novel) throw err('作品不存在', 404)
  const current = loadPolicy(db, novelId)
  const incoming = Array.isArray(input.volumes) ? (input.volumes as Array<Partial<VolumeTensionTarget>>) : []
  if (!incoming.length) throw err('volumes 不能为空', 400)
  const next = clone(current)
  next.volumes = incoming.map((v, i) => {
    const target = normalizePolicy({ volumes: [{ ...v, volumeId: Number(v.volumeId ?? 0) }], version: 0, confirmations: [] }, current).volumes[0]
    if (!target || !target.volumeId) throw err(`volumes[${i}] 缺有效 volumeId`, 400)
    const exists = db.prepare('SELECT id FROM volume WHERE id = ? AND novel_id = ?').get(target.volumeId, novelId)
    if (!exists) throw err(`卷 ${target.volumeId} 不属于本书`, 400)
    return target
  })
  const changedVolIds: number[] = []
  for (const v of next.volumes) {
    const old = current.volumes.find((x) => x.volumeId === v.volumeId)
    if (!old || JSON.stringify(old) !== JSON.stringify(v)) changedVolIds.push(v.volumeId)
  }
  if (!changedVolIds.length) return getTensionPolicy(db, novelId)
  const chapters = orderedChapters(db, novelId)
  const affected = chapters.filter((c) => c.content.trim() && c.volumeId !== null && changedVolIds.includes(c.volumeId)).map((c) => c.chapterNo)
  if (affected.length > 0 && input.confirmRelease !== true) {
    throw err(`张力 policy 改动命中已写正文（第 ${affected.join('/')} 章），需显式 confirmRelease=true 才允许改曲线`, 409, {
      code: 'TENSION_POLICY_RELEASE_MISMATCH',
      release_mismatch: { volumeIds: changedVolIds, affectedChapters: affected, reason: '已写正文锁定：修改卷级张力曲线会使已发布章节与计划不一致' }
    })
  }
  next.version = current.version + 1
  next.updatedAt = new Date().toISOString()
  if (affected.length > 0) {
    next.confirmations = [...current.confirmations, { at: next.updatedAt, reason: String(input.reason ?? '作者确认改曲线'), affectedChapters: affected }].slice(-50)
  }
  db.prepare("UPDATE novel SET tension_policy_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(next), novelId)
  return getTensionPolicy(db, novelId)
}
