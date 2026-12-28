// D183（战役十一阶段三批 C）：在 B 之上扩展 character_relation / memory_entry，四类实体候选统一走 parseEntityCandidates。
// 本文件将来放到仓库 tests/ 下，导入路径均相对 tests/；用内存 SQLite + vi.mock callLlmJson，不真调模型。
// 覆盖：C 两类的合法值与误判、引文（同句/截断/缺省）、relation ≤8 字、memory 只收 book/plot、四类逐类独立回退、
//       去重、3 条上限、采纳后回读（relations / memory_entry 表与「不越界写作者记忆」）、名册、置信度、空结果。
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

// 夹具正文五句：第 1 句只有林默；第 2 句同时有老陈、林默、楠木盒（C 的关系/条目引文）；第 3 句林默决定；第 4 句老陈；第 5 句楠木盒。
const CHAPTER_CONTENT = '黄昏时，林默站在铺子门口。老陈把一只旧楠木盒推到林默面前。林默决定明天去城南。老陈说这东西不在明面上。楠木盒的盒底刻着一行小字。'
const SENTENCES = CHAPTER_CONTENT.match(/[^。]+。/g) as string[]

// 七条沉淀标签：A 三类 + B 两类 + C 两类。
const A_LABELS = ['settle-chapter-summary', 'settle-foreshadow', 'settle-timeline-event'] as const
const B_LABELS = ['settle-world-fact', 'settle-character-update'] as const
const C_LABELS = ['settle-character-relation', 'settle-memory-entry'] as const
// 候选与降级记录里的 kind 用下划线，和上面的 label 区分开。
const C_KINDS = ['character_relation', 'memory_entry'] as const
const ENTITY_KINDS = ['world_fact', 'character_update', 'character_relation', 'memory_entry'] as const

const SUMMARY = {
  kind: 'chapter_summary', op: 'update',
  payload: { summary: '老陈把旧楠木盒交给林默，林默决定去城南查证。' }, evidenceQuote: '林默决定明天去城南。', confidence: 0.88
}
const FORESHADOW = {
  kind: 'foreshadow', op: 'add',
  payload: { content: '盒底刻字是条线索', hint: '查清刻字来历' }, evidenceQuote: '楠木盒的盒底刻着一行小字。', confidence: 0.7
}
const TIMELINE = {
  kind: 'timeline_event', op: 'add',
  payload: { title: '林默守店', content: '黄昏时林默站在铺子门口', timeRef: '黄昏' }, evidenceQuote: '黄昏时，林默站在铺子门口。', confidence: 0.7
}
// B 两类（C 模式下仍须有效）：引文与 fact/note 都与确定性版不同，便于区分来源。
const WORLD_FACT = {
  kind: 'world_fact', op: 'add',
  payload: { entryName: '楠木盒', fact: '楠木盒的盒底刻着一行小字，像是某种记号。' },
  evidenceQuote: '楠木盒的盒底刻着一行小字。', confidence: 0.82
}
const CHARACTER_UPDATE = {
  kind: 'character_update', op: 'update',
  payload: { characterName: '林默', field: 'goal', note: '站在铺子门口等老陈，心里惦记着那只旧楠木盒。' },
  evidenceQuote: '黄昏时，林默站在铺子门口。', confidence: 0.76
}
// C：关系从老陈指向林默，引文是同时含两名字的第 2 句；确定性版是 林默→老陈「同场互动」，二者可区分。
const RELATION = {
  kind: 'character_relation', op: 'add',
  payload: { fromName: '老陈', toName: '林默', relation: '委托', note: '老陈把旧楠木盒推到林默面前，托他查看来历。' },
  evidenceQuote: '老陈把一只旧楠木盒推到林默面前。', confidence: 0.8
}
// C：长期记忆只收 owner='book'、kind='plot'；确定性版候选在同一句但带 source 字段，可区分。
const MEMORY_ENTRY = {
  kind: 'memory_entry', op: 'add',
  payload: { owner: 'book', kind: 'plot', text: '林默决定明天去城南，查清楠木盒盒底刻字的来历。' },
  evidenceQuote: '林默决定明天去城南。', confidence: 0.74
}

const DEFAULTS: Record<string, unknown> = {
  'settle-chapter-summary': [SUMMARY],
  'settle-foreshadow': [FORESHADOW],
  'settle-timeline-event': [TIMELINE],
  'settle-world-fact': [WORLD_FACT],
  'settle-character-update': [CHARACTER_UPDATE],
  'settle-character-relation': [RELATION],
  'settle-memory-entry': [MEMORY_ENTRY]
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

/** 另一本书：有自己专属角色/条目，也有与主书同名的角色，用来验证按书隔离与唯一 id。 */
function seedOtherBook(db: DatabaseSync): { novelId: number; aQingId: number; linMoId: number; laoChenId: number; keyEntryId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('另一本书','他山')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const keyEntryId = Number(db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '铜钥匙', 'item', '别书物件')").run(novelId).lastInsertRowid)
  const aQingId = Number(db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '阿青', 'roster', '')").run(novelId).lastInsertRowid)
  const linMoId = Number(db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId).lastInsertRowid)
  const laoChenId = Number(db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '老陈', 'roster', '')").run(novelId).lastInsertRowid)
  return { novelId, aQingId, linMoId, laoChenId, keyEntryId }
}

function ids(db: DatabaseSync, novelId: number): { boxEntryId: number; linMoId: number; laoChenId: number } {
  const box = db.prepare("SELECT id FROM world_entry WHERE novel_id = ? AND name = '楠木盒'").get(novelId) as { id: number }
  const lin = db.prepare("SELECT id FROM character WHERE novel_id = ? AND name = '林默'").get(novelId) as { id: number }
  const chen = db.prepare("SELECT id FROM character WHERE novel_id = ? AND name = '老陈'").get(novelId) as { id: number }
  return { boxEntryId: Number(box.id), linMoId: Number(lin.id), laoChenId: Number(chen.id) }
}

type LlmProgress = { used: number; degraded: number }
type DegradedEntry = { chapterId: number; kind?: string; reason: string }

