// P0 熔炼：占位符预检 + 硬约束三分类 + 审读发现项/作者裁决 + 长期记忆 + 上下文段清单
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { checkTextWounds } from '../server/src/services/consistency/quality/wounds'
import { setConstraints, validateConstraints, type NovelConstraint } from '../server/src/services/constraintEngine'
import { listConsistencyIssues } from '../server/src/services/consistency/issues'
import {
  upsertMemory, listMemory, deleteMemory, syncBookMemoryFromState, memoryBlockForNovel, MEMORY_BLOCK_HEADER
} from '../server/src/services/story/memory'
import {
  runReview, listReviewRounds, updateFindingDisposition
} from '../server/src/services/consistency/reviewFindings'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

function seedNovel(db: DatabaseSync, contents: string[]): { novelId: number; volId: number; ids: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '熔炼测试书').lastInsertRowid)
  const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, ?, '{}', ?, 'written')")
  const ids: number[] = []
  contents.forEach((c, i) => ids.push(Number(ins.run(novelId, volId, `第${i + 1}章`, `摘要${i + 1}`, c).lastInsertRowid)))
  return { novelId, volId, ids }
}

describe('写前预检：占位符 + 硬约束三分类', () => {
  it('checkTextWounds 识别 [待…]/（暂名）/（待补充）/{占位} 为 P1 PLACEHOLDER_LEFT', () => {
    expect(checkTextWounds('他来到[待补充]的地方。').some((i) => i.code === 'PLACEHOLDER_LEFT' && i.level === 'P1')).toBe(true)
    expect(checkTextWounds('此人是（暂名），身份（待补充）。').some((i) => i.code === 'PLACEHOLDER_LEFT')).toBe(true)
    expect(checkTextWounds('这里写{占位}。').some((i) => i.code === 'PLACEHOLDER_LEFT')).toBe(true)
    expect(checkTextWounds('雨下了一夜，他推门走了出去。')).toEqual([])
  })

  it('validateConstraints：appear 缺失/forbid 出现 → violations；semantic 只进 needsReview', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db, [])
    const rules: NovelConstraint[] = [
      { id: 'c-appear', text: '玉佩必须出现', level: 'must', enabled: true, createdAt: 'x', keyword: '星纹玉佩', mode: 'appear' },
      { id: 'c-forbid', text: '禁止虐主', level: 'must', enabled: true, createdAt: 'x', keyword: '虐主', mode: 'forbid' },
      { id: 'c-sem', text: '主角动机必须可信', level: 'must', enabled: true, createdAt: 'x', mode: 'semantic' }
    ]
    setConstraints(db, novelId, rules)
    const r = validateConstraints(db, novelId, '这一章写得很虐主，但没有信物。')
    expect(r.violations.map((v) => v.constraint.id).sort()).toEqual(['c-appear', 'c-forbid'])
    expect(r.needsReview.map((v) => v.constraint.id)).toEqual(['c-sem'])
    const ok = validateConstraints(db, novelId, '他摸出星纹玉佩，心里很踏实。')
    expect(ok.violations).toHaveLength(0)
    expect(ok.needsReview).toHaveLength(1)
    db.close()
  })

  it('统一问题清单并入 PLACEHOLDER_LEFT / CONSTRAINT_*（技能联动）', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db, ['他来到[待补充]的地方，这一章写得很虐主。'])
    setConstraints(db, novelId, [
      { id: 'c-appear', text: '玉佩必须出现', level: 'must', enabled: true, createdAt: 'x', keyword: '星纹玉佩', mode: 'appear' },
      { id: 'c-forbid', text: '禁止虐主', level: 'must', enabled: true, createdAt: 'x', keyword: '虐主', mode: 'forbid' },
      { id: 'c-sem', text: '动机可信', level: 'must', enabled: true, createdAt: 'x', mode: 'semantic' }
    ])
    const r = listConsistencyIssues(db, novelId)
    const ph = r.issues.find((i) => i.code === 'PLACEHOLDER_LEFT')
    expect(ph?.skill).toBe('网文章节审校清单')
    expect(r.issues.find((i) => i.code === 'CONSTRAINT_APPEAR')?.skill).toBe('写前一致性自查')
    expect(r.issues.find((i) => i.code === 'CONSTRAINT_FORBID')?.chapter).toBe(1)
    expect(r.issues.find((i) => i.code === 'CONSTRAINT_SEMANTIC')?.message).toContain('需审读')
    db.close()
  })
})

