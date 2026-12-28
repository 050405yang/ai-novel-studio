// D182（战役十一阶段三批 B）：world_fact / character_update 的 LLM 候选解析与逐类降级
// 内存 SQLite + 模拟 callLlmJson。
// 设计约束：本文件在 C 批（character_relation / memory_entry）接入后仍需通过——
//   · C 的两个标签返回合法空数组 []；
//   · 不写死总调用数或 progress.llm 的总数，按 B 的两个标签与「used + degraded = 总调用数」断言；
//   · A 批三类按各自的合法数组返回，保持 D181 兼容契约。
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { extractCandidatesDeterministic } from '../server/src/services/settle/extract'
import {
  createSettleRun, processSettleRunLlm, listCandidates, getSettleRun
} from '../server/src/services/settle/settleRunner'
import { adoptCandidate } from '../server/src/services/settle/settleAdopt'
import { parseEntityCandidates } from '../server/src/services/settle/settleEntities'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))
import { callLlmJson } from '../server/src/services/jsonSafe'

// 夹具正文五句，句句可作引文；林默出现在第 1、3 句，楠木盒只在第 2 句，老陈只在第 4 句。
const CHAPTER_CONTENT = '黄昏时，林默站在铺子门口。那只楠木盒很旧。林默决定明天去城南。老陈说这东西不在明面上。雨夜里，有人敲了敲门。'
const SENTENCES = CHAPTER_CONTENT.match(/[^。]+。/g) as string[]

// 七条沉淀标签：A 三类 + B 两类 + C 两类（C 批接入后 mock 必须能应答，B 文件只断言 B 的两个标签）。
const A_LABELS = ['settle-chapter-summary', 'settle-foreshadow', 'settle-timeline-event'] as const
const B_LABELS = ['settle-world-fact', 'settle-character-update'] as const
// 注意区分：B_LABELS 是 callLlmJson 的 label（settle-*）；B_KINDS 是候选/降级记录里的 kind（下划线）。
const B_KINDS = ['world_fact', 'character_update'] as const
const C_LABELS = ['settle-character-relation', 'settle-memory-entry'] as const

const SUMMARY = {
  kind: 'chapter_summary', op: 'update',
  payload: { summary: '林默守着旧楠木盒，打算去城南查证。' }, evidenceQuote: '林默决定明天去城南。', confidence: 0.88
}
const FORESHADOW = {
  kind: 'foreshadow', op: 'add',
  payload: { content: '旧木盒来历可疑', hint: '追查盒底刻字' }, evidenceQuote: '那只楠木盒很旧。', confidence: 0.7
}
const TIMELINE = {
  kind: 'timeline_event', op: 'add',
  payload: { title: '林默守店', content: '黄昏时林默站在铺子门口', timeRef: '黄昏' }, evidenceQuote: '黄昏时，林默站在铺子门口。', confidence: 0.7
}
// LLM 的 world_fact：fact 与确定性版的 fact（原句）不同，便于区分来源。
const WORLD_FACT = {
  kind: 'world_fact', op: 'add',
  payload: { entryName: '楠木盒', fact: '楠木盒是林家祖传旧物，盒底刻着一个「林」字。' },
  evidenceQuote: '那只楠木盒很旧。', confidence: 0.82
}
// LLM 的 character_update：引文取第 1 句、field=goal；确定性版取第 3 句、field=background，二者可区分。
const CHARACTER_UPDATE = {
  kind: 'character_update', op: 'update',
  payload: { characterName: '林默', field: 'goal', note: '决定明天去城南查证楠木盒的来历。' },
  evidenceQuote: '黄昏时，林默站在铺子门口。', confidence: 0.76
}

const DEFAULTS: Record<string, unknown> = {
  'settle-chapter-summary': [SUMMARY],
  'settle-foreshadow': [FORESHADOW],
  'settle-timeline-event': [TIMELINE],
  'settle-world-fact': [WORLD_FACT],
  'settle-character-update': [CHARACTER_UPDATE],
  'settle-character-relation': [],
  'settle-memory-entry': []
}

/** 按 label 分流的 callLlmJson 替身：每路都调用真实 parser（null 模拟重试耗尽抛错），[] 原样传给运行器。 */
function mockLlm(overrides: Record<string, unknown> = {}): void {
  const responses = new Map<string, unknown>(Object.entries({ ...DEFAULTS, ...overrides }))
  vi.mocked(callLlmJson).mockImplementation((async (_db: unknown, _task: unknown, _opts: unknown, parse: (o: unknown) => unknown, label: string) => {
    if (!responses.has(label)) throw new Error('测试未登记的沉淀标签 ' + label)
    const value = responses.get(label)
    if (value instanceof Error) throw value
    const parsed = parse(value)
    if (parsed === null) throw new Error('LLM JSON 输出解析失败（' + label + '，重试 3 次）')
    return parsed
  }) as never)
}

function callsFor(label: string): Array<unknown[]> {
  return vi.mocked(callLlmJson).mock.calls.filter((call) => call[4] === label) as unknown as Array<unknown[]>
}

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

function seedBook(db: DatabaseSync, content: string = CHAPTER_CONTENT): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('测试书','物忆')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, title, summary, goal_json, content, status, stage) VALUES (?, '第一章', '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, content).lastInsertRowid)
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '楠木盒', 'item', '旧盒')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '老陈', 'roster', '')").run(novelId)
  return { novelId, chapterId }
}

/** 另一本书：有自己专属的条目/角色，也有与主书同名的条目/角色，用来验证按书隔离与唯一 id。 */
function seedOtherBook(db: DatabaseSync): { novelId: number; keyEntryId: number; boxEntryId: number; aQingId: number; linMoId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('另一本书','他山')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const keyEntryId = Number(db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '铜钥匙', 'item', '别书物件')").run(novelId).lastInsertRowid)
  const boxEntryId = Number(db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '楠木盒', 'item', '别书同名条目')").run(novelId).lastInsertRowid)
  const aQingId = Number(db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '阿青', 'roster', '')").run(novelId).lastInsertRowid)
  const linMoId = Number(db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId).lastInsertRowid)
  return { novelId, keyEntryId, boxEntryId, aQingId, linMoId }
}

