// 战役八（D177）：写后轻检（只警告不阻断保存）。
// 纯规则 + 表查询；状态口径复用 story/stateProjection.asOfChapter（截至本章）。
// 思路参考 character-arc audit/light-check.ts（MIT：物品/位置/世界规则/状态冲突四类），规则与文案自写。
import type { DatabaseSync } from 'node:sqlite'
import { asOfChapter } from '../story/stateProjection'

export type LightCheckCode = 'ITEM_NOT_HELD' | 'LOCATION_CONFLICT' | 'WORLD_RULE_HIT' | 'STATE_CONFLICT'
export interface LightCheckIssue {
  code: LightCheckCode
  severity: 'warning'
  message: string
  chapterId: number
  evidence: string
}
export interface LightCheckResult {
  ok: true
  novelId: number
  chapterId: number
  issues: LightCheckIssue[]
  count: number
  note: string
}

function sentences(content: string): string[] {
  return content.split(/[。！？!?\n]+/).map((s) => s.trim()).filter((s) => s.length >= 4)
}
function toList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean)
  if (typeof v === 'string') return v.split(/[、,，;；\s]+/).map((s) => s.trim()).filter(Boolean)
  return []
}

export function runLightCheck(db: DatabaseSync, novelId: number, chapterId: number): LightCheckResult {
  const chapter = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string } | undefined
  if (!chapter) throw Object.assign(new Error('章节不存在'), { status: 404, expose: true })
  const content = String(chapter.content ?? '')
  const issues: LightCheckIssue[] = []
  if (!content.trim()) return { ok: true, novelId, chapterId, issues, count: 0, note: '空正文，无轻检项' }
  const proj = asOfChapter(db, novelId, chapterId)
  const sents = sentences(content)
  const add = (code: LightCheckCode, message: string, evidence: string): void => {
    if (issues.some((i) => i.code === code && i.evidence === evidence)) return
    issues.push({ code, severity: 'warning', message, chapterId, evidence: evidence.slice(0, 160) })
  }

  const chars = proj.byKind.character_state
  // 1) 物品：持有清单已知时才检查（inventory 来自 ledger/state_delta 的结构化字段）
  const inventory = new Set<string>()
  let inventoryKnown = false
  for (const c of chars) {
    const inv = toList((c.fields as Record<string, unknown>).inventory)
    if (inv.length > 0) { inventoryKnown = true; for (const i of inv) inventory.add(i) }
  }
  if (inventoryKnown) {
    const takeRe = /(?:拿出|掏出|取出|摸出|举起|递出)([\u4e00-\u9fff]{2,8})/
    for (const s of sents) {
      const m = s.match(takeRe)
      if (!m) continue
      const item = m[1]
      if ([...inventory].some((i) => i.includes(item) || item.includes(i))) continue
      add('ITEM_NOT_HELD', `「${item}」不在已登记持有物中（可能凭空取出或持有物未登记）`, s)
    }
  }

  // 2) 位置：角色投影位置与正文「角色在<已知地点>」冲突
  const locationNames = (db.prepare(
    "SELECT name FROM world_entry WHERE novel_id = ? AND (type IN ('地点','地图','location','场景') OR type LIKE '%地点%')"
  ).all(novelId) as Array<{ name: string }>).map((r) => r.name).filter((n) => n.length >= 2)
  for (const c of chars) {
    const loc = String((c.fields as Record<string, unknown>).location ?? '').trim()
    if (!loc || !c.name) continue
    for (const s of sents) {
      if (!s.includes(c.name)) continue
      const m = s.match(new RegExp(`${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}在([\\u4e00-\\u9fff]{2,8})`))
      if (!m) continue
      const place = locationNames.find((n) => m[1].includes(n) || n.includes(m[1]))
      if (place && !place.includes(loc) && !loc.includes(place)) {
        add('LOCATION_CONFLICT', `${c.name} 投影位置为「${loc}」，正文出现「${place}」`, s)
      }
    }
  }

  // 3) 世界规则：规则/禁忌关键词（禁止X/不得X/不能X）在正文命中
  for (const r of proj.byKind.world_rule) {
    const desc = String(r.fields.description ?? r.summary ?? '')
    const kwMatch = desc.match(/(?:禁止|不得|不能|不可)([\u4e00-\u9fff]{2,8})/)
    const kw = kwMatch ? kwMatch[1] : ''
    if (!kw) continue
    const hit = sents.find((s) => s.includes(kw))
    if (hit) add('WORLD_RULE_HIT', `命中世界规则「${r.name}」的禁止项「${kw}」`, hit)
  }

  // 4) 状态冲突：已死亡/非活跃角色在正文出现（可能是回忆，故仅警告）
  for (const c of chars) {
    const f = c.fields as Record<string, unknown>
    const dead = f.alive === false || ['dead', '死亡', '已死亡', 'deceased'].includes(String(f.status ?? f.state ?? '').toLowerCase())
    if (!dead || !c.name) continue
    const hit = sents.find((s) => s.includes(c.name))
    if (hit) add('STATE_CONFLICT', `${c.name} 在状态账本中已死亡/非活跃，正文仍出现（若为回忆请忽略）`, hit)
  }

  return { ok: true, novelId, chapterId, issues, count: issues.length, note: '轻检仅警告，不阻断正文保存' }
}

/** 保存后钩子：任何异常都吞掉，绝不改变保存响应语义 */
export function runLightCheckSafely(db: DatabaseSync, novelId: number, chapterId: number): void {
  try { runLightCheck(db, novelId, chapterId) } catch { /* 轻检失败不影响保存 */ }
}