describe('长期记忆（作者级 + 本书级）', () => {
  it('作者级跨书共享、本书级按书隔离；同内容哈希去重 upsert；删除', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db, [])
    const novel2 = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('y', '第二本书').lastInsertRowid)
    const a1 = upsertMemory(db, novelId, { owner: 'author', kind: 'style', text: '少用四字套语，多用动作' })
    const a2 = upsertMemory(db, novelId, { owner: 'author', kind: 'style', text: '  少用四字套语，多用动作  ' })
    expect(a2.entry.id).toBe(a1.entry.id)
    expect(listMemory(db, novel2, { owner: 'author' })).toHaveLength(1)
    upsertMemory(db, novelId, { owner: 'book', kind: 'decision', text: '主角不能暴露重生秘密' })
    expect(listMemory(db, novelId, { owner: 'book' })).toHaveLength(1)
    expect(listMemory(db, novel2, { owner: 'book' })).toHaveLength(0)
    expect(listMemory(db, novel2)).toHaveLength(1) // 作者级仍可见
    expect(deleteMemory(db, novelId, a1.entry.id).deleted).toBe(true)
    expect(listMemory(db, novelId, { owner: 'author' })).toHaveLength(0)
    expect(() => upsertMemory(db, novelId, { owner: 'author', kind: 'fact', text: 'x' })).toThrow(/kind/)
    db.close()
  })

  it('从 fact/ledger_entry 确定性沉淀并生成写前【长期记忆】块', () => {
    const db = makeDb()
    const { novelId, ids } = seedNovel(db, ['他来到渡口。'])
    db.prepare('INSERT INTO fact (novel_id, chapter_id, content, confirmed) VALUES (?, ?, ?, 1)').run(novelId, ids[0], '主角的玉佩来自旧观星台')
    db.prepare("INSERT INTO ledger_entry (novel_id, kind, subject, object, key, value, chapter, status) VALUES (?, 'relation', '林昭', '苏晚', '林昭|苏晚', '共现 3 章', 1, '共现')").run(novelId)
    const synced = syncBookMemoryFromState(db, novelId)
    expect(synced.facts).toBe(1)
    expect(synced.ledger).toBe(1)
    const entries = listMemory(db, novelId, { owner: 'book' })
    expect(entries.some((e) => e.kind === 'fact' && e.text.includes('旧观星台'))).toBe(true)
    expect(entries.some((e) => e.kind === 'plot')).toBe(true)
    upsertMemory(db, novelId, { owner: 'author', kind: 'style', text: '多写短句' })
    const block = memoryBlockForNovel(db, novelId)
    expect(block.startsWith(MEMORY_BLOCK_HEADER)).toBe(true)
    expect(block).toContain('多写短句')
    expect(block).toContain('旧观星台')
    const second = syncBookMemoryFromState(db, novelId)
    expect(second.upserted).toBe(2) // 幂等 upsert，不新增行
    expect(listMemory(db, novelId, { owner: 'book' })).toHaveLength(2)
    db.close()
  })
})