function ids(db: DatabaseSync, novelId: number): { boxEntryId: number; linMoId: number; laoChenId: number } {
  const box = db.prepare("SELECT id FROM world_entry WHERE novel_id = ? AND name = '楠木盒'").get(novelId) as { id: number }
  const lin = db.prepare("SELECT id FROM character WHERE novel_id = ? AND name = '林默'").get(novelId) as { id: number }
  const chen = db.prepare("SELECT id FROM character WHERE novel_id = ? AND name = '老陈'").get(novelId) as { id: number }
  return { boxEntryId: Number(box.id), linMoId: Number(lin.id), laoChenId: Number(chen.id) }
}

type LlmProgress = { used: number; degraded: number }
type DegradedEntry = { chapterId: number; kind?: string; reason: string }

/** 单章 llm:true 跑一遍，顺带校验运行器终态与计数恒等式（used + degraded = 总调用数）。 */
async function runOnce(db: DatabaseSync, novelId: number, chapterId: number, overrides: Record<string, unknown> = {}) {
  // 每次运行都从零计调用数（同一用例里连续跑两次时，used + degraded 要对得上本次调用数）。
  vi.mocked(callLlmJson).mockClear()
  mockLlm(overrides)
  const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
  await processSettleRunLlm(db, run.id)
  const after = getSettleRun(db, novelId, run.id)
  expect(after.status).toBe('done')
  expect(after.done).toBe(1)
  expect(after.progress.failed).toEqual([])
  const rows = listCandidates(db, novelId, { runId: run.id })
  const totalCalls = vi.mocked(callLlmJson).mock.calls.length
  const llm = after.progress.llm as LlmProgress
  const degraded = (after.progress.degraded ?? []) as DegradedEntry[]
  return { run: after, rows, totalCalls, llm, degraded }
}

const wfItem = (over: Record<string, unknown> = {}) => ({ ...WORLD_FACT, payload: { ...WORLD_FACT.payload }, ...over })
const cuItem = (over: Record<string, unknown> = {}) => ({ ...CHARACTER_UPDATE, payload: { ...CHARACTER_UPDATE.payload }, ...over })

beforeEach(() => {
  vi.mocked(callLlmJson).mockReset()
})

