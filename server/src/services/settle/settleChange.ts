import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { SettleCandidate } from './settleRunner.ts'

export type Input = Pick<SettleCandidate, 'novelId' | 'chapterId' | 'kind' | 'payload' | 'evidenceQuote'>
export type Row = Record<string, string | number | null> & { id: number }
export interface Change {
  targetType: string
  targetId: number | null
  label: string
  before: unknown
  after: unknown
  operation: 'insert' | 'update' | 'unchanged'
  identity: unknown[]
  values: Record<string, string | number | null>
  field?: string
}

export function problem(status: number, message: string): Error {
  return Object.assign(new Error(message), { status })
}

const fields: Record<string, string> = {
  background: '背景', goal: '目标', weakness: '弱点', personality: '性格'
}

export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function planChange(db: DatabaseSync, c: Input): Change {
  const { novelId, chapterId, payload: p, evidenceQuote: quote } = c
  if (!chapterId) throw problem(409, '原章节已删除，无法采纳')
  const ch = db.prepare(`SELECT title, summary, (SELECT COUNT(*) FROM chapter WHERE novel_id = ? AND id <= ?) AS seq
    FROM chapter WHERE id = ? AND novel_id = ?`).get(novelId, chapterId, chapterId, novelId) as Row | undefined
  if (!ch) throw problem(409, '找不到本书原章节')
  const seq = Number(ch.seq)
  const chapter = '第' + seq + '章 ' + ch.title
  const base = { novel_id: novelId, chapter_id: chapterId }
  const identity: unknown[] = [novelId, chapterId, seq, ch.title, c.kind]
  function resolve(table: 'character' | 'world_entry', name: unknown, id: unknown, adding = false): Row | undefined {
    const key = String(name ?? '').trim()
    const label = table === 'character' ? '角色' : '世界书条目'
    const rows = db.prepare(`SELECT * FROM ${table} WHERE novel_id = ? AND name = ? ORDER BY id LIMIT 2`).all(novelId, key) as Row[]
    if (rows.length > 1) throw problem(409, '有多个同名' + label + '「' + key + '」，请先区分名称再提取')
    if (adding) {
      if (key.length < 2) throw problem(400, '请提供明确的' + label + '名称')
      if (rows.length) throw problem(409, '已存在同名' + label + '「' + key + '」，请核对资料')
      return
    }
    if (!key || !rows[0] || rows[0].id !== id) throw problem(409, label + '「' + key + '」已改名、删除或不属于本书，请重新提取')
    identity.push([table, id, key])
    return rows[0]
  }
  const add = (targetType: string, label: string, values: Change['values'], after: unknown, existing?: Row): Change => ({
    targetType, targetId: existing?.id ?? null, label, before: existing ? after : null, after, identity, values,
    operation: existing ? 'unchanged' : 'insert'
  })
  const update = (targetType: string, targetId: number, label: string, field: string, before: string, after: string): Change => ({
    targetType, targetId, label, before, after, field, identity, values: { [field]: after },
    operation: before === after ? 'unchanged' : 'update'
  })
  switch (c.kind) {
    case 'chapter_summary':
      return update('chapter', chapterId, chapter + ' · 章节摘要', 'summary', String(ch.summary ?? ''), String(p.summary ?? quote).slice(0, 1000))
    case 'character_update': {
      const row = resolve('character', p.characterName, p.characterId)!
      const field = String(p.field ?? 'background')
      if (!Object.hasOwn(fields, field)) throw problem(400, '不支持的角色资料字段')
      const before = String(row[field] ?? '')
      const note = String(p.note ?? quote).trim().slice(0, 500)
      if (!note) throw problem(400, '缺少角色变化内容')
      const after = before.includes(note) ? before : (before ? before + '\n' : '') + '【第' + seq + '章】' + note
      if (after.length > 20_000) throw problem(409, '角色资料过长，请先整理。原文会完整保留')
      return update('character', row.id, '角色 · ' + row.name + ' · ' + fields[field], field, before, after)
    }
    case 'world_fact': {
      const entry = resolve('world_entry', p.entryName, p.entryId)!
      const fact = String(p.fact ?? quote).slice(0, 5000)
      const existing = db.prepare('SELECT id FROM world_fact WHERE novel_id = ? AND entry_id = ? AND fact = ? AND chapter_id = ?').get(novelId, entry.id, fact, chapterId) as Row | undefined
      return add('world_fact', '世界书 · ' + entry.name + ' · 事实', { ...base, entry_id: entry.id, fact, evidence_quote: quote }, fact, existing)
    }
    case 'character_relation': {
      const from = resolve('character', p.fromName, p.fromId)!
      const to = resolve('character', p.toName, p.toId)!
      if (from.id === to.id) throw problem(400, '关系必须包含两个不同角色')
      const relation = String(p.relation ?? '同场互动').slice(0, 200)
      const note = String(p.note ?? quote).slice(0, 2000)
      const existing = db.prepare('SELECT id FROM character_relation WHERE novel_id = ? AND from_id = ? AND to_id = ? AND relation = ? AND note = ?')
        .get(novelId, from.id, to.id, relation, note) as Row | undefined
      return add('character_relation', '角色关系 · ' + from.name + ' → ' + to.name,
        { novel_id: novelId, from_id: from.id, to_id: to.id, relation, note, since_chapter: seq }, { relation, note }, existing)
    }
    case 'timeline_event': {
      const content = String(p.content ?? quote).slice(0, 5000)
      const title = String(p.title ?? content.slice(0, 20)).slice(0, 200)
      const time = String(p.timeRef ?? '').slice(0, 100)
      return add('timeline_event', ['时间线', time, title].filter(Boolean).join(' · '),
        { ...base, title, content, time_ref: time }, content)
    }
    case 'foreshadow': {
      const content = String(p.content ?? quote).slice(0, 5000)
      const tier = String(p.tier ?? '').trim() || '支线'
      const existing = db.prepare('SELECT * FROM foreshadow WHERE novel_id = ? AND content = ?').get(novelId, content) as Row | undefined
      return add('foreshadow', '伏笔 · ' + (existing?.tier || tier), {
        ...base, content, status: 'laid', planted_chapter: seq, f01_state: 'open', tier
      }, content, existing)
    }
    case 'world_entry_new': {
      const name = String(p.name ?? '').trim().slice(0, 80)
      resolve('world_entry', name, null, true)
      const type = String(p.type ?? '其他').slice(0, 40) || '其他'
      const description = String(p.description || p.note || quote).slice(0, 5000)
      return add('world_entry', '世界书 · ' + type + ' · ' + name, {
        novel_id: novelId, name, type, aliases_json: '[]', description, status: 'active', first_chapter: seq, tags_json: '[]'
      }, { name, type, description })
    }
    case 'character_new': {
      const name = String(p.name ?? '').trim().slice(0, 60)
      resolve('character', name, null, true)
      const note = String(p.note ?? '').slice(0, 5000)
      return add('character', '角色 · ' + name, {
        novel_id: novelId, name, status: 'support', profile_json: '{}', aliases_json: '[]',
        role_type: String(p.roleType ?? 'support').slice(0, 30), background: note, first_chapter: seq,
        importance: 'minor', tags_json: '[]'
      }, { name, note })
    }
    case 'memory_entry': {
      if (p.owner && p.owner !== 'book') throw problem(409, '章节提取只能写入本书记忆')
      const kind = String(p.kind ?? 'plot').slice(0, 40)
      const text = String(p.text ?? quote).slice(0, 5000)
      const hash = textHash(text)
      const existing = db.prepare("SELECT id FROM memory_entry WHERE owner = 'book' AND novel_id = ? AND kind = ? AND text_hash = ?")
        .get(novelId, kind, hash) as Row | undefined
      return add('memory_entry', '本书记忆 · ' + (kind === 'plot' ? '情节' : kind),
        { ...base, owner: 'book', kind, text, text_hash: hash, source: 'settle', status: 'active', note: '' }, text, existing)
    }
    case 'state_delta': {
      const delta = (p.delta && typeof p.delta === 'object') ? p.delta : p
      return add('state_delta', chapter + ' · 状态变化', { ...base, payload_json: JSON.stringify(delta), evidence_quote: quote }, delta)
    }
    default:
      throw problem(400, '未知候选类型')
  }
}