describe('审读发现项 + 作者裁决闭环', () => {
  it('runReview：确定性发现项、严格审读 blocking、指纹变化失效与跨轮继承', () => {
    const db = makeDb()
    const { novelId, ids } = seedNovel(db, ['他说,好。'])
    const first = runReview(db, novelId, { chapterId: ids[0], strict: false })
    expect(first.ok).toBe(true)
    const wound = first.round.findings.find((f) => f.code === 'WOUND_HALFWIDTH')
    expect(wound).toBeTruthy()
    expect(wound?.blocking).toBe(false)
    const low = first.round.findings.find((f) => f.code === 'chars-low')
    expect(low?.severity).toBe('block')
    expect(low?.blocking).toBe(false)
    if (!low) throw new Error('missing chars-low finding')

    expect(() => updateFindingDisposition(db, novelId, low.id, { disposition: 'retained', reason: '' })).toThrow(/理由/)
    const saved = updateFindingDisposition(db, novelId, low.id, { disposition: 'retained', reason: '刻意用极短章做间章' })
    expect(saved.finding.disposition).toBe('retained')
    expect(saved.finding.reason).toContain('间章')

    // 同一正文再跑：严格审读 + 跨轮继承（同指纹 + 同身份）
    const second = runReview(db, novelId, { chapterId: ids[0], strict: true })
    const inherited = second.round.findings.find((f) => f.code === 'chars-low')
    expect(inherited?.inherited).toBe(true)
    expect(inherited?.disposition).toBe('retained')
    const woundStrict = second.round.findings.find((f) => f.code === 'chars-low')
    expect(woundStrict?.blocking).toBe(true)
    expect(second.counts.blocking).toBeGreaterThan(0)

    // 正文变化 → 指纹变化 → 旧处置不继承
    db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run('太短了！', ids[0])
    const third = runReview(db, novelId, { chapterId: ids[0] })
    const fresh = third.round.findings.find((f) => f.code === 'chars-low')
    expect(fresh?.inherited).toBe(false)
    expect(fresh?.disposition).toBe('pending')
    const rounds = listReviewRounds(db, novelId, { chapterId: ids[0], limit: 5 })
    expect(rounds.rounds.map((r) => r.id)).toEqual([third.round.id, second.round.id, first.round.id])
    db.close()
  })

  it('发现项必须属于当前书；非法 disposition 400', () => {
    const db = makeDb()
    const { novelId, ids } = seedNovel(db, ['太短了。'])
    const r = runReview(db, novelId, { chapterId: ids[0] })
    const f = r.round.findings[0]
    expect(() => updateFindingDisposition(db, novelId, f.id, { disposition: 'nope' })).toThrow(/disposition/)
    expect(() => updateFindingDisposition(db, novelId + 999, f.id, { disposition: 'fixed' })).toThrow(/not found/)
    expect(() => updateFindingDisposition(db, novelId, f.id, { disposition: 'proposal', reason: ' ' })).toThrow(/理由/)
    db.close()
  })
})

describe('上下文段清单 manifest + 长期记忆注入', () => {
  it('buildChapterWriteContext 返回 segments（来源/版本/完整性）；memory 段按 include 开关', () => {
    const db = makeDb()
    const { novelId, ids } = seedNovel(db, ['他来到渡口，风吹过水面。'])
    upsertMemory(db, novelId, { owner: 'book', kind: 'decision', text: '主角不能暴露重生秘密' })
    const ctx = buildChapterWriteContext(db, novelId, ids[0])
    expect(Array.isArray(ctx.segments)).toBe(true)
    const task = ctx.segments.find((s) => s.key === 'task')
    expect(task?.completeness).toBe('full')
    expect(task?.source).toBe('chapter.goal_json')
    expect(task?.version.length).toBeGreaterThan(0)
    expect(ctx.segments.some((s) => s.key === 'world' && s.completeness === 'empty')).toBe(true)
    const memory = ctx.segments.find((s) => s.key === 'memory')
    expect(memory?.completeness).toBe('full')
    expect(memory?.source).toBe('memory_entry')
    const text = ctx.messages[0].content ?? ''
    expect(text).toContain(MEMORY_BLOCK_HEADER)
    expect(text).toContain('主角不能暴露重生秘密')
    const filtered = buildChapterWriteContext(db, novelId, ids[0], { include: ['contract', 'summary'] })
    expect(filtered.messages[0].content ?? '').not.toContain(MEMORY_BLOCK_HEADER)
    expect(filtered.segments.find((s) => s.key === 'memory')?.completeness).toBe('empty')
    db.close()
  })
})
