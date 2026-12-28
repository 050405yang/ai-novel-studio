import type { DatabaseSync } from 'node:sqlite'
import { validateEvidenceQuote, MAX_EVIDENCE_CHARS } from './evidence.ts'

// 战役二（D168）：零模型确定性提取器（7 类候选；每条候选都带逐字证据引文，由 evidence 校验兜底）
export const SETTLE_KINDS = [
  'world_fact', 'character_update', 'character_relation', 'timeline_event', 'foreshadow', 'chapter_summary', 'memory_entry',
  // D172：从已写章节发现「新实体」候选（新建世界书条目 / 新角色），进待裁决队列不自动入库
  'world_entry_new', 'character_new'
  // D177：结构化 state_delta（角色/关系/伏笔/时间线/世界规则/倒计时差量，自写规则抽取）
  , 'state_delta'
] as const
export type SettleKind = (typeof SETTLE_KINDS)[number]

export interface ExtractedCandidate {
  kind: SettleKind
  op: 'add' | 'update'
  payload: Record<string, unknown>
  evidenceQuote: string
  confidence: number
}

function clipQuote(s: string): string {
  const t = s.trim()
  return t.length > MAX_EVIDENCE_CHARS ? t.slice(0, MAX_EVIDENCE_CHARS) : t
}

function sentences(content: string): string[] {
  const out: string[] = []
  for (const line of content.split(/\n+/)) {
    const matches = line.match(/[^。！？!?…]+[。！？!?…]*/g) ?? []
    for (const m of matches) {
      const t = m.trim()
      if (t.length >= 4) out.push(t)
    }
  }
  return out
}

function parseList(raw: unknown): string[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? v.map(String).filter(Boolean) : []
  } catch {
    return []
  }
}