describe('D182 B 解析器：parseEntityCandidates 的 world_fact 与 character_update', () => {
  it('合法值收敛为固定字段：忽略模型 id/层级/无关字段，op 固定（world_fact=add，character_update=update）', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const { boxEntryId, linMoId, laoChenId } = ids(db, novelId)
      const wf = parseEntityCandidates(db, novelId, 'world_fact', [
        {
          kind: 'world_fact', op: 'update', id: 9001, novelId: 123456, tier: 'core', level: 3, parentId: 8,
          payload: { entryId: 777777, entryName: '楠木盒', fact: '  盒子是林家祖传旧物，盒底刻着一个「林」字。  ', tier: '核心', extra: 'x' },
          evidenceQuote: '  那只楠木盒很旧。  ', confidence: 0.9, target: { table: 'world_entry', id: 5 }
        }
      ])
      expect(wf).toEqual([{
        kind: 'world_fact', op: 'add',
        payload: { entryId: boxEntryId, entryName: '楠木盒', fact: '盒子是林家祖传旧物，盒底刻着一个「林」字。' },
        evidenceQuote: '那只楠木盒很旧。', confidence: 0.9
      }])
      expect(Object.keys(wf![0]).sort()).toEqual(['confidence', 'evidenceQuote', 'kind', 'op', 'payload'])
      expect(wf![0].payload.entryId).not.toBe(777777)

      // 模型把 characterId 指向同书另一个角色（老陈），但名字是林默：必须以名字查到的 id 为准。
      const cu = parseEntityCandidates(db, novelId, 'character_update', [
        {
          kind: 'character_update', op: 'add', id: 55, tier: 'main', novelId: 42,
          payload: { characterId: laoChenId, characterName: '林默', field: 'goal', note: '  决定明天去城南查证木盒来历。  ', importance: 'important', roleType: 'lead' },
          evidenceQuote: '林默决定明天去城南。', confidence: 0.7, layer: 2
        }
      ])
      expect(cu).toEqual([{
        kind: 'character_update', op: 'update',
        payload: { characterId: linMoId, characterName: '林默', field: 'goal', note: '决定明天去城南查证木盒来历。' },
        evidenceQuote: '林默决定明天去城南。', confidence: 0.7
      }])
      expect(Object.keys(cu![0]).sort()).toEqual(['confidence', 'evidenceQuote', 'kind', 'op', 'payload'])
      expect(cu![0].payload.characterId).not.toBe(laoChenId)
      expect(cu![0].payload.characterId).not.toBe(55)
    } finally {
      db.close()
    }
  })

  it('field：缺省 background；仅 background/goal/weakness/personality 可收；其余值（含采纳层支持但契约不允许的字段）拒收', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      for (const field of ['background', 'goal', 'weakness', 'personality']) {
        const out = parseEntityCandidates(db, novelId, 'character_update', [cuItem({ payload: { ...CHARACTER_UPDATE.payload, field } })])
        expect(out, field).not.toBeNull()
        expect(out![0].payload.field, field).toBe(field)
      }
      const missing = parseEntityCandidates(db, novelId, 'character_update', [
        cuItem({ payload: { characterName: '林默', note: '缺省字段落 background。' } })
      ])
      expect(missing![0].payload.field).toBe('background')
      // field 写在 payload 之外属于无关字段，不得被提升为 field。
      const topLevelOnly = parseEntityCandidates(db, novelId, 'character_update', [
        cuItem({ payload: { characterName: '林默', note: '只把 field 放顶层。' }, field: 'goal' })
      ])
      expect(topLevelOnly![0].payload.field).toBe('background')

      // 逐项非法：appearance/voice/importance/roleType/status 是采纳层可写列，但契约只允许四类，必须拒收。
      for (const field of ['appearance', 'voice', 'importance', 'roleType', 'role_type', 'status', 'name', 'BACKGROUND', 'Goal', '背景', '未知字段', 1, true, ['goal']]) {
        expect(
          parseEntityCandidates(db, novelId, 'character_update', [cuItem({ payload: { ...CHARACTER_UPDATE.payload, field } })]),
          String(field)
        ).toBeNull()
      }
      // 合法与非法混排：非法项被跳过，不影响合法项。
      const mixed = parseEntityCandidates(db, novelId, 'character_update', [
        cuItem({ payload: { ...CHARACTER_UPDATE.payload, field: 'appearance' }, evidenceQuote: SENTENCES[2] }),
        cuItem({ evidenceQuote: SENTENCES[0] }),
        cuItem({ payload: { ...CHARACTER_UPDATE.payload, field: 'weakness' }, evidenceQuote: SENTENCES[0] })
      ])
      expect(mixed).toHaveLength(2)
      expect(mixed!.map((c) => c.payload.field)).toEqual(['goal', 'weakness'])
    } finally {
      db.close()
    }
  })

  it('fact 与 note：去首尾空格；非字符串或空拒收；超过 300 截断；恰好 300 保留', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const long350 = '实'.repeat(350)
      const [wf] = parseEntityCandidates(db, novelId, 'world_fact', [
        wfItem({ payload: { entryName: '楠木盒', fact: '  ' + long350 + '  ' } })
      ])!
      expect(String(wf.payload.fact)).toHaveLength(300)
      expect(String(wf.payload.fact)).toBe('实'.repeat(300))
      const [cu] = parseEntityCandidates(db, novelId, 'character_update', [
        cuItem({ payload: { characterName: '林默', note: '  ' + '记'.repeat(350) + '  ', field: 'background' } })
      ])!
      expect(String(cu.payload.note)).toHaveLength(300)
      expect(String(cu.payload.note)).toBe('记'.repeat(300))
      const exact300 = '恰'.repeat(300)
      expect(parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ payload: { entryName: '楠木盒', fact: ' ' + exact300 + ' ' } })])![0].payload.fact).toBe(exact300)

      // 非字符串 / 空 / 纯空白 / 嵌套对象，一律拒收；全非法返回 null。
      const badFacts: unknown[] = ['', '   ', '\t\n', 123, 0, null, undefined, true, ['事实'], { text: '事实' }]
      for (const fact of badFacts) {
        expect(
          parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ payload: { entryName: '楠木盒', fact } })]),
          'fact=' + String(fact)
        ).toBeNull()
      }
      const badNotes: unknown[] = ['', '   ', 456, null, undefined, false, ['说明'], { note: '说明' }]
      for (const note of badNotes) {
        expect(
          parseEntityCandidates(db, novelId, 'character_update', [cuItem({ payload: { characterName: '林默', field: 'goal', note } })]),
          'note=' + String(note)
        ).toBeNull()
      }
      // 名字缺失/空/非字符串同样拒收，不能落成不带 id 的候选。
      for (const entryName of ['', '   ', 123, null, undefined, ['楠木盒'], { name: '楠木盒' }]) {
        expect(
          parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ payload: { entryName, fact: '有效事实' } })]),
          'entryName=' + String(entryName)
        ).toBeNull()
      }
      for (const characterName of ['', '   ', 123, null, undefined, ['林默']]) {
        expect(
          parseEntityCandidates(db, novelId, 'character_update', [cuItem({ payload: { characterName, note: '有效变化' } })]),
          'characterName=' + String(characterName)
        ).toBeNull()
      }
      // 混排：一条 fact 为数字、一条合法 → 只收合法那条。
      const mixed = parseEntityCandidates(db, novelId, 'world_fact', [
        wfItem({ payload: { entryName: '楠木盒', fact: 99 } }),
        wfItem({ payload: { entryName: '楠木盒', fact: '  盒盖内侧有一行小字。  ' } })
      ])
      expect(mixed).toHaveLength(1)
      expect(mixed![0].payload.fact).toBe('盒盖内侧有一行小字。')
    } finally {
      db.close()
    }
  })

  it('evidenceQuote：缺失或空白拒收；超过 300 截断；名称必须出现在引文里', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      for (const evidenceQuote of ['', '   ', '\n\t', 123, null, undefined, ['那只楠木盒很旧。']]) {
        expect(
          parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ evidenceQuote })]),
          'quote=' + String(evidenceQuote)
        ).toBeNull()
        expect(
          parseEntityCandidates(db, novelId, 'character_update', [cuItem({ evidenceQuote })]),
          'quote=' + String(evidenceQuote)
        ).toBeNull()
      }
      // 超长引文：先截到 300，再交给运行器。
      const longWfQuote = '那只楠木盒很旧。' + '后'.repeat(400)
      const [wf] = parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ evidenceQuote: '  ' + longWfQuote + '  ' })])!
      expect(wf.evidenceQuote).toHaveLength(300)
      expect(wf.evidenceQuote.startsWith('那只楠木盒很旧。')).toBe(true)
      const longCuQuote = '林默决定明天去城南。' + '续'.repeat(400)
      const [cu] = parseEntityCandidates(db, novelId, 'character_update', [cuItem({ evidenceQuote: longCuQuote })])!
      expect(cu.evidenceQuote).toHaveLength(300)
      expect(cu.evidenceQuote.startsWith('林默决定明天去城南。')).toBe(true)

      // 名称不在引文中：条目名「楠木盒」却引「林默…」；角色名「林默」却引「那只楠木盒很旧。」。
      expect(parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ evidenceQuote: '林默决定明天去城南。' })])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ evidenceQuote: '老陈说这东西不在明面上。' })])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_update', [cuItem({ evidenceQuote: '那只楠木盒很旧。' })])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_update', [cuItem({ evidenceQuote: '老陈说这东西不在明面上。' })])).toBeNull()
      // 混排：引文不含名称的那条被跳过，另一条保留。
      const mixed = parseEntityCandidates(db, novelId, 'world_fact', [
        wfItem({ evidenceQuote: '林默决定明天去城南。' }),
        wfItem({ evidenceQuote: '那只楠木盒很旧。' })
      ])
      expect(mixed).toHaveLength(1)
      expect(mixed![0].evidenceQuote).toBe('那只楠木盒很旧。')
    } finally {
      db.close()
    }
  })

  it('exact name 唯一匹配：别名、子串、跨书、虚构、类别错位全部拒收；同名条目/角色取各自正确 id', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const other = seedOtherBook(db)
      const mine = ids(db, novelId)
      db.prepare("UPDATE world_entry SET aliases_json = ? WHERE novel_id = ? AND name = '楠木盒'").run(JSON.stringify(['木盒', '旧盒']), novelId)
      db.prepare("UPDATE character SET aliases_json = ? WHERE novel_id = ? AND name = '林默'").run(JSON.stringify(['默哥']), novelId)

      const wfName = (entryName: unknown, evidenceQuote = '那只楠木盒很旧。') =>
        parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ payload: { entryName, fact: '一条事实' }, evidenceQuote })])
      const cuName = (characterName: unknown, evidenceQuote = '林默决定明天去城南。') =>
        parseEntityCandidates(db, novelId, 'character_update', [cuItem({ payload: { characterName, note: '一条变化', field: 'background' }, evidenceQuote })])

      // 别名不是 exact name。
      expect(wfName('木盒')).toBeNull()
      expect(wfName('旧盒')).toBeNull()
      expect(cuName('默哥')).toBeNull()
      // 子串/模糊不是 exact name。
      expect(wfName('楠木')).toBeNull()
      expect(wfName('木盒')).toBeNull()
      expect(cuName('林')).toBeNull()
      // 跨书对象：铜钥匙/阿青只在另一本书里。
      expect(wfName('铜钥匙', '阿青拿着铜钥匙。')).toBeNull()
      expect(cuName('阿青', '阿青拿着铜钥匙。')).toBeNull()
      // 虚构对象。
      expect(wfName('青铜镜')).toBeNull()
      expect(cuName('苏晚')).toBeNull()
      // 类别错位：角色名不能当世界书条目，世界书条目名不能当角色名。
      expect(wfName('林默', '林默决定明天去城南。')).toBeNull()
      expect(wfName('老陈', '老陈说这东西不在明面上。')).toBeNull()
      expect(cuName('楠木盒', '那只楠木盒很旧。')).toBeNull()
      // 正例：本书同名的条目/角色各取本书自己的 id，不串到另一本书。
      expect(wfName('楠木盒')![0].payload.entryId).toBe(mine.boxEntryId)
      expect(wfName('楠木盒')![0].payload.entryId).not.toBe(other.boxEntryId)
      expect(cuName('林默')![0].payload.characterId).toBe(mine.linMoId)
      expect(cuName('林默')![0].payload.characterId).not.toBe(other.linMoId)
      // 换一本书解析：同一个名字取到的是另一本书的 id；该书的专属对象只在它自己的书内有效。
      const inOtherBox = parseEntityCandidates(db, other.novelId, 'world_fact', [wfItem({ payload: { entryName: '楠木盒', fact: '别书事实' }, evidenceQuote: '别书里的楠木盒。' })])
      expect(inOtherBox![0].payload.entryId).toBe(other.boxEntryId)
      const inOtherKey = parseEntityCandidates(db, other.novelId, 'world_fact', [wfItem({ payload: { entryName: '铜钥匙', fact: '别书事实' }, evidenceQuote: '阿青拿着铜钥匙。' })])
      expect(inOtherKey![0].payload.entryId).toBe(other.keyEntryId)
      const inOtherChar = parseEntityCandidates(db, other.novelId, 'character_update', [cuItem({ payload: { characterName: '阿青', note: '别书变化', field: 'goal' }, evidenceQuote: '阿青拿着铜钥匙。' })])
      expect(inOtherChar![0].payload.characterId).toBe(other.aQingId)
      // 另一本书里没有'老陈'：即使在主书里有，也不能跨书匹配。
      expect(parseEntityCandidates(db, other.novelId, 'character_update', [cuItem({ payload: { characterName: '老陈', note: 'x', field: 'goal' }, evidenceQuote: '老陈说。' })])).toBeNull()
    } finally {
      db.close()
    }
  })

  it('同名歧义：同书两条同名条目或同名角色时拒收，不猜第一条；其他唯一名字不受影响', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const { laoChenId } = ids(db, novelId)
      // 歧义出现前：唯一，可收。
      expect(parseEntityCandidates(db, novelId, 'world_fact', [wfItem()])).toHaveLength(1)
      expect(parseEntityCandidates(db, novelId, 'character_update', [cuItem()])).toHaveLength(1)
      // 再插一条同名世界书条目、同名角色。
      db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '楠木盒', 'item', '重复条目')").run(novelId)
      db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId)
      expect(parseEntityCandidates(db, novelId, 'world_fact', [wfItem()])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_update', [cuItem()])).toBeNull()
      // 混排：歧义项被跳过，唯一名字的那条仍收。
      const out = parseEntityCandidates(db, novelId, 'character_update', [
        cuItem(),
        cuItem({ payload: { characterName: '老陈', field: 'personality', note: '说话留半句。' }, evidenceQuote: '老陈说这东西不在明面上。' })
      ])
      expect(out).toHaveLength(1)
      expect(out![0].payload).toEqual({ characterId: laoChenId, characterName: '老陈', field: 'personality', note: '说话留半句。' })
    } finally {
      db.close()
    }
  })

  it('confidence：有限数字按值保留并夹到 [0,1]，其余（缺失/字符串/NaN/Infinity/布尔）一律 0.5', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const conf = (kind: 'world_fact' | 'character_update', confidence: unknown): number | undefined => {
        const item = kind === 'world_fact' ? wfItem({ confidence }) : cuItem({ confidence })
        const out = parseEntityCandidates(db, novelId, kind, [item])
        return out?.[0].confidence
      }
      for (const kind of ['world_fact', 'character_update'] as const) {
        expect(conf(kind, 0.85), kind).toBe(0.85)
        expect(conf(kind, 0), kind).toBe(0)
        expect(conf(kind, 1), kind).toBe(1)
        expect(conf(kind, 5), kind).toBe(1)
        expect(conf(kind, -2), kind).toBe(0)
        expect(conf(kind, 0.0001), kind).toBe(0.0001)
        expect(conf(kind, undefined), kind).toBe(0.5)
        expect(conf(kind, '0.9'), kind).toBe(0.5)
        expect(conf(kind, 'abc'), kind).toBe(0.5)
        expect(conf(kind, null), kind).toBe(0.5)
        expect(conf(kind, true), kind).toBe(0.5)
        expect(conf(kind, NaN), kind).toBe(0.5)
        expect(conf(kind, Infinity), kind).toBe(0.5)
        expect(conf(kind, -Infinity), kind).toBe(0.5)
        expect(conf(kind, [0.9]), kind).toBe(0.5)
      }
    } finally {
      db.close()
    }
  })

  it('空数组为合法空；非数组、kind 不匹配、非空全非法返回 null；最多按顺序收 3 条', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      for (const kind of ['world_fact', 'character_update'] as const) {
        expect(parseEntityCandidates(db, novelId, kind, [])).toEqual([])
        // 包括「对象包一层数组」也不拆包：非数组一律 null（与 A 批契约一致）。
        for (const raw of [null, undefined, '[]', '', '{}', {}, { candidates: [WORLD_FACT] }, 42, true]) {
          expect(parseEntityCandidates(db, novelId, kind, raw), kind + ' raw=' + String(raw)).toBeNull()
        }
      }
      // kind 必须与入参一致：B 的两类互换都不收，A/C 的 kind 也不收。
      expect(parseEntityCandidates(db, novelId, 'world_fact', [cuItem()])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_update', [wfItem()])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'world_fact', [SUMMARY, FORESHADOW, TIMELINE])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_update', [SUMMARY, FORESHADOW, TIMELINE])).toBeNull()
      // 非空全非法（结构错、缺字段、名称不唯一、引文不含名称）→ null。
      expect(parseEntityCandidates(db, novelId, 'world_fact', [
        null, 'x', 3, [], {}, { kind: 'world_fact' },
        wfItem({ payload: { entryName: '楠木盒' } }),
        wfItem({ payload: { fact: '缺条目名' } }),
        wfItem({ payload: { entryName: '虚构条目', fact: '有效事实' } }),
        wfItem({ evidenceQuote: '这句没有条目的名字。' }),
        { kind: 'foreshadow', payload: { entryName: '楠木盒', fact: '冒名' }, evidenceQuote: '那只楠木盒很旧。', confidence: 0.5 }
      ])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_update', [
        null, {}, { kind: 'character_update' },
        cuItem({ payload: { characterName: '林默' } }),
        cuItem({ payload: { note: '缺角色名' } }),
        cuItem({ payload: { characterName: '林默', field: 'appearance', note: '非法字段' } }),
        cuItem({ evidenceQuote: '这句没有角色的名字。' })
      ])).toBeNull()

      // 最多 3 条：5 条互不相同且合法 → 只收前 3 条，保持原顺序。
      const wfFive = SENTENCES.slice(0, 5).map((q, i) => wfItem({ payload: { entryName: '楠木盒', fact: '事实' + (i + 1) + '：楠木盒线索' }, evidenceQuote: '楠木盒线索' + (i + 1), confidence: 0.6 + i / 100 }))
      // 上面的引文不在正文，但 parser 不做正文校验（由运行器做）；这里只验数量与顺序。
      const capped = parseEntityCandidates(db, novelId, 'world_fact', wfFive)!
      expect(capped).toHaveLength(3)
      expect(capped.map((c) => c.payload.fact)).toEqual(['事实1：楠木盒线索', '事实2：楠木盒线索', '事实3：楠木盒线索'])
      expect(capped.map((c) => c.evidenceQuote)).toEqual(['楠木盒线索1', '楠木盒线索2', '楠木盒线索3'])
      expect(capped.map((c) => c.confidence)).toEqual([0.6, 0.61, 0.62])
      // 非法项排在前面时只跳过不占名额；第 4 条之后的合法项不再收。
      const cuMixed = parseEntityCandidates(db, novelId, 'character_update', [
        cuItem({ payload: { characterName: '虚构角色', note: '无效' }, evidenceQuote: SENTENCES[0] }),
        cuItem({ payload: { ...CHARACTER_UPDATE.payload, field: 'appearance' }, evidenceQuote: SENTENCES[0] }),
        cuItem({ payload: { characterName: '林默', field: 'goal', note: '变化一' }, evidenceQuote: SENTENCES[0] }),
        cuItem({ payload: { characterName: '林默', field: 'weakness', note: '变化二' }, evidenceQuote: SENTENCES[2] }),
        cuItem({ payload: { characterName: '老陈', field: 'personality', note: '变化三' }, evidenceQuote: SENTENCES[3] }),
        cuItem({ payload: { characterName: '老陈', field: 'background', note: '变化四（超出上限）' }, evidenceQuote: SENTENCES[3] })
      ])!
      expect(cuMixed).toHaveLength(3)
      expect(cuMixed.map((c) => c.payload.note)).toEqual(['变化一', '变化二', '变化三'])
      expect(cuMixed.map((c) => c.payload.field)).toEqual(['goal', 'weakness', 'personality'])
    } finally {
      db.close()
    }
  })
})

