/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/events.ts —— 事件草稿归一 + 事件关联校验/同步（纯函数）。
 */
import { text, list, strings } from './shared'

export interface NormalizedEvent {
  id: string
  title: string
  summary: string
  status: 'planned' | 'observed' | 'resolved'
  characters: string[]
  prerequisites: string[]
  consequences: string[]
  chapter: number | null
}

export interface EventLinkProblem {
  code: string
  eventId?: string
  characterId?: string
  link?: string
}

export function normalizeEventDrafts(events: unknown): NormalizedEvent[] {
  const used = new Set<string>()
  return list<Record<string, unknown>>(events)
    .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
    .map((event, index) => {
      const base = text(event.id, 100) || `event-${String(index + 1).padStart(4, '0')}`
      let id = base
      let suffix = 2
      while (used.has(id)) id = `${base}-${suffix++}`
      used.add(id)
      const status = (['planned', 'observed', 'resolved'] as const).includes(event.status as 'planned')
        ? (event.status as NormalizedEvent['status'])
        : 'planned'
      return {
        id,
        title: text(event.title, 160),
        summary: text(event.summary, 1000),
        status,
        characters: strings(event.characters),
        prerequisites: strings(event.prerequisites),
        consequences: strings(event.consequences),
        chapter: Number.isFinite(Number(event.chapter)) && Number(event.chapter) > 0 ? Number(event.chapter) : null,
      }
    })
}

export function validateEventLinks(events: unknown, characterIds: unknown = []): { ok: boolean; problems: EventLinkProblem[] } {
  const rows = list<Record<string, unknown>>(events)
  const ids = new Set(rows.map((e) => e?.id).filter((x): x is string => typeof x === 'string'))
  const chars = new Set(
    list<unknown>(characterIds).map((x) => (typeof x === 'string' ? x : (x as { id?: unknown })?.id)).filter((x): x is string => typeof x === 'string')
  )
  const problems: EventLinkProblem[] = []
  const seen = new Set<string>()
  for (const event of rows) {
    if (!event || typeof event.id !== 'string' || !event.id) { problems.push({ code: 'EVENT_ID_REQUIRED' }); continue }
    if (seen.has(event.id)) problems.push({ code: 'EVENT_ID_DUPLICATE', eventId: event.id })
    seen.add(event.id)
    for (const characterId of list<string>(event.characters)) if (!chars.has(characterId)) problems.push({ code: 'CHARACTER_UNKNOWN', eventId: event.id, characterId })
    for (const link of [...list<string>(event.prerequisites), ...list<string>(event.consequences)]) {
      if (!ids.has(link)) problems.push({ code: 'EVENT_LINK_UNKNOWN', eventId: event.id, link })
      if (link === event.id) problems.push({ code: 'EVENT_LINK_SELF', eventId: event.id })
    }
  }
  return { ok: problems.length === 0, problems }
}

export function auditEventLinks(events: unknown): { ok: boolean; asymmetric: Array<Record<string, unknown>>; count: number } {
  const rows = list<Record<string, unknown>>(events).filter((e) => e && typeof e === 'object' && typeof e.id === 'string')
  const byId = new Map(rows.map((e) => [e.id as string, e]))
  const asymmetric: Array<Record<string, unknown>> = []
  for (const event of rows) {
    const id = event.id as string
    for (const link of list<string>(event.prerequisites)) {
      const other = byId.get(link)
      if (other && link !== id && !list<string>(other.consequences).includes(id)) {
        asymmetric.push({ code: 'EVENT_LINK_SINGLE_SIDED', eventId: id, link, side: 'prerequisites', missing: 'consequences' })
      }
    }
    for (const link of list<string>(event.consequences)) {
      const other = byId.get(link)
      if (other && link !== id && !list<string>(other.prerequisites).includes(id)) {
        asymmetric.push({ code: 'EVENT_LINK_SINGLE_SIDED', eventId: id, link, side: 'consequences', missing: 'prerequisites' })
      }
    }
  }
  return { ok: asymmetric.length === 0, asymmetric, count: asymmetric.length }
}