/** 单章 llm:true 跑一遍，顺带校验运行器终态与计数恒等式（used + degraded = 本次总调用数）。 */
async function runOnce(db: DatabaseSync, novelId: number, chapterId: number, overrides: Record<string, unknown> = {}) {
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

const relItem = (over: Record<string, unknown> = {}) => ({ ...RELATION, payload: { ...RELATION.payload }, ...over })
const memItem = (over: Record<string, unknown> = {}) => ({ ...MEMORY_ENTRY, payload: { ...MEMORY_ENTRY.payload }, ...over })
const wfItem = (over: Record<string, unknown> = {}) => ({ ...WORLD_FACT, payload: { ...WORLD_FACT.payload }, ...over })
const cuItem = (over: Record<string, unknown> = {}) => ({ ...CHARACTER_UPDATE, payload: { ...CHARACTER_UPDATE.payload }, ...over })

beforeEach(() => {
  vi.mocked(callLlmJson).mockReset()
})

describe('D183 C 解析器：character_relation 与 memory_entry', () => {
  it('character_relation 合法值：名字查到两端 id（方向按模型），op 固定 add，忽略模型 id/权重/双向等无关字段', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const { linMoId, laoChenId } = ids(db, novelId)
      // 模型把 fromId/toId 写反并伪造，还带 storysphere 风格的 weight/is_bidirectional：全部忽略，按名字重查。
      const [rel] = parseEntityCandidates(db, novelId, 'character_relation', [{
        ...relItem(),
        op: 'update', id: 321, novelId: 8888, tier: 'core', layer: 2,
        payload: {
          fromId: linMoId, toId: laoChenId, fromName: ' 老陈 ', toName: ' 林默 ',
          relation: ' 委托 ', note: '  老陈把旧楠木盒推到林默面前，托他查看来历。  ',
          weight: 9, is_bidirectional: true, isBidirectional: true, since: '三十年前'
        },
        evidenceQuote: '  老陈把一只旧楠木盒推到林默面前。  '
      }])!
      expect(rel).toEqual({
        kind: 'character_relation', op: 'add',
        payload: {
          fromId: laoChenId, toId: linMoId, fromName: '老陈', toName: '林默',
          relation: '委托', note: '老陈把旧楠木盒推到林默面前，托他查看来历。'
        },
        evidenceQuote: '老陈把一只旧楠木盒推到林默面前。', confidence: 0.8
      })
      expect(rel.payload.fromId).not.toBe(linMoId)
      expect(Object.keys(rel).sort()).toEqual(['confidence', 'evidenceQuote', 'kind', 'op', 'payload'])
      expect(Object.keys(rel.payload).sort()).toEqual(['fromId', 'fromName', 'note', 'relation', 'toId', 'toName'])

      // 反向：林默→老陈，id 跟随方向，不按 id 排序。
      const [reversed] = parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ payload: { fromName: '林默', toName: '老陈', relation: '受托' }, evidenceQuote: '老陈把一只旧楠木盒推到林默面前。' })
      ])!
      expect(reversed.payload).toMatchObject({ fromId: linMoId, toId: laoChenId, fromName: '林默', toName: '老陈', relation: '受托' })
    } finally {
      db.close()
    }
  })

  it('character_relation 两端必须是本书唯一角色：别名、子串、跨书、虚构、同名歧义、世界书条目名都拒收', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const other = seedOtherBook(db)
      db.prepare("UPDATE character SET aliases_json = ? WHERE novel_id = ? AND name = '林默'").run(JSON.stringify(['默哥']), novelId)
      db.prepare("UPDATE character SET aliases_json = ? WHERE novel_id = ? AND name = '老陈'").run(JSON.stringify(['陈叔']), novelId)
      const parse = (fromName: unknown, toName: unknown, evidenceQuote = '老陈把一只旧楠木盒推到林默面前。') =>
        parseEntityCandidates(db, novelId, 'character_relation', [relItem({ payload: { fromName, toName, relation: '委托' }, evidenceQuote })])

      // fromName 有问题（toName=林默 合法）。
      expect(parse('陈叔', '林默')).toBeNull() // 别名
      expect(parse('老', '林默')).toBeNull() // 子串
      expect(parse('阿青', '林默')).toBeNull() // 跨书角色
      expect(parse('苏晚', '林默')).toBeNull() // 虚构
      expect(parse('楠木盒', '林默', '楠木盒被推到林默面前。')).toBeNull() // 世界书条目名不是角色
      expect(parse('', '林默')).toBeNull()
      expect(parse('   ', '林默')).toBeNull()
      expect(parse(7, '林默')).toBeNull()
      expect(parse(['老陈'], '林默')).toBeNull()
      // toName 有问题（fromName=老陈 合法）。
      expect(parse('老陈', '默哥')).toBeNull()
      expect(parse('老陈', '林')).toBeNull()
      expect(parse('老陈', '阿青')).toBeNull()
      expect(parse('老陈', '苏晚')).toBeNull()
      expect(parse('老陈', '楠木盒', '老陈把楠木盒推过来。')).toBeNull()
      expect(parse('老陈', '')).toBeNull()
      expect(parse('老陈', undefined)).toBeNull()
      expect(parse('老陈', 0)).toBeNull()
      // 只给模型 id、不给名字：不能只凭 id 建关系。
      expect(parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ payload: { fromId: ids(db, novelId).laoChenId, toId: ids(db, novelId).linMoId, relation: '委托' } })
      ])).toBeNull()

      // 同书出现第二个「老陈」→ 歧义拒收；另一端仍唯一。
      db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '老陈', 'roster', '')").run(novelId)
      expect(parse('老陈', '林默')).toBeNull()
      expect(parse('林默', '老陈')).toBeNull()

      // 另一本书里两个名字都唯一：按那本书解析到那本书的 id（阿青→林默），且主书的别名不影响别书。
      const inOther = parseEntityCandidates(db, other.novelId, 'character_relation', [
        relItem({ payload: { fromName: '阿青', toName: '林默', relation: '同门' }, evidenceQuote: '阿青把铜钥匙递给林默。' })
      ])
      expect(inOther![0].payload).toMatchObject({ fromId: other.aQingId, toId: other.linMoId, fromName: '阿青', toName: '林默' })
      // 别书没有楠木盒/老陈的第二个条目，但有同名林默/老陈；主书独有的「虚构角色」仍不可跨书。
      expect(parseEntityCandidates(db, other.novelId, 'character_relation', [
        relItem({ payload: { fromName: '阿青', toName: '虚构角色', relation: '同门' }, evidenceQuote: '阿青看着虚构角色。' })
      ])).toBeNull()
    } finally {
      db.close()
    }
  })

  it('character_relation 必须两个不同的人，且两个名字都出现在引文（截断后的）里', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      // 同一个人：即便引文里名字出现两次，也拒收。
      expect(parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ payload: { fromName: '林默', toName: '林默', relation: '独处' }, evidenceQuote: '林默想起林默说过的话。' })
      ])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ payload: { fromName: '老陈', toName: '老陈', relation: '自语' }, evidenceQuote: '老陈把老陈的烟袋收好。' })
      ])).toBeNull()
      // 引文只含一个名字 / 一个都不含 → 拒收（同句提到双方是硬条件）。
      expect(parseEntityCandidates(db, novelId, 'character_relation', [relItem({ evidenceQuote: '老陈说这东西不在明面上。' })])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_relation', [relItem({ evidenceQuote: '林默决定明天去城南。' })])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'character_relation', [relItem({ evidenceQuote: '楠木盒的盒底刻着一行小字。' })])).toBeNull()
      // 引文缺失/空白/非字符串 → 拒收。
      for (const evidenceQuote of ['', '   ', 123, null, undefined, ['老陈把一只旧楠木盒推到林默面前。']]) {
        expect(parseEntityCandidates(db, novelId, 'character_relation', [relItem({ evidenceQuote })]), String(evidenceQuote)).toBeNull()
      }
      // 引文超 300：先截断；两名字都在前 300 内可收，截断后引文恰为 300。
      const longQuote = '老陈把一只旧楠木盒推到林默面前。' + '后'.repeat(400)
      const [ok] = parseEntityCandidates(db, novelId, 'character_relation', [relItem({ evidenceQuote: '  ' + longQuote + '  ' })])!
      expect(ok.evidenceQuote).toHaveLength(300)
      expect(ok.evidenceQuote.startsWith('老陈把一只旧楠木盒推到林默面前。')).toBe(true)
      // 混排：只含一个名字的被跳过，两个名字都在的那条保留。
      const mixed = parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ evidenceQuote: '林默决定明天去城南。', payload: { ...RELATION.payload, fromName: '老陈' } }),
        relItem({ evidenceQuote: '老陈把一只旧楠木盒推到林默面前。' })
      ])
      expect(mixed).toHaveLength(1)
      expect(mixed![0].payload).toMatchObject({ fromName: '老陈', toName: '林默', relation: '委托' })
    } finally {
      db.close()
    }
  })

  it('relation：去首尾空格后非空且 ≤8 字；恰好 8 字可收，9 字过长拒收；非字符串/空白拒收', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const rel = (relation: unknown) => parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ payload: { ...RELATION.payload, relation } })
      ])
      expect(rel('委托')![0].payload.relation).toBe('委托')
      expect(rel('  对手  ')![0].payload.relation).toBe('对手')
      const exactly8 = '既是师徒又是对手' // 8 个 UTF-16 码元
      expect(exactly8).toHaveLength(8)
      expect(rel(exactly8)![0].payload.relation).toBe(exactly8)
      const nine = '既是师徒又是老对手'
      expect(nine).toHaveLength(9)
      // 过长拒收，而不是悄悄截成 8 字。
      expect(rel(nine)).toBeNull()
      for (const relation of ['', '   ', '\n\t', 1, null, undefined, true, ['委托'], { name: '委托' }, '委托与试探和利用与背叛']) {
        expect(rel(relation), String(relation)).toBeNull()
      }
      // 混排：过长的那条被跳过，合法的保留。
      const mixed = parseEntityCandidates(db, novelId, 'character_relation', [
        relItem({ payload: { ...RELATION.payload, relation: nine } }),
        relItem({ payload: { ...RELATION.payload, relation: exactly8 } })
      ])
      expect(mixed).toHaveLength(1)
      expect(mixed![0].payload.relation).toBe(exactly8)
    } finally {
      db.close()
    }
  })

  it('relation 的 note：可缺省为引文（含截断后的引文），最长 300', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const parse = (payload: Record<string, unknown>, evidenceQuote: unknown = RELATION.evidenceQuote) =>
        parseEntityCandidates(db, novelId, 'character_relation', [relItem({ payload, evidenceQuote })])
      // 缺省 note → 引文原文。
      expect(parse({ fromName: '老陈', toName: '林默', relation: '委托' })![0].payload.note).toBe(RELATION.evidenceQuote)
      // 空串/空白 note → 也回落引文；非字符串 note 同样不写入脏值（回落引文），不产生非字符串 note。
      for (const note of ['', '   ', null, undefined, 123, ['x'], {}]) {
        const out = parse({ fromName: '老陈', toName: '林默', relation: '委托', note })
        expect(out, String(note)).not.toBeNull()
        expect(out![0].payload.note, String(note)).toBe(RELATION.evidenceQuote)
      }
      // 显式 note：去首尾空格、最多 300。
      const [withNote] = parse({ fromName: '老陈', toName: '林默', relation: '委托', note: '  托他查看来历  ' })!
      expect(withNote.payload.note).toBe('托他查看来历')
      const [longNote] = parse({ fromName: '老陈', toName: '林默', relation: '委托', note: '记'.repeat(350) })!
      expect(String(longNote.payload.note)).toHaveLength(300)
      // 缺省 note 用截断后的引文：引文 400 字，note 也必须是 300 字而不是 400 字。
      const longQuote = '老陈把一只旧楠木盒推到林默面前。' + '后'.repeat(400)
      const [quoted] = parse({ fromName: '老陈', toName: '林默', relation: '委托' }, longQuote)!
      expect(quoted.evidenceQuote).toHaveLength(300)
      expect(quoted.payload.note).toBe(quoted.evidenceQuote)
      expect(String(quoted.payload.note)).toHaveLength(300)
    } finally {
      db.close()
    }
  })

  it('memory_entry 合法值：只收 owner=book、kind=plot，缺省补齐；op 固定 add，忽略 id/来源/无关字段', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const [full] = parseEntityCandidates(db, novelId, 'memory_entry', [{
        ...memItem(),
        op: 'update', id: 66, novelId: 9999, tier: 'long', layer: 'mid',
        payload: { owner: 'book', kind: 'plot', text: '  林默决定明天去城南，查清盒底刻字来历。  ', source: 'author', scope: 'global', id: 5 },
        evidenceQuote: '  林默决定明天去城南。  ', confidence: 0.9
      }])!
      expect(full).toEqual({
        kind: 'memory_entry', op: 'add',
        payload: { owner: 'book', kind: 'plot', text: '林默决定明天去城南，查清盒底刻字来历。' },
        evidenceQuote: '林默决定明天去城南。', confidence: 0.9
      })
      expect(Object.keys(full).sort()).toEqual(['confidence', 'evidenceQuote', 'kind', 'op', 'payload'])
      expect(Object.keys(full.payload).sort()).toEqual(['kind', 'owner', 'text'])

      // 缺省补齐：payload 只有 text 时补全为 book/plot；只缺一个也补。
      const [bare] = parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ payload: { text: '只写正文：老陈把旧楠木盒推到林默面前。' } })])!
      expect(bare.payload).toEqual({ owner: 'book', kind: 'plot', text: '只写正文：老陈把旧楠木盒推到林默面前。' })
      const [ownerOnly] = parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ payload: { owner: 'book', text: '只给 owner。' } })])!
      expect(ownerOnly.payload).toEqual({ owner: 'book', kind: 'plot', text: '只给 owner。' })
      const [kindOnly] = parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ payload: { kind: 'plot', text: '只给 kind。' } })])!
      expect(kindOnly.payload).toEqual({ owner: 'book', kind: 'plot', text: '只给 kind。' })
      // 只写正文、不给引文 → 缺引文仍拒收（引文由运行器再校验）。
      expect(parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ payload: { text: '没有引文。' }, evidenceQuote: '   ' })])).toBeNull()
    } finally {
      db.close()
    }
  })

  it('memory_entry 越权拒绝：显式其他 owner 或 kind（含大小写/空白串/非字符串）一律拒收；仅首尾空白且 trim 后等于 book/plot 的写法归一', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const mem = (payload: Record<string, unknown>) => parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ payload })])
      // owner 只允许 book；author 尤其危险（adopt 会把 author 写到 owner='author', novel_id=0 的作者记忆）。
      for (const owner of ['author', 'user', 'global', 'book2', 'Book', 'BOOK', '', '   ', 1, true, ['book'], { owner: 'book' }]) {
        expect(mem({ owner, kind: 'plot', text: '试图越界写作者记忆。' }), 'owner=' + String(owner)).toBeNull()
      }
      // 仅首尾空白、trim 后就是 book/plot 的写法按同一值归一（不是「其他」值）；大小写不同仍拒收。
      expect(mem({ owner: ' book ', kind: 'plot', text: '首尾空白归一。' })).toMatchObject([{ payload: { owner: 'book', kind: 'plot', text: '首尾空白归一。' } }])
      // kind 只允许 plot；即便 owner 合法。
      for (const kind of ['decision', 'character', 'world', 'style', 'preference', 'plot2', 'Plot', 'PLOT', '', '   ', 0, false, ['plot']]) {
        expect(mem({ owner: 'book', kind, text: '试图写其他类型的记忆。' }), 'kind=' + String(kind)).toBeNull()
      }
      expect(mem({ owner: 'book', kind: ' plot ', text: '首尾空白归一。' })).toMatchObject([{ payload: { owner: 'book', kind: 'plot', text: '首尾空白归一。' } }])
      // 两个都错、只错一个都拒收。
      expect(mem({ owner: 'author', kind: 'decision', text: '两错。' })).toBeNull()
      // 混排：越权项被跳过，合法的保留。
      const mixed = parseEntityCandidates(db, novelId, 'memory_entry', [
        memItem({ payload: { owner: 'author', kind: 'plot', text: '越权一' } }),
        memItem({ payload: { owner: 'book', kind: 'decision', text: '越权二' } }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: '本书约定：旧物不轻弃。' }, evidenceQuote: SENTENCES[4] })
      ])
      expect(mixed).toHaveLength(1)
      expect(mixed![0].payload).toEqual({ owner: 'book', kind: 'plot', text: '本书约定：旧物不轻弃。' })
    } finally {
      db.close()
    }
  })

  it('memory_entry 的 text：去首尾空格、非字符串或空拒收、超 300 截断；恰好 300 保留；引文规则同 A', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      // 不设默认引文，才能测「引文为 undefined」本身。
      const mem = (text: unknown, evidenceQuote: unknown) =>
        parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ payload: { owner: 'book', kind: 'plot', text }, evidenceQuote })])
      const [long] = mem('  ' + '忆'.repeat(350) + '  ', MEMORY_ENTRY.evidenceQuote)!
      expect(String(long.payload.text)).toBe('忆'.repeat(300))
      expect(String(long.payload.text)).toHaveLength(300)
      const exact300 = '记'.repeat(300)
      expect(mem(exact300, MEMORY_ENTRY.evidenceQuote)![0].payload.text).toBe(exact300)
      for (const text of ['', '   ', '\t\n', 123, 0, null, undefined, true, ['记忆'], { text: '记忆' }]) {
        expect(mem(text, MEMORY_ENTRY.evidenceQuote), 'text=' + String(text)).toBeNull()
      }
      // 引文：trim 后非空、≤300 截断；缺失/空白/非字符串拒收；不要求正文名称出现在引文（记忆没有实体名）。
      const longQuote = '林默决定明天去城南。' + '续'.repeat(400)
      const [clipped] = mem('一段长期记忆。', '  ' + longQuote + '  ')!
      expect(clipped.evidenceQuote).toHaveLength(300)
      for (const evidenceQuote of ['', '   ', 5, null, undefined, ['林默决定明天去城南。']]) {
        expect(mem('一段长期记忆。', evidenceQuote), 'quote=' + String(evidenceQuote)).toBeNull()
      }
    } finally {
      db.close()
    }
  })

  it('C 两类共同规则：confidence 夹取与缺省、op 固定 add、空数组合法、非数组/全非法 null、kind 必须匹配、最多收 3 条', () => {
    const db = makeDb()
    try {
      const { novelId } = seedBook(db)
      const nine = '既是师徒又是老对手'
      // confidence（两种 C kind 各测）。
      const conf = (kind: 'character_relation' | 'memory_entry', confidence: unknown): number | undefined => {
        const item = kind === 'character_relation' ? relItem({ confidence }) : memItem({ confidence })
        return parseEntityCandidates(db, novelId, kind, [item])?.[0].confidence
      }
      for (const kind of C_KINDS) {
        expect(conf(kind, 0.77), kind).toBe(0.77)
        expect(conf(kind, 0), kind).toBe(0)
        expect(conf(kind, 7), kind).toBe(1)
        expect(conf(kind, -0.5), kind).toBe(0)
        expect(conf(kind, undefined), kind).toBe(0.5)
        expect(conf(kind, '0.8'), kind).toBe(0.5)
        expect(conf(kind, null), kind).toBe(0.5)
        expect(conf(kind, NaN), kind).toBe(0.5)
        expect(conf(kind, Infinity), kind).toBe(0.5)
        expect(conf(kind, -Infinity), kind).toBe(0.5)
        expect(conf(kind, true), kind).toBe(0.5)
      }
      // op 固定 add：模型写 update、缺省、乱写都归一为 add。
      for (const op of ['update', 'add', undefined, 'delete', 1]) {
        const rel = parseEntityCandidates(db, novelId, 'character_relation', [relItem({ op })])!
        const mem = parseEntityCandidates(db, novelId, 'memory_entry', [memItem({ op })])!
        expect(rel[0].op, 'relation op=' + String(op)).toBe('add')
        expect(mem[0].op, 'memory op=' + String(op)).toBe('add')
      }
      // 空数组合法；非数组（含包一层对象的）→ null。
      for (const kind of C_KINDS) {
        expect(parseEntityCandidates(db, novelId, kind, [])).toEqual([])
        for (const raw of [null, undefined, '[]', '', '{}', {}, { candidates: [RELATION] }, 42, true]) {
          expect(parseEntityCandidates(db, novelId, kind, raw), kind + ' raw=' + String(raw)).toBeNull()
        }
      }
      // kind 必须与入参一致：C 两类互换、A/B 的 kind 都不收。
      expect(parseEntityCandidates(db, novelId, 'character_relation', [memItem()])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'memory_entry', [relItem()])).toBeNull()
      for (const kind of C_KINDS) {
        expect(parseEntityCandidates(db, novelId, kind, [SUMMARY, FORESHADOW, TIMELINE]), kind).toBeNull()
        expect(parseEntityCandidates(db, novelId, kind, [wfItem(), cuItem()]), kind).toBeNull()
        // 全非法（结构错、缺字段、越权、引文不合规）→ null。
        expect(parseEntityCandidates(db, novelId, kind, [null, 'x', 1, [], {}, { kind }, { ...relItem(), kind: 'memory_entry' }]), kind)
      }
      expect(parseEntityCandidates(db, novelId, 'character_relation', [
        null, {}, { kind: 'character_relation' },
        relItem({ payload: { fromName: '老陈', toName: '林默' } }), // 缺 relation
        relItem({ payload: { fromName: '老陈', toName: '林默', relation: nine } }) // 过长
      ])).toBeNull()
      expect(parseEntityCandidates(db, novelId, 'memory_entry', [
        null, {}, { kind: 'memory_entry' },
        memItem({ payload: { owner: 'author', kind: 'plot', text: '越权' } }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: '   ' } }),
        memItem({ evidenceQuote: '  ' })
      ])).toBeNull()

      // 最多 3 条，按原顺序：5 条合法关系（互不相同的引文，都在正文里且同时含两名字）。
      const content5 = '老陈把楠木盒推给林默。林默把茶递给老陈。老陈替林默守住铺子。林默替老陈抄了账本。老陈和林默约好明日同行。'
      const { novelId: novel5, chapterId: chapter5 } = seedBook(db, content5)
      const quotes5 = content5.match(/[^。]+。/g) as string[]
      expect(quotes5).toHaveLength(5)
      const five = quotes5.map((evidenceQuote, i) => relItem({
        payload: { fromName: '老陈', toName: '林默', relation: '同行' + (i + 1) }, evidenceQuote, confidence: 0.5 + i / 10
      }))
      const capped = parseEntityCandidates(db, novel5, 'character_relation', five)!
      expect(capped).toHaveLength(3)
      expect(capped.map((c) => c.evidenceQuote)).toEqual(quotes5.slice(0, 3))
      expect(capped.map((c) => c.payload.relation)).toEqual(['同行1', '同行2', '同行3'])
      expect(capped.map((c) => c.confidence)).toEqual([0.5, 0.6, 0.7])
      // 非法项排前不占名额；第 4 条之后的合法项不再收（记忆类同理）。
      const memMixed = parseEntityCandidates(db, novelId, 'memory_entry', [
        memItem({ payload: { owner: 'author', kind: 'plot', text: '越权' }, evidenceQuote: SENTENCES[0] }),
        memItem({ payload: { owner: 'book', kind: 'decision', text: '越权' }, evidenceQuote: SENTENCES[0] }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: '记忆一' }, evidenceQuote: SENTENCES[0] }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: '记忆二' }, evidenceQuote: SENTENCES[2] }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: '记忆三' }, evidenceQuote: SENTENCES[3] }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: '记忆四（超限）' }, evidenceQuote: SENTENCES[4] })
      ])!
      expect(memMixed).toHaveLength(3)
      expect(memMixed.map((c) => c.payload.text)).toEqual(['记忆一', '记忆二', '记忆三'])
      void chapter5
    } finally {
      db.close()
    }
  })
})