export function extractCandidatesDeterministic(
  db: DatabaseSync,
  novelId: number,
  chapterId: number
): ExtractedCandidate[] {
  const chapter = db.prepare('SELECT title, summary, content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
    | { title: string; summary: string; content: string }
    | undefined
  if (!chapter || !chapter.content.trim()) return []
  const content = chapter.content
  const sents = sentences(content)
  if (sents.length === 0) return []
  const out: ExtractedCandidate[] = []
  const seen = new Set<string>()
  const push = (c: ExtractedCandidate): void => {
    const key = `${c.kind}\u001f${c.evidenceQuote}`
    if (seen.has(key)) return
    if (!validateEvidenceQuote(content, c.evidenceQuote).ok) return
    seen.add(key)
    out.push(c)
  }

  // 1) 章摘要
  const summaryQuote = clipQuote(sents[0])
  push({
    kind: 'chapter_summary', op: 'update',
    payload: { title: chapter.title, summary: (chapter.summary || sents.slice(0, 2).join('')).slice(0, 300) },
    evidenceQuote: summaryQuote, confidence: 0.9
  })

  // 2) 世界事实：世界书条目名/别名在正文出现 → 取所在句
  const entries = db.prepare('SELECT id, name, aliases_json FROM world_entry WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{
    id: number; name: string; aliases_json: string
  }>
  let worldAdded = 0
  for (const e of entries) {
    if (worldAdded >= 4) break
    const names = [e.name, ...parseList(e.aliases_json)].filter((n) => n.length >= 2)
    const hit = sents.find((s) => names.some((n) => s.includes(n)))
    if (!hit) continue
    push({
      kind: 'world_fact', op: 'add',
      payload: { entryId: e.id, entryName: e.name, fact: clipQuote(hit) },
      evidenceQuote: clipQuote(hit), confidence: 0.7
    })
    worldAdded += 1
  }

  // 3) 角色更新 + 4) 关系：角色名/别名命中
  const chars = db.prepare('SELECT id, name, aliases_json FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{
    id: number; name: string; aliases_json: string
  }>
  const charNames = chars.map((c) => ({ id: c.id, name: c.name, names: [c.name, ...parseList(c.aliases_json)].filter((n) => n.length >= 2) }))
  let charAdded = 0
  const changeCue = /决定|知道|发现|明白|想起|答应|发誓|担心|怀疑|拿到|失去|意识到|确认/
  for (const c of charNames) {
    if (charAdded >= 4) break
    const hit = sents.find((s) => c.names.some((n) => s.includes(n)) && changeCue.test(s))
    if (!hit) continue
    push({
      kind: 'character_update', op: 'update',
      payload: { characterId: c.id, characterName: c.name, field: 'background', note: clipQuote(hit) },
      evidenceQuote: clipQuote(hit), confidence: 0.65
    })
    charAdded += 1
  }
  let relAdded = 0
  for (const s of sents) {
    if (relAdded >= 2) break
    const mentioned = charNames.filter((c) => c.names.some((n) => s.includes(n)))
    if (mentioned.length < 2) continue
    push({
      kind: 'character_relation', op: 'add',
      payload: { fromId: mentioned[0].id, toId: mentioned[1].id, fromName: mentioned[0].name, toName: mentioned[1].name, relation: '同场互动', note: clipQuote(s) },
      evidenceQuote: clipQuote(s), confidence: 0.6
    })
    relAdded += 1
  }

  // 5) 时间线事件：时间词所在句
  const timeRe = /黄昏|清晨|深夜|夜里|雨夜|次日|第二天|三天后|三十年前|当年|傍晚|凌晨/
  let tlAdded = 0
  for (const s of sents) {
    if (tlAdded >= 2) break
    const m = s.match(timeRe)
    if (!m) continue
    push({
      kind: 'timeline_event', op: 'add',
      payload: { title: clipQuote(s).slice(0, 24), content: clipQuote(s), timeRef: m[0] },
      evidenceQuote: clipQuote(s), confidence: 0.7
    })
    tlAdded += 1
  }

  // 6) 伏笔：线索/秘密/藏在等提示词或章末句
  const fsRe = /秘密|藏在|不知道|将来|总有一天|刻着|纸条|钥匙|线索|奇怪|似乎在等|留在/
  let fsAdded = 0
  for (const s of sents) {
    if (fsAdded >= 2) break
    if (!fsRe.test(s)) continue
    push({
      kind: 'foreshadow', op: 'add',
      payload: { content: clipQuote(s) },
      evidenceQuote: clipQuote(s), confidence: 0.6
    })
    fsAdded += 1
  }
  if (fsAdded === 0 && sents.length > 0) {
    const last = clipQuote(sents[sents.length - 1])
    push({ kind: 'foreshadow', op: 'add', payload: { content: last }, evidenceQuote: last, confidence: 0.4 })
  }

  // 7) 本书记忆：含 决定/真相/线索 的关键句
  const memRe = /决定|真相|线索|答应|规矩/
  const memHit = sents.find((s) => memRe.test(s))
  if (memHit) {
    push({
      kind: 'memory_entry', op: 'add',
      payload: { owner: 'book', kind: 'plot', text: clipQuote(memHit), source: 'settle' },
      evidenceQuote: clipQuote(memHit), confidence: 0.6
    })
  }

  // 8) 新角色候选（D172）：只在正文出现明确命名句式且名字不在既有角色/别名/世界书里时产出
  const knownNames = new Set<string>()
  for (const c of charNames) for (const n of c.names) knownNames.add(n)
  for (const e of entries) {
    knownNames.add(e.name)
    for (const a of parseList(e.aliases_json)) knownNames.add(a)
  }
  const STOP_NAMES = new Set(['这里', '那里', '自己', '什么', '一个', '这个', '那个', '他们', '我们', '大家', '别人', '事情', '东西', '地方', '名字', '规矩', '道理'])
  const newChars = new Set<string>()
  const nameRe = /(?:名叫|自称|人称|大家都喊他|大家都叫她|大家都叫他|唤作)\s*([\u4e00-\u9fff]{2,4})/g
  const charNewCap = 2
  for (const s of sents) {
    if (newChars.size >= charNewCap) break
    nameRe.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = nameRe.exec(s)) !== null) {
      const nm = m[1].trim()
      if (nm.length < 2 || STOP_NAMES.has(nm) || knownNames.has(nm) || newChars.has(nm)) continue
      newChars.add(nm)
      push({
        kind: 'character_new', op: 'add',
        payload: { name: nm, roleType: 'support', background: '', note: clipQuote(s), firstChapter: null },
        evidenceQuote: clipQuote(s), confidence: 0.5
      })
      break
    }
  }

  // 9) 新世界书条目候选（D172）：引号/书名号术语或「称为/名为」术语，且带设定语境词，避免误报对话
  const worldNew = new Set<string>()
  const worldCue = /规则|禁忌|传说|仪式|宗门|教派|势力|秘境|法宝|功法|组织|禁忌|契约|古书|族规|山门|禁地/
  const quotedRe = /[「『“"《]([\u4e00-\u9fffA-Za-z0-9·]{2,8})[」』”"》]/g
  for (const s of sents) {
    if (worldNew.size >= 2) break
    if (!worldCue.test(s)) continue
    quotedRe.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = quotedRe.exec(s)) !== null) {
      const nm = m[1].trim()
      if (nm.length < 2 || STOP_NAMES.has(nm) || knownNames.has(nm) || worldNew.has(nm) || newChars.has(nm)) continue
      if (/^[这那哪]/.test(nm)) continue
      worldNew.add(nm)
      push({
        kind: 'world_entry_new', op: 'add',
        payload: { name: nm, type: '其他', description: clipQuote(s), note: clipQuote(s) },
        evidenceQuote: clipQuote(s), confidence: 0.45
      })
      break
    }
  }

  // 10) 结构化 state_delta（D177）：从已抽到的确定性信号汇总差量，供 as-of 状态投影/轻检使用
  const deltaCharacters: Array<Record<string, unknown>> = []
  const deltaRelations: Array<Record<string, unknown>> = []
  const deltaForeshadowing: Array<Record<string, unknown>> = []
  const deltaTimeline: Array<Record<string, unknown>> = []
  const deltaWorldRules: Array<Record<string, unknown>> = []
  const deltaCountdowns: Array<Record<string, unknown>> = []
  for (const c of out) {
    if (c.kind === 'character_update') {
      const p = c.payload
      const quote = clipQuote(c.evidenceQuote)
      const locM = quote.match(/(?:来到|抵达|回到|前往|身处)([\u4e00-\u9fff]{2,8})/)
      deltaCharacters.push({
        name: String(p.characterName ?? ''), ...(locM ? { location: locM[1] } : {}),
        mentalState: quote.slice(0, 80), summary: quote.slice(0, 80)
      })
    } else if (c.kind === 'character_relation') {
      deltaRelations.push({
        fromName: String(c.payload.fromName ?? ''), toName: String(c.payload.toName ?? ''),
        relation: String(c.payload.relation ?? '同场互动'), note: clipQuote(c.evidenceQuote).slice(0, 120)
      })
    } else if (c.kind === 'foreshadow') {
      deltaForeshadowing.push({ op: 'planted', content: clipQuote(c.evidenceQuote).slice(0, 160) })
    } else if (c.kind === 'timeline_event') {
      deltaTimeline.push({ title: String(c.payload.title ?? ''), content: clipQuote(c.evidenceQuote).slice(0, 160), timeRef: String(c.payload.timeRef ?? '') })
    } else if (c.kind === 'world_fact') {
      deltaWorldRules.push({ name: String(c.payload.entryName ?? ''), fact: clipQuote(c.evidenceQuote).slice(0, 160) })
    }
  }
  const countdownM = content.match(/(?:还剩|只剩|不到|仅有)([\u4e00-\u9fff0-9]{1,6})(?:天|日|章|次|刻)/)
  if (countdownM) {
    const unitMap: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
    const raw = countdownM[1]
    const num = /^\d+$/.test(raw) ? Number(raw) : (unitMap[raw] ?? 0)
    if (num > 0) deltaCountdowns.push({ name: '正文倒计时线索', totalUnits: num, elapsedUnits: 0, note: clipQuote(countdownM[0]).slice(0, 80) })
  }
  if (deltaCharacters.length + deltaRelations.length + deltaForeshadowing.length + deltaTimeline.length + deltaWorldRules.length + deltaCountdowns.length > 0) {
    push({
      kind: 'state_delta', op: 'add',
      payload: {
        delta: {
          characters: deltaCharacters, relationships: deltaRelations, foreshadowing: deltaForeshadowing,
          timeline: deltaTimeline, worldRules: deltaWorldRules, countdowns: deltaCountdowns
        }
      },
      evidenceQuote: clipQuote(sents[0]), confidence: 0.55
    })
  }
  return out
}