describe('D182 B 运行器：world_fact / character_update 走 LLM，逐类独立回退', () => {
  it('默认关闭：llm:false 不调模型，不写 llm/degraded，B 两类仍走确定性候选', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const run = createSettleRun(db, novelId, { chapterId, llm: false }, false)
      await processSettleRunLlm(db, run.id)
      expect(callLlmJson).not.toHaveBeenCalled()
      expect(run.scope.llm).toBeUndefined()
      const after = getSettleRun(db, novelId, run.id)
      expect(after.progress.llm).toBeUndefined()
      expect(after.progress.degraded).toBeUndefined()
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const rows = listCandidates(db, novelId, { runId: run.id })
      for (const kind of B_KINDS) {
        expect(det.some((c) => c.kind === kind), kind).toBe(true)
        expect(rows.filter((c) => c.kind === kind), kind).toMatchObject(det.filter((c) => c.kind === kind))
      }
    } finally {
      db.close()
    }
  })

  it('llm:true 成功：B 两类模型候选各自入队，取代本次确定性同类；模型只出待裁决候选，采纳前不写业务表', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { boxEntryId, linMoId } = ids(db, novelId)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      expect(llm.degraded).toBe(0)
      expect(degraded).toEqual([])

      const wf = rows.filter((c) => c.kind === 'world_fact')
      expect(wf).toHaveLength(1)
      expect(wf[0]).toMatchObject({
        kind: 'world_fact', op: 'add', status: 'pending',
        payload: { entryId: boxEntryId, entryName: '楠木盒', fact: WORLD_FACT.payload.fact },
        evidenceQuote: WORLD_FACT.evidenceQuote, confidence: 0.82
      })
      expect(wf[0].evidenceOffset).toBe(CHAPTER_CONTENT.indexOf(WORLD_FACT.evidenceQuote))

      const cu = rows.filter((c) => c.kind === 'character_update')
      expect(cu).toHaveLength(1)
      expect(cu[0]).toMatchObject({
        kind: 'character_update', op: 'update', status: 'pending',
        payload: { characterId: linMoId, characterName: '林默', field: 'goal', note: CHARACTER_UPDATE.payload.note },
        evidenceQuote: CHARACTER_UPDATE.evidenceQuote, confidence: 0.76
      })
      expect(cu[0].evidenceOffset).toBe(CHAPTER_CONTENT.indexOf(CHARACTER_UPDATE.evidenceQuote))

      // 确定性版同类不会混进来（确定性 world_fact 的 fact 是原句，确定性 character_update 的引文是第 3 句）。
      expect(det.filter((c) => c.kind === 'world_fact').length).toBeGreaterThan(0)
      expect(wf.some((c) => c.payload.fact === det.find((d) => d.kind === 'world_fact')!.payload.fact)).toBe(false)
      expect(cu.some((c) => c.evidenceQuote === det.find((d) => d.kind === 'character_update')!.evidenceQuote)).toBe(false)

      // 采纳前不落业务表。
      expect(db.prepare('SELECT COUNT(*) AS n FROM world_fact').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM world_entry').get()).toEqual({ n: 1 })
      expect(db.prepare('SELECT goal, background FROM character WHERE id = ?').get(linMoId)).toEqual({ goal: '', background: '' })
    } finally {
      db.close()
    }
  })

  it('接入契约：B 两标签各调一次，maxTokens 800、task=extraction，顺序在 A 三类之后，提示含章节、正文与名册', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { llm } = await runOnce(db, novelId, chapterId)
      const calls = vi.mocked(callLlmJson).mock.calls
      const labels = calls.map((call) => String(call[4]))
      // 按 B 的两个标签断言，不写死总调用数（C 批接入后总调用数会增加）。
      expect(callsFor('settle-world-fact')).toHaveLength(1)
      expect(callsFor('settle-character-update')).toHaveLength(1)
      // A 三期在前，B 两路紧随其后且相对顺序固定。
      expect(labels.slice(0, 3)).toEqual([...A_LABELS])
      expect(labels[3]).toBe('settle-world-fact')
      expect(labels[4]).toBe('settle-character-update')
      // 其后的任何调用只允许是 C 批的两类（B 阶段尚未接线时为空）。
      for (const extra of labels.slice(5)) expect(C_LABELS as readonly string[]).toContain(extra)
      // B 的两个标签每个只调一次（单章）。
      expect(labels.filter((l) => l === 'settle-world-fact')).toHaveLength(1)
      expect(labels.filter((l) => l === 'settle-character-update')).toHaveLength(1)

      for (const label of B_LABELS) {
        for (const call of callsFor(label)) {
          expect(call[1], label).toBe('extraction')
          const opts = call[2] as { novelId: number; maxTokens?: number; messages: Array<{ role: string; content: string }> }
          expect(opts.novelId, label).toBe(novelId)
          expect(opts.maxTokens, label).toBe(800)
          expect(opts.messages, label).toHaveLength(1)
          expect(opts.messages[0].role, label).toBe('user')
          const rendered = opts.messages[0].content
          expect(rendered, label).toContain('第1章 第一章')
          expect(rendered, label).toContain(CHAPTER_CONTENT)
          // 名册上下文：既有世界书条目名与角色名。
          for (const name of ['楠木盒', '林默', '老陈']) expect(rendered, label + ' 名册缺 ' + name).toContain(name)
        }
      }
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(calls.length)
    } finally {
      db.close()
    }
  })

  it.each([
    { name: '抛错', fail: (item: ReturnType<typeof wfItem>) => ({ item, error: new Error('world-timeout') }), reason: 'world-timeout', invalid: false },
    { name: '非空全非法（parse 返回 null）', fail: (item: ReturnType<typeof wfItem>) => ({ item: { ...item, payload: { entryName: '楠木盒', fact: '   ' } }, error: null }), reason: /解析失败|parse/, invalid: false },
    { name: '引文全不命中（运行器拒收）', fail: (item: ReturnType<typeof wfItem>) => ({ item: { ...item, evidenceQuote: '楠木盒沉在河底。' }, error: null }), reason: 'quote_rejected', invalid: true }
  ])('world_fact $name：只回退 world_fact，character_update 的模型候选照常保留', async ({ fail, reason, invalid }) => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { item, error } = fail(wfItem())
      const { rows, llm, degraded, totalCalls, run } = await runOnce(db, novelId, chapterId, {
        'settle-world-fact': error ?? [item]
      })
      // 只有 world_fact 降级；character_update 仍成功。
      expect(degraded).toHaveLength(1)
      expect(degraded[0]).toMatchObject({ chapterId, kind: 'world_fact' })
      if (reason instanceof RegExp) expect(degraded[0].reason).toMatch(reason)
      else expect(degraded[0].reason).toBe(reason)
      expect(llm.degraded).toBe(1)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      // world_fact 回退确定性；character_update 保留 LLM 结果。
      expect(rows.filter((c) => c.kind === 'world_fact')).toMatchObject(det.filter((c) => c.kind === 'world_fact'))
      const cu = rows.filter((c) => c.kind === 'character_update')
      expect(cu).toHaveLength(1)
      expect(cu[0]).toMatchObject({ ...CHARACTER_UPDATE, status: 'pending' })
      // 其他类（A 批、非 LLM 类）不受影响。
      expect(rows.find((c) => c.kind === 'foreshadow')).toMatchObject({ ...FORESHADOW, status: 'pending' })
      expect(rows.find((c) => c.kind === 'timeline_event')).toMatchObject({ ...TIMELINE, status: 'pending' })
      // invalid 只在运行器证据拒收分支出现，且带 chapterId/kind。
      const invalidList = (run.progress.invalid ?? []) as Array<{ chapterId: number; kind: string }>
      if (invalid) {
        expect(invalidList.some((x) => x.chapterId === chapterId && x.kind === 'world_fact')).toBe(true)
      } else {
        expect(invalidList.some((x) => x.kind === 'world_fact')).toBe(false)
      }
    } finally {
      db.close()
    }
  })

  it.each([
    { name: '抛错', fail: (item: ReturnType<typeof cuItem>) => ({ item, error: new Error('char-timeout') }), reason: 'char-timeout', invalid: false },
    { name: '非空全非法（parse 返回 null）', fail: (item: ReturnType<typeof cuItem>) => ({ item: { ...item, payload: { characterName: '林默', field: 'appearance', note: '想改外观' } }, error: null }), reason: /解析失败|parse/, invalid: false },
    { name: '引文全不命中（运行器拒收）', fail: (item: ReturnType<typeof cuItem>) => ({ item: { ...item, evidenceQuote: '林默在北风里走远了。' }, error: null }), reason: 'quote_rejected', invalid: true }
  ])('character_update $name：只回退 character_update，world_fact 的模型候选照常保留', async ({ fail, reason, invalid }) => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { item, error } = fail(cuItem())
      const { rows, llm, degraded, totalCalls, run } = await runOnce(db, novelId, chapterId, {
        'settle-character-update': error ?? [item]
      })
      expect(degraded).toHaveLength(1)
      expect(degraded[0]).toMatchObject({ chapterId, kind: 'character_update' })
      if (reason instanceof RegExp) expect(degraded[0].reason).toMatch(reason)
      else expect(degraded[0].reason).toBe(reason)
      expect(llm.degraded).toBe(1)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      // character_update 回退确定性；world_fact 保留 LLM 结果。
      expect(rows.filter((c) => c.kind === 'character_update')).toMatchObject(det.filter((c) => c.kind === 'character_update'))
      const wf = rows.filter((c) => c.kind === 'world_fact')
      expect(wf).toHaveLength(1)
      expect(wf[0]).toMatchObject({ ...WORLD_FACT, status: 'pending' })
      // invalid 只在运行器证据拒收分支出现，且带 chapterId/kind。
      const invalidList = (run.progress.invalid ?? []) as Array<{ chapterId: number; kind: string }>
      if (invalid) {
        expect(invalidList.some((x) => x.chapterId === chapterId && x.kind === 'character_update')).toBe(true)
      } else {
        expect(invalidList.some((x) => x.kind === 'character_update')).toBe(false)
      }
    } finally {
      db.close()
    }
  })

  it('空数组合法：B 两类返回 [] 时不补确定性候选、不记降级，A 批照常入队', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId, {
        'settle-world-fact': [], 'settle-character-update': []
      })
      for (const kind of B_KINDS) {
        // 确定性版确有该类，但 LLM 的合法空 [] 表示「本章无候选」，不进入回退。
        expect(det.some((c) => c.kind === kind), kind).toBe(true)
        expect(rows.some((c) => c.kind === kind), kind).toBe(false)
      }
      expect(degraded.filter((d) => (B_KINDS as readonly string[]).includes(String(d.kind)))).toEqual([])
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      // A 批照常。
      expect(rows.find((c) => c.kind === 'chapter_summary')).toMatchObject({ ...SUMMARY, status: 'pending' })
      expect(rows.find((c) => c.kind === 'foreshadow')).toMatchObject({ ...FORESHADOW, status: 'pending' })
      expect(rows.find((c) => c.kind === 'timeline_event')).toMatchObject({ ...TIMELINE, status: 'pending' })
    } finally {
      db.close()
    }
  })

  it('上限：运行器只入库前 3 条，偏移按正文计算（5 条互不相同且都在正文中）', async () => {
    const db = makeDb()
    try {
      const content5 = '楠木盒的第一条线索。楠木盒的第二条线索。楠木盒的第三条线索。楠木盒的第四条线索。楠木盒的第五条线索。'
      const { novelId, chapterId } = seedBook(db, content5)
      const quotes = content5.match(/[^。]+。/g) as string[]
      expect(quotes).toHaveLength(5)
      const items = quotes.map((evidenceQuote, i) => wfItem({
        payload: { entryName: '楠木盒', fact: '世界事实' + (i + 1) }, evidenceQuote, confidence: 0.5 + i / 10
      }))
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId, {
        'settle-world-fact': items,
        'settle-character-update': [],
        'settle-chapter-summary': [{ ...SUMMARY, evidenceQuote: quotes[0] }],
        'settle-foreshadow': [], 'settle-timeline-event': []
      })
      expect(degraded).toEqual([])
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      const wf = rows.filter((c) => c.kind === 'world_fact')
      expect(wf.map((c) => c.payload.fact)).toEqual(['世界事实1', '世界事实2', '世界事实3'])
      expect(wf.map((c) => c.evidenceQuote)).toEqual(quotes.slice(0, 3))
      expect(wf.map((c) => c.evidenceOffset)).toEqual(quotes.slice(0, 3).map((q) => content5.indexOf(q)))
      expect(wf.map((c) => c.confidence)).toEqual([0.5, 0.6, 0.7])
      expect(rows.some((c) => c.kind === 'world_fact' && String(c.payload.fact).includes('4'))).toBe(false)
    } finally {
      db.close()
    }
  })

  it('去重：同章同类同引文只留一行且重复也计成功；同章同角色不同引文各自成行', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      // character_update 三条：第 1、3 句各一条，再重复一条第 3 句；world_fact 为空。
      const cuDup = cuItem({ payload: { characterName: '林默', field: 'goal', note: '同章同引文重复项' }, evidenceQuote: SENTENCES[2] })
      const cuA = cuItem({ payload: { characterName: '林默', field: 'goal', note: '决定去城南。' }, evidenceQuote: SENTENCES[2] })
      const cuB = cuItem({ payload: { characterName: '林默', field: 'weakness', note: '对旧物格外上心。' }, evidenceQuote: SENTENCES[0] })
      const first = await runOnce(db, novelId, chapterId, {
        'settle-world-fact': [], 'settle-character-update': [cuA, cuB, cuDup]
      })
      const cu = first.rows.filter((c) => c.kind === 'character_update')
      expect(cu.map((c) => c.evidenceQuote)).toEqual([SENTENCES[2], SENTENCES[0]])
      expect(cu.map((c) => c.payload.note)).toEqual(['决定去城南。', '对旧物格外上心。'])
      expect(Number(first.run.progress.duplicates)).toBeGreaterThanOrEqual(1)
      expect(first.degraded).toEqual([])
      expect(first.llm.degraded).toBe(0)
      expect(first.llm.used + first.llm.degraded).toBe(first.totalCalls)

      // 同一章用同一批模型响应再跑一次：B 类不新建行，重复计成功、不降级。
      const again = await runOnce(db, novelId, chapterId, {
        'settle-world-fact': [], 'settle-character-update': [cuA, cuB]
      })
      expect(again.rows.filter((c) => (B_KINDS as readonly string[]).includes(c.kind))).toEqual([])
      expect(Number(again.run.progress.duplicates)).toBeGreaterThanOrEqual(2)
      expect(again.degraded.filter((d) => (B_KINDS as readonly string[]).includes(String(d.kind)))).toEqual([])
      expect(again.llm.degraded).toBe(0)
      expect(again.llm.used + again.llm.degraded).toBe(again.totalCalls)
      const all = listCandidates(db, novelId, {})
      expect(all.filter((c) => c.kind === 'character_update')).toHaveLength(2)
      expect(all.filter((c) => c.kind === 'world_fact')).toHaveLength(0)
    } finally {
      db.close()
    }
  })

  it('采纳后回读：world_fact 写 entry_id/fact/引文/章；character_update 写对应字段；重复采纳被拒且不重复追加', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { boxEntryId, linMoId } = ids(db, novelId)
      const wfItem2 = wfItem({ payload: { entryName: '楠木盒', fact: '盒底还有一道新划痕。' }, evidenceQuote: '那只楠木盒很旧。' })
      // 两条 character_update：不同引文、同一 note，用来验证采纳时 before.includes(note) 不重复追加。
      const cu1 = cuItem()
      const cu2 = cuItem({ payload: { characterName: '林默', field: 'goal', note: CHARACTER_UPDATE.payload.note }, evidenceQuote: SENTENCES[2] })
      const { rows } = await runOnce(db, novelId, chapterId, {
        'settle-world-fact': [wfItem2],
        'settle-character-update': [cu1, cu2]
      })
      const wfRow = rows.find((c) => c.kind === 'world_fact')!
      const cuRows = rows.filter((c) => c.kind === 'character_update')
      expect(cuRows).toHaveLength(2)
      expect(wfRow).toMatchObject({ ...wfItem2, status: 'pending' })
      // 采纳前：业务表不变。
      expect(db.prepare('SELECT COUNT(*) AS n FROM world_fact').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT goal FROM character WHERE id = ?').get(linMoId)).toEqual({ goal: '' })

      // 采纳 world_fact → 回读 world_fact 行；不新建/不改动 world_entry。
      const wfApplied = adoptCandidate(db, novelId, wfRow.id).applied
      expect(wfApplied.targetType).toBe('world_fact')
      expect(wfApplied.candidate.status).toBe('adopted')
      const factRows = db.prepare(
        'SELECT novel_id AS novelId, entry_id AS entryId, chapter_id AS chapterId, fact, evidence_quote AS evidenceQuote FROM world_fact'
      ).all()
      expect(factRows).toEqual([{
        novelId, entryId: boxEntryId, chapterId,
        fact: wfItem2.payload.fact, evidenceQuote: wfItem2.evidenceQuote
      }])
      expect(db.prepare('SELECT COUNT(*) AS n FROM world_entry WHERE novel_id = ?').get(novelId)).toEqual({ n: 1 })
      expect(() => adoptCandidate(db, novelId, wfRow.id)).toThrow('已处置')

      // 采纳两条 character_update → 只写 goal 列，note 只追加一次。
      for (const cand of cuRows) {
        const applied = adoptCandidate(db, novelId, cand.id).applied
        expect(applied.targetType).toBe('character')
        expect(applied.targetId).toBe(linMoId)
        expect(applied.candidate.status).toBe('adopted')
      }
      expect(db.prepare('SELECT background, goal, weakness, personality FROM character WHERE id = ?').get(linMoId)).toEqual({
        background: '', goal: '【第1章】' + CHARACTER_UPDATE.payload.note, weakness: '', personality: ''
      })
      // 另一个角色（老陈）与其他字段未被误写。
      const chen = db.prepare("SELECT id FROM character WHERE novel_id = ? AND name = '老陈'").get(novelId) as { id: number }
      expect(db.prepare('SELECT background, goal, weakness, personality FROM character WHERE id = ?').get(chen.id)).toEqual({
        background: '', goal: '', weakness: '', personality: ''
      })
      expect(db.prepare('SELECT COUNT(*) AS n FROM character_relation').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM memory_entry').get()).toEqual({ n: 0 })
    } finally {
      db.close()
    }
  })

  it('采纳后回读：field 非缺省时写入对应列（personality），不污染 background', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { linMoId } = ids(db, novelId)
      const cu = cuItem({ payload: { characterName: '林默', field: 'personality', note: '遇事先沉默，再开口。' }, evidenceQuote: SENTENCES[0] })
      const { rows } = await runOnce(db, novelId, chapterId, { 'settle-character-update': [cu] })
      const cand = rows.find((c) => c.kind === 'character_update')!
      expect(cand.payload.field).toBe('personality')
      adoptCandidate(db, novelId, cand.id)
      expect(db.prepare('SELECT background, goal, weakness, personality FROM character WHERE id = ?').get(linMoId)).toEqual({
        background: '', goal: '', weakness: '', personality: '【第1章】遇事先沉默，再开口。'
      })
    } finally {
      db.close()
    }
  })
})

it('只出现在更长正名中的短名不能认领引文，另有独立提及时可以', () => {
  const db = makeDb()
  try {
    const { novelId } = seedBook(db)
    db.prepare("INSERT INTO character (novel_id, name) VALUES (?, '林默然')").run(novelId)
    db.prepare("INSERT INTO world_entry (novel_id, name) VALUES (?, '楠木盒子')").run(novelId)
    const parse = (evidenceQuote: string) => parseEntityCandidates(db, novelId, 'character_update', [cuItem({ evidenceQuote })])
    expect(parse('林默然决定独行。')).toBeNull()
    expect(parse('林默然向林默告别。')).toHaveLength(1)
    expect(parseEntityCandidates(db, novelId, 'world_fact', [wfItem({ evidenceQuote: '楠木盒子消失了。' })])).toBeNull()
    const text = '林默' + '风'.repeat(297) + '😀'
    expect(parse(text)?.[0].evidenceQuote).toBe(text.slice(0, 299))
  } finally { db.close() }
})