describe('D183 C 运行器：四类实体候选接入、逐类独立回退与采纳回读', () => {
  it('默认关闭：llm:false 七路一律不调，四类都仍是确定性候选（含 C 两类），无 llm/degraded', async () => {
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
      for (const kind of ENTITY_KINDS) {
        expect(det.some((c) => c.kind === kind), kind).toBe(true)
        expect(rows.filter((c) => c.kind === kind), kind).toMatchObject(det.filter((c) => c.kind === kind))
      }
      // C 两类确定性候选确实存在（避免假阳性通过）。
      expect(det.find((c) => c.kind === 'character_relation')!.payload.relation).toBe('同场互动')
      expect(det.find((c) => c.kind === 'memory_entry')!.payload.owner).toBe('book')
    } finally {
      db.close()
    }
  })

  it('llm:true 成功：四类模型候选各自入队并取代本次确定性同类；采纳前不写业务表，作者记忆为空', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { linMoId, laoChenId } = ids(db, novelId)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId)
      expect(llm.degraded).toBe(0)
      expect(degraded).toEqual([])
      expect(llm.used + llm.degraded).toBe(totalCalls)

      for (const [item, expected] of [
        [WORLD_FACT, { entryId: ids(db, novelId).boxEntryId }],
        [CHARACTER_UPDATE, { characterId: linMoId }],
        [RELATION, { fromId: laoChenId, toId: linMoId }],
        [MEMORY_ENTRY, {}]
      ] as const) {
        const list = rows.filter((c) => c.kind === item.kind)
        expect(list, item.kind).toHaveLength(1)
        expect(list[0], item.kind).toMatchObject({ ...item, payload: { ...item.payload, ...expected }, status: 'pending' })
        expect(list[0].evidenceOffset, item.kind).toBe(CHAPTER_CONTENT.indexOf(item.evidenceQuote))
        expect(typeof list[0].confidence, item.kind).toBe('number')
      }
      // 确定性版同类不混入：四类确定性候选都存在，但本次 run 里同类模型候选的 payload 与它们不同。
      for (const kind of ENTITY_KINDS) {
        const detSame = det.filter((c) => c.kind === kind)
        expect(detSame.length, '确定性 ' + kind).toBeGreaterThan(0)
        for (const row of rows.filter((c) => c.kind === kind)) {
          expect(detSame.some((d) => JSON.stringify(d.payload) === JSON.stringify(row.payload)), kind + ' 混入确定性 payload').toBe(false)
        }
      }
      // 采纳前：关系/记忆/事实/角色表均未写入。
      expect(db.prepare('SELECT COUNT(*) AS n FROM character_relation').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM memory_entry').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM world_fact').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT goal, background FROM character WHERE id = ?').get(linMoId)).toEqual({ goal: '', background: '' })
    } finally {
      db.close()
    }
  })

  it('接入契约：C 两标签各调一次、maxTokens 800、顺序在 A 与 B 之后，提示含章节、正文与名册', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { llm } = await runOnce(db, novelId, chapterId)
      const calls = vi.mocked(callLlmJson).mock.calls
      const labels = calls.map((call) => String(call[4]))
      // 顺序契约：A 三类 → B 两类 → C 两类，每类单章恰好一次。
      expect(labels.slice(0, 7)).toEqual([...A_LABELS, ...B_LABELS, ...C_LABELS])
      expect(labels).toHaveLength(7)
      expect(callsFor('settle-character-relation')).toHaveLength(1)
      expect(callsFor('settle-memory-entry')).toHaveLength(1)
      for (const label of C_LABELS) {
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
          for (const name of ['楠木盒', '林默', '老陈']) expect(rendered, label + ' 名册缺 ' + name).toContain(name)
        }
      }
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(calls.length)
    } finally {
      db.close()
    }
  })

  // 每类三种失败：抛错 / parser 返回 null（非空全非法）/ parser 通过但引文不命中被运行器拒收。
  type Case = { kind: (typeof ENTITY_KINDS)[number]; label: string; valid: Record<string, unknown>; fail: (item: any) => { item: unknown; error: Error | null }; reason: string | RegExp; invalid: boolean }
  const cases: Case[] = [
    {
      kind: 'character_relation', label: 'settle-character-relation', valid: RELATION,
      fail: (item) => ({ item, error: new Error('rel-timeout') }), reason: 'rel-timeout', invalid: false
    },
    {
      kind: 'character_relation', label: 'settle-character-relation', valid: RELATION,
      fail: (item) => ({ item: { ...item, payload: { ...item.payload, toName: '苏晚' } }, error: null }), reason: /解析失败|parse/, invalid: false
    },
    {
      kind: 'character_relation', label: 'settle-character-relation', valid: RELATION,
      fail: (item) => ({ item: { ...item, evidenceQuote: '老陈和林默在北风里走远了。' }, error: null }), reason: 'quote_rejected', invalid: true
    },
    {
      kind: 'memory_entry', label: 'settle-memory-entry', valid: MEMORY_ENTRY,
      fail: (item) => ({ item, error: new Error('mem-timeout') }), reason: 'mem-timeout', invalid: false
    },
    {
      kind: 'memory_entry', label: 'settle-memory-entry', valid: MEMORY_ENTRY,
      fail: (item) => ({ item: { ...item, payload: { owner: 'author', kind: 'plot', text: '想写进作者记忆。' } }, error: null }), reason: /解析失败|parse/, invalid: false
    },
    {
      kind: 'memory_entry', label: 'settle-memory-entry', valid: MEMORY_ENTRY,
      fail: (item) => ({ item: { ...item, evidenceQuote: '林默在雪地里留了一封信。' }, error: null }), reason: 'quote_rejected', invalid: true
    }
  ]

  it.each(cases)('$kind 失败（$reason 形态）：只回退本类，其余三类保留模型候选，invalid 仅出现在证据拒收', async ({ kind, label, valid, fail, reason, invalid }) => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { item, error } = fail(valid)
      const { rows, llm, degraded, totalCalls, run } = await runOnce(db, novelId, chapterId, { [label]: error ?? [item] })

      // 只有本类降级。
      expect(degraded).toHaveLength(1)
      expect(degraded[0]).toMatchObject({ chapterId, kind })
      if (reason instanceof RegExp) expect(degraded[0].reason).toMatch(reason)
      else expect(degraded[0].reason).toBe(reason)
      expect(llm.degraded).toBe(1)
      expect(llm.used + llm.degraded).toBe(totalCalls)

      // 本类回退为确定性同类。
      const fellBack = rows.filter((c) => c.kind === kind)
      expect(fellBack, kind + ' 应有确定性回退').toMatchObject(det.filter((c) => c.kind === kind))
      expect(fellBack.every((c) => c.status === 'pending')).toBe(true)

      // 其余三类保留模型候选（各一行、payload 与默认模型值一致）。
      for (const other of ENTITY_KINDS.filter((k) => k !== kind)) {
        const def = other === 'world_fact' ? WORLD_FACT : other === 'character_update' ? CHARACTER_UPDATE : other === 'character_relation' ? RELATION : MEMORY_ENTRY
        const list = rows.filter((c) => c.kind === other)
        expect(list, kind + ' 失败波及了 ' + other).toHaveLength(1)
        expect(list[0], other).toMatchObject({ ...def, status: 'pending' })
      }

      // invalid 只在运行器证据拒收分支出现，带 chapterId/kind。
      const invalidList = (run.progress.invalid ?? []) as Array<{ chapterId: number; kind: string }>
      if (invalid) expect(invalidList.some((x) => x.chapterId === chapterId && x.kind === kind)).toBe(true)
      else expect(invalidList.some((x) => x.kind === kind)).toBe(false)
    } finally {
      db.close()
    }
  })

  it('空数组合法：C 两类返回 [] 时不补确定性关系/记忆、不记降级；A/B 四类照常入队', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId, {
        'settle-character-relation': [], 'settle-memory-entry': []
      })
      for (const kind of C_KINDS) {
        expect(det.some((c) => c.kind === kind), '确定性应有 ' + kind).toBe(true)
        expect(rows.some((c) => c.kind === kind), '空数组不应补 ' + kind).toBe(false)
      }
      expect(degraded.filter((d) => (C_KINDS as readonly string[]).includes(String(d.kind)))).toEqual([])
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      for (const [item, expected] of [[SUMMARY, {}], [FORESHADOW, {}], [TIMELINE, {}], [WORLD_FACT, {}], [CHARACTER_UPDATE, {}]] as const) {
        const list = rows.filter((c) => c.kind === item.kind)
        expect(list, item.kind).toHaveLength(1)
        expect(list[0], item.kind).toMatchObject({ ...item, status: 'pending', payload: { ...item.payload, ...expected } })
      }
    } finally {
      db.close()
    }
  })

  it('只有关系为空：记忆及其他类照常成功且不计降级', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId, { 'settle-character-relation': [] })
      expect(rows.some((c) => c.kind === 'character_relation')).toBe(false)
      expect(rows.find((c) => c.kind === 'memory_entry')).toMatchObject({ ...MEMORY_ENTRY, status: 'pending' })
      expect(degraded).toEqual([])
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(totalCalls)
    } finally {
      db.close()
    }
  })

  it('上限：character_relation 5 条合法只入库前 3 条，偏移按正文计算', async () => {
    const db = makeDb()
    try {
      const content5 = '老陈把楠木盒推给林默。林默把茶递给老陈。老陈替林默守住铺子。林默替老陈抄了账本。老陈和林默约好明日同行。'
      const { novelId, chapterId } = seedBook(db, content5)
      const quotes = content5.match(/[^。]+。/g) as string[]
      expect(quotes).toHaveLength(5)
      const items = quotes.map((evidenceQuote, i) => relItem({
        payload: { fromName: '老陈', toName: '林默', relation: '同行' + (i + 1) }, evidenceQuote, confidence: 0.5 + i / 10
      }))
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId, {
        'settle-character-relation': items,
        'settle-memory-entry': [],
        'settle-chapter-summary': [{ ...SUMMARY, evidenceQuote: quotes[0] }],
        'settle-foreshadow': [], 'settle-timeline-event': [],
        'settle-world-fact': [], 'settle-character-update': []
      })
      expect(degraded).toEqual([])
      expect(llm.degraded).toBe(0)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      const rel = rows.filter((c) => c.kind === 'character_relation')
      expect(rel.map((c) => c.payload.relation)).toEqual(['同行1', '同行2', '同行3'])
      expect(rel.map((c) => c.evidenceQuote)).toEqual(quotes.slice(0, 3))
      expect(rel.map((c) => c.evidenceOffset)).toEqual(quotes.slice(0, 3).map((q) => content5.indexOf(q)))
      expect(rel.map((c) => c.confidence)).toEqual([0.5, 0.6, 0.7])
    } finally {
      db.close()
    }
  })

  it('上限与去重（memory_entry）：5 条合法只入库前 3 条；重复引文只留一行且重复也计成功', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      // 5 条不同引文 → 前 3 条入库。
      const quotes = SENTENCES.slice(0, 5)
      const five = quotes.map((evidenceQuote, i) => memItem({
        payload: { owner: 'book', kind: 'plot', text: '长期记忆' + (i + 1) }, evidenceQuote, confidence: 0.5 + i / 10
      }))
      const first = await runOnce(db, novelId, chapterId, { 'settle-memory-entry': five })
      const mem = first.rows.filter((c) => c.kind === 'memory_entry')
      expect(mem.map((c) => c.payload.text)).toEqual(['长期记忆1', '长期记忆2', '长期记忆3'])
      expect(mem.map((c) => c.evidenceQuote)).toEqual(quotes.slice(0, 3))
      expect(mem.map((c) => c.evidenceOffset)).toEqual(quotes.slice(0, 3).map((q) => CHAPTER_CONTENT.indexOf(q)))
      expect(first.degraded).toEqual([])
      expect(first.llm.used + first.llm.degraded).toBe(first.totalCalls)

      // 第二个 run：两条同引文（一条与已入库相同）+ 一条新引文 → 新引文为唯一新建行，重复≥2 仍计成功。
      const again = await runOnce(db, novelId, chapterId, {
        'settle-memory-entry': [
          memItem({ payload: { owner: 'book', kind: 'plot', text: '长期记忆1' }, evidenceQuote: quotes[0] }),
          memItem({ payload: { owner: 'book', kind: 'plot', text: '长期记忆1（重复）' }, evidenceQuote: quotes[0] }),
          memItem({ payload: { owner: 'book', kind: 'plot', text: '长期记忆4' }, evidenceQuote: quotes[3] })
        ]
      })
      const newMem = again.rows.filter((c) => c.kind === 'memory_entry')
      expect(newMem.map((c) => c.payload.text)).toEqual(['长期记忆4'])
      expect(Number(again.run.progress.duplicates)).toBeGreaterThanOrEqual(2)
      expect(again.degraded.filter((d) => (C_KINDS as readonly string[]).includes(String(d.kind)))).toEqual([])
      expect(again.llm.degraded).toBe(0)
      expect(again.llm.used + again.llm.degraded).toBe(again.totalCalls)
      const all = listCandidates(db, novelId, {}).filter((c) => c.kind === 'memory_entry')
      expect(all).toHaveLength(4)
      // 同引文只留旧行：quotes[0] 的 payload 仍是「长期记忆1」。
      expect(all.find((c) => c.evidenceQuote === quotes[0])!.payload.text).toBe('长期记忆1')
    } finally {
      db.close()
    }
  })

  it('去重（character_relation）：同章同类同引文只留一行；不同引文各自成行', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const dupQuote = SENTENCES[1]
      const otherQuote = '老陈把手搭在林默肩上。'
      const content = CHAPTER_CONTENT + otherQuote
      db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run(content, chapterId)
      const relA = relItem({ payload: { fromName: '老陈', toName: '林默', relation: '委托', note: '老陈托林默查木盒。' }, evidenceQuote: dupQuote })
      const relDup = relItem({ payload: { fromName: '老陈', toName: '林默', relation: '托付', note: '同引文不同 relation。' }, evidenceQuote: dupQuote })
      const relB = relItem({ payload: { fromName: '老陈', toName: '林默', relation: '托付', note: '老陈把手搭在林默肩上。' }, evidenceQuote: otherQuote })
      const { rows, run, degraded, llm, totalCalls } = await runOnce(db, novelId, chapterId, {
        'settle-character-relation': [relA, relB, relDup]
      })
      const rel = rows.filter((c) => c.kind === 'character_relation')
      expect(rel.map((c) => c.evidenceQuote)).toEqual([dupQuote, otherQuote])
      expect(rel.map((c) => c.payload.relation)).toEqual(['委托', '托付'])
      expect(Number(run.progress.duplicates)).toBeGreaterThanOrEqual(1)
      expect(degraded).toEqual([])
      expect(llm.used + llm.degraded).toBe(totalCalls)
    } finally {
      db.close()
    }
  })

  it('采纳后回读（character_relation）：写 from_id/to_id/relation/note/since_chapter，方向正确；重复采纳被拒', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const { linMoId, laoChenId } = ids(db, novelId)
      const { rows } = await runOnce(db, novelId, chapterId)
      expect(db.prepare('SELECT COUNT(*) AS n FROM character_relation').get()).toEqual({ n: 0 })
      const cand = rows.find((c) => c.kind === 'character_relation')!
      expect(cand).toMatchObject({ ...RELATION, payload: { ...RELATION.payload, fromId: laoChenId, toId: linMoId }, status: 'pending' })
      const applied = adoptCandidate(db, novelId, cand.id).applied
      expect(applied.targetType).toBe('character_relation')
      expect(applied.candidate.status).toBe('adopted')
      const relRows = db.prepare(
        'SELECT novel_id AS novelId, from_id AS fromId, to_id AS toId, relation, note, since_chapter AS sinceChapter FROM character_relation'
      ).all()
      expect(relRows).toEqual([{
        novelId, fromId: laoChenId, toId: linMoId,
        relation: '委托', note: RELATION.payload.note, sinceChapter: 1
      }])
      expect(() => adoptCandidate(db, novelId, cand.id)).toThrow('已处置')
      // 未误写其他表。
      expect(db.prepare('SELECT COUNT(*) AS n FROM memory_entry').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM world_fact').get()).toEqual({ n: 0 })
    } finally {
      db.close()
    }
  })

  it('采纳后回读（memory_entry）：缺省 note 的关系用引文落库；memory 落 book/plot 且不写作者记忆', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      // 关系不带 note → 采纳时 note 应为引文。
      const relNoNote = relItem({ payload: { fromName: '老陈', toName: '林默', relation: '同路' } })
      const { rows } = await runOnce(db, novelId, chapterId, { 'settle-character-relation': [relNoNote] })
      const relCand = rows.find((c) => c.kind === 'character_relation')!
      expect(relCand.payload.note).toBe(relNoNote.evidenceQuote)
      adoptCandidate(db, novelId, relCand.id)
      expect(db.prepare('SELECT relation, note, since_chapter AS sinceChapter FROM character_relation').all()).toEqual([
        { relation: '同路', note: relNoNote.evidenceQuote, sinceChapter: 1 }
      ])

      // 记忆候选：采纳前作者记忆/本书记忆均空。
      expect(db.prepare("SELECT COUNT(*) AS n FROM memory_entry WHERE owner = 'author'").get()).toEqual({ n: 0 })
      expect(db.prepare("SELECT COUNT(*) AS n FROM memory_entry WHERE owner = 'book'").get()).toEqual({ n: 0 })
      const memCand = rows.find((c) => c.kind === 'memory_entry')!
      const applied = adoptCandidate(db, novelId, memCand.id).applied
      expect(applied.targetType).toBe('memory_entry')
      expect(applied.candidate.status).toBe('adopted')
      const memRows = db.prepare(
        'SELECT owner, novel_id AS novelId, kind, text, source, chapter_id AS chapterId, status FROM memory_entry'
      ).all()
      expect(memRows).toEqual([{
        owner: 'book', novelId, kind: 'plot', text: MEMORY_ENTRY.payload.text, source: 'settle', chapterId, status: 'active'
      }])
      // 作者记忆（owner='author'）一行都没有，也没有其他 kind。
      expect(db.prepare("SELECT COUNT(*) AS n FROM memory_entry WHERE owner <> 'book' OR novel_id <> ? OR kind <> 'plot'").get(novelId)).toEqual({ n: 0 })
      expect(() => adoptCandidate(db, novelId, memCand.id)).toThrow('已处置')
    } finally {
      db.close()
    }
  })

  it('memory_entry 空 text 不回落引文：候选阶段就拒收（避免 adopt 的 String(p.text ?? quote) 悄悄用引文入库）', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const bad = [
        memItem({ payload: { owner: 'book', kind: 'plot', text: '   ' }, evidenceQuote: SENTENCES[2] }),
        memItem({ payload: { owner: 'book', kind: 'plot', text: 123 }, evidenceQuote: SENTENCES[2] }),
        memItem({ payload: { owner: 'book', kind: 'plot' }, evidenceQuote: SENTENCES[2] })
      ]
      const { rows, llm, degraded, totalCalls } = await runOnce(db, novelId, chapterId, { 'settle-memory-entry': bad })
      // 非空全非法 → parse 返回 null → 只回退 memory_entry 为确定性候选（确定性候选有自己的 text）。
      expect(degraded).toHaveLength(1)
      expect(degraded[0]).toMatchObject({ chapterId, kind: 'memory_entry', reason: expect.stringMatching(/解析失败|parse/) })
      expect(llm.degraded).toBe(1)
      expect(llm.used + llm.degraded).toBe(totalCalls)
      const mem = rows.filter((c) => c.kind === 'memory_entry')
      expect(mem).toHaveLength(1)
      expect(mem[0].payload).toMatchObject({ owner: 'book', kind: 'plot', text: '林默决定明天去城南。' })
      expect(rows.some((c) => c.kind === 'character_relation')).toBe(true) // 另一类 C 不受影响
    } finally {
      db.close()
    }
  })
})

it('必须在同一句独立提到双方，不能把分隔符两边的人或长名中的短名拼成关系', () => {
  const db = makeDb()
  try {
    const { novelId } = seedBook(db)
    db.prepare("INSERT INTO character (novel_id, name) VALUES (?, '林默然')").run(novelId)
    const parse = (evidenceQuote: string) => parseEntityCandidates(db, novelId, 'character_relation', [relItem({ evidenceQuote })])
    for (const end of ['。', '？', '！', '…', '.', '!', '?', '；', '\n', '\r\n']) {
      expect(parse('老陈已走' + end + '林默才来。'), end).toBeNull()
    }
    expect(parse('老陈见到了林默然。林默仍未现身。')).toBeNull()
    expect(parse('老陈想了想。林默然陪着林默去找老陈。')).toHaveLength(1)
  } finally { db.close() }
})