export function syncEventLinks(events: unknown, eventId: string): { events: Array<Record<string, unknown>>; fixes: Array<Record<string, unknown>> } {
  const rows = list<Record<string, unknown>>(events).map((e) =>
    e && typeof e === 'object' ? { ...e, prerequisites: list(e.prerequisites), consequences: list(e.consequences) } : e
  ) as Array<Record<string, unknown>>
  const self = rows.find((e) => e && e.id === eventId)
  const fixes: Array<Record<string, unknown>> = []
  if (!self) return { events: rows, fixes }
  for (const [mine, theirs] of [['prerequisites', 'consequences'], ['consequences', 'prerequisites']] as const) {
    const mineSet = new Set(list<string>(self[mine]))
    for (const link of mineSet) {
      const other = rows.find((e) => e && e.id === link)
      if (!other || link === eventId) continue
      const arr = list<string>(other[theirs])
      if (!arr.includes(eventId)) {
        other[theirs] = [...arr, eventId]
        fixes.push({ eventId: other.id, side: theirs, op: 'add', link: eventId })
      }
    }
    for (const other of rows) {
      if (!other || other.id === eventId) continue
      const arr = list<string>(other[theirs])
      if (arr.includes(eventId) && !mineSet.has(other.id as string)) {
        other[theirs] = arr.filter((x) => x !== eventId)
        fixes.push({ eventId: other.id, side: theirs, op: 'remove', link: eventId })
      }
    }
  }
  return { events: rows, fixes }
}

export function syncAllEventLinks(events: unknown): { events: Array<Record<string, unknown>>; fixes: Array<Record<string, unknown>> } {
  const rows = list<Record<string, unknown>>(events).map((e) =>
    e && typeof e === 'object' ? { ...e, prerequisites: list(e.prerequisites), consequences: list(e.consequences) } : e
  ) as Array<Record<string, unknown>>
  const byId = new Map(rows.filter((e) => e && typeof e.id === 'string').map((e) => [e.id as string, e]))
  const fixes: Array<Record<string, unknown>> = []
  const add = (target: Record<string, unknown> | undefined, side: 'prerequisites' | 'consequences', link: string): void => {
    if (!target || !Array.isArray(target[side]) || (target[side] as string[]).includes(link)) return
    target[side] = [...(target[side] as string[]), link]
    fixes.push({ eventId: target.id, side, op: 'add', link })
  }
  for (const event of rows) {
    if (!event || typeof event.id !== 'string') continue
    for (const link of list<string>(event.prerequisites)) { if (link === event.id) continue; add(byId.get(link), 'consequences', event.id) }
    for (const link of list<string>(event.consequences)) { if (link === event.id) continue; add(byId.get(link), 'prerequisites', event.id) }
  }
  return { events: rows, fixes }
}

export function assembleSceneContext(input: {
  characters?: unknown
  events?: unknown
  characterIds?: unknown
  goal?: unknown
  conflict?: unknown
  eventInput?: unknown
} = {}): Record<string, unknown> {
  const selected = new Set(strings(input.characterIds))
  const cast = list<Record<string, unknown>>(input.characters)
    .filter((c) => c && (!selected.size || selected.has(c.id as string)))
    .map((c) => ({
      id: text(c.id, 100), name: text(c.name, 100), summary: text(c.summary ?? c.cardSummary, 500),
      experiences: strings(c.experiences ?? c.history).slice(0, 8), goals: strings(c.goals).slice(0, 8), conflicts: strings(c.conflicts).slice(0, 8),
    }))
  const normalizedEvents = normalizeEventDrafts(input.events)
  return {
    characters: cast,
    events: normalizedEvents,
    goal: text(input.goal, 1000),
    conflict: text(input.conflict, 1000),
    eventInput: text(input.eventInput, 2000),
    instruction: '仅组装场景上下文；不得自动生成或写入正文。',
  }
}
