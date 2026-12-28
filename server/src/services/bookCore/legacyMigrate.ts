import type { DatabaseSync } from 'node:sqlite'
import { saveContractPart } from './contracts.ts'

// 战役一（D167）：旧数据一次性迁移（幂等；只在目标为空时写入，旧 JSON 保留只读回退）
function safeObj(raw: unknown): Record<string, unknown> {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
function safeArr(raw: unknown): unknown[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}
function str(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return v.map(str).filter(Boolean).join('；')
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>)
      .map(([k, val]) => `${k}：${str(val)}`)
      .filter(Boolean)
      .join('；')
  }
  return ''
}

function migrateContracts(db: DatabaseSync, novelId: number, framingRaw: string): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM contract_part WHERE novel_id = ?').get(novelId) as { c: number }).c
  if (Number(count) > 0) return
  const f = safeObj(framingRaw)
  const genre = str(f.genre)
  const sellingPoint = str(f.sellingPoint)
  const summary = str(f.summary) || str(f.mainline)
  const feeling = str(f.readerFeeling)
  const first30 = str(f.first30Promise) || str(f.first30)
  const core = str(f.coreSetting)
  const parts: Array<{ key: string; body: string }> = [
    { key: 'genre_positioning', body: [genre ? `题材：${genre}` : '', sellingPoint ? `定位：${sellingPoint}` : ''].filter(Boolean).join('\n') },
    { key: 'core_appeal', body: [sellingPoint, core].filter(Boolean).join('\n') },
    { key: 'reading_experience', body: [summary, feeling, first30].filter(Boolean).join('\n') },
    { key: 'protagonist_principles', body: '' },
    { key: 'narrative_style', body: '' },
    { key: 'taboos', body: '' }
  ]
  for (const p of parts) {
    if (!p.body.trim()) continue
    saveContractPart(db, novelId, p.key, { body: p.body, state: 'tentative' })
  }
}

function migrateWorld(db: DatabaseSync, novelId: number): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM world_entry WHERE novel_id = ?').get(novelId) as { c: number }).c
  if (Number(count) > 0) return
  const world = db.prepare('SELECT manual_json, factions_json, map_json, timeline_json FROM world WHERE novel_id = ?').get(novelId) as
    | { manual_json: string; factions_json: string; map_json: string; timeline_json: string }
    | undefined
  if (!world) return
  const insert = db.prepare(
    `INSERT INTO world_entry (novel_id, name, type, aliases_json, description, status, tags_json, updated_at)
     VALUES (?, ?, ?, '[]', ?, 'active', '[]', datetime('now'))`
  )
  const manual = safeObj(world.manual_json)
  for (const [k, v] of Object.entries(manual)) {
    insert.run(novelId, k, 'setting', str(v).slice(0, 20_000))
  }
  for (const fac of safeArr(world.factions_json)) {
    const o = fac && typeof fac === 'object' ? (fac as Record<string, unknown>) : {}
    const name = str(o.name) || str(fac)
    if (!name) continue
    const desc = [str(o.desc) || str(o.currentState), str(o.stance)].filter(Boolean).join('；')
    insert.run(novelId, name, 'faction', desc.slice(0, 20_000))
  }
  const map = safeObj(world.map_json)
  for (const [k, v] of Object.entries(map)) {
    insert.run(novelId, k, 'location', str(v).slice(0, 20_000))
  }
  for (const t of safeArr(world.timeline_json)) {
    const text = str(t)
    if (text) insert.run(novelId, `时间线 · ${text.slice(0, 16)}`, 'event', text.slice(0, 20_000))
  }
}

function migrateCharacters(db: DatabaseSync, novelId: number): void {
  const rows = db.prepare('SELECT * FROM character WHERE novel_id = ?').all(novelId) as Array<Record<string, unknown>>
  for (const r of rows) {
    const profile = safeObj(r.profile_json)
    const pick = (...keys: string[]): string => {
      for (const k of keys) if (profile[k] != null && str(profile[k])) return str(profile[k])
      return ''
    }
    const roleType = String(r.role_type ?? '') || pick('role', '主角', '配角', '定位', '身份', 'identity')
    const personality = String(r.personality ?? '') || pick('personality', '性格')
    const goal = String(r.goal ?? '') || pick('goal', '目标')
    const weakness = String(r.weakness ?? '') || pick('weakness', '弱点')
    const background = String(r.background ?? '') || pick('background', '背景', '能力', '立场')
    const appearance = String(r.appearance ?? '') || pick('appearance', '外貌')
    const voice = String(r.voice ?? '') || pick('voice', '语气', '口癖')
    if (!roleType && !personality && !goal && !weakness && !background && !appearance && !voice) continue
    db.prepare(
      `UPDATE character SET role_type = ?, personality = ?, goal = ?, weakness = ?, background = ?, appearance = ?, voice = ?, updated_at = datetime('now')
       WHERE id = ? AND novel_id = ?`
    ).run(roleType, personality, goal, weakness, background, appearance, voice, Number(r.id), novelId)
  }
}

function migrateVolumes(db: DatabaseSync, novelId: number): void {
  const vols = db.prepare('SELECT id, strategy_json, skeleton_json FROM volume WHERE novel_id = ?').all(novelId) as Array<{
    id: number; strategy_json: string; skeleton_json: string
  }>
  for (const v of vols) {
    const exists = db.prepare('SELECT volume_id FROM volume_plan WHERE volume_id = ?').get(v.id)
    if (exists) continue
    const s = safeObj(v.strategy_json)
    const sk = safeObj(v.skeleton_json)
    const sections = {
      narrativeStructure: str(s.theme) || str(s.coreConflict),
      arc: str(s.coreConflict),
      threads: str(s.critique) ? '' : str(s.theme),
      payoff: str(sk.endingHook) || str(sk.keyEvents)
    }
    if (!Object.values(sections).some((x) => x.trim())) continue
    db.prepare(
      `INSERT INTO volume_plan (volume_id, sections_json, timeline_json, state, version, updated_at)
       VALUES (?, ?, '[]', 'draft', 1, datetime('now'))`
    ).run(v.id, JSON.stringify(sections))
  }
}

export function migrateLegacyBookCore(db: DatabaseSync): void {
  const novels = db.prepare('SELECT id, framing_json FROM novel WHERE id != 0').all() as Array<{ id: number; framing_json: string }>
  for (const n of novels) {
    try {
      migrateContracts(db, n.id, n.framing_json)
      migrateWorld(db, n.id)
      migrateCharacters(db, n.id)
      migrateVolumes(db, n.id)
    } catch (err) {
      console.warn(`[bookCore] legacy migrate novel ${n.id} failed:`, err instanceof Error ? err.message : String(err))
    }
  }
}
