// 战役六（D175）：rubric 分项 / verdict / 一票否决口径 + findingId 稳定 + 种子资产
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { RUBRIC_KEYS, VETO_KEYS, deriveVerdict, normalizeRubricVerdict } from '../server/src/services/review/rubric'
import { makeFindingId, makeStableFactKey } from '../server/src/services/review/identity'
import { runReview } from '../server/src/services/consistency/reviewFindings'
import { buildSemanticReviewMessages } from '../server/src/services/consistency/reviewSemantic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

describe('审读结论口径（verdict / veto / rubricScores）', () => {
  it('7 个 rubric 分项与 5 条一票否决规则', () => {
    expect(RUBRIC_KEYS.length).toBe(7)
    expect(VETO_KEYS).toEqual(['commercial_poison', 'first_screen_drop', 'hard_plot_hole', 'character_collapse', 'setting_break'])
  })

  it('一票否决需逐字证据；分数夹取 0-100；缺失为 null', () => {
    const content = '他推开门。门外站着一个穿灰风衣的人。'
    const r = normalizeRubricVerdict({
      verdict: 'APPROVE',
      veto: [{ key: 'first_screen_drop', hit: true, quote: '门外站着一个穿灰风衣的人' }, { key: 'commercial_poison', hit: true, quote: '正文没有这句' }],
      rubricScores: { selling_point: 120, conflict_drive: -5, hook_expectation: '70', unknown: 50 }
    }, content, [])
    expect(r.verdict).toBe('REJECT')
    expect(r.veto.find((v) => v.key === 'first_screen_drop')?.hit).toBe(true)
    expect(r.veto.find((v) => v.key === 'commercial_poison')?.hit).toBe(false)
    expect(r.rubricScores.selling_point).toBe(100)
    expect(r.rubricScores.conflict_drive).toBe(0)
    expect(r.rubricScores.hook_expectation).toBe(70)
    expect(r.rubricScores.character_motivation).toBeNull()
    expect(r.rubricScores.unknown).toBeUndefined()
  })

  it('AI 结论不可低于规则推导（有 block 必 REJECT；warn→CONCERNS；无→APPROVE）', () => {
    expect(deriveVerdict([{ severity: 'info' }])).toBe('APPROVE')
    expect(deriveVerdict([{ severity: 'warn' }])).toBe('CONCERNS')
    expect(deriveVerdict([{ severity: 'block' }])).toBe('REJECT')
    expect(normalizeRubricVerdict({ verdict: 'APPROVE' }, 'x', [{ severity: 'block' }]).verdict).toBe('REJECT')
    expect(normalizeRubricVerdict({ verdict: 'CONCERNS' }, 'x', [{ severity: 'warn' }]).verdict).toBe('CONCERNS')
    expect(normalizeRubricVerdict({}, 'x', []).verdictSource).toBe('rule')
    expect(normalizeRubricVerdict({ verdict: 'CONCERNS' }, 'x', []).verdict).toBe('CONCERNS')
  })

  it('findingId/stableFactKey 稳定：重复审读同章同问题不抖动', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('口径书','x')").run().lastInsertRowid)
    const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
    const chapterId = Number(db.prepare(
      "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, '第一章', '', '{}', ?, 'written', 'drafted')"
    ).run(novelId, volId, '他仿佛站在门口，缓缓抬头。'.repeat(20)).lastInsertRowid)
    const r1 = runReview(db, novelId, { chapterId })
    const r2 = runReview(db, novelId, { chapterId })
    const f1 = r1.round.findings.find((f) => f.quote || f.message)
    const f2 = r2.round.findings.find((f) => f.stableFactKey === f1?.stableFactKey)
    expect(f1?.findingId).toMatch(new RegExp(`^ch-${chapterId}-[0-9a-f]{12}$`))
    expect(f2?.findingId).toBe(f1?.findingId)
    expect(f1?.verdict).toBe(f1?.severity === 'block' ? 'REJECT' : f1?.severity === 'warn' ? 'CONCERNS' : 'APPROVE')
    expect(r1.round.verdict).toBe(deriveVerdict(r1.round.findings))
    expect(makeFindingId(chapterId, makeStableFactKey('goal', 'X', 'q'))).toBe(makeFindingId(chapterId, makeStableFactKey('goal', 'X', 'q')))
    db.close()
  })

  it('v40 迁移：新列/新表存在；种子资产含 verdict/veto/rubricScores 口径且 review_fix/review_goal_freeze 就位', () => {
    const db = makeDb()
    // 战役七（D176）迁移 v41 只新增表/列，不破坏 v40 结构；旧等值断言改为 >=40 并登记 decision-log
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(40)
    const cols = (db.prepare('PRAGMA table_info(review_finding)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['finding_id', 'stable_fact_key', 'section_ref', 'status', 'origin', 'author_reopened', 'follow_up']) expect(cols).toContain(c)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name)
    expect(tables).toEqual(expect.arrayContaining(['review_confirmation', 'chapter_goal_snapshot']))
    const full = db.prepare("SELECT template FROM prompt_asset WHERE task_type = 'review_full'").get() as { template: string }
    expect(full.template).toContain('verdict')
    expect(full.template).toContain('veto')
    expect(full.template).toContain('rubricScores')
    expect(full.template.length).toBeGreaterThanOrEqual(500)
    const dim = db.prepare("SELECT template FROM prompt_asset WHERE task_type = 'review_dim_consistency'").get() as { template: string }
    expect(dim.template).toContain('verdict')
    const fix = db.prepare("SELECT template FROM prompt_asset WHERE task_type = 'review_fix'").get() as { template: string } | undefined
    const goal = db.prepare("SELECT template FROM prompt_asset WHERE task_type = 'review_goal_freeze'").get() as { template: string } | undefined
    expect(fix?.template.length ?? 0).toBeGreaterThanOrEqual(500)
    expect(goal?.template.length ?? 0).toBeGreaterThanOrEqual(500)
    expect(fix?.template).toContain('authorGuidance')
    // 重复 seed 幂等
    seedIfEmpty(db)
    expect((db.prepare("SELECT COUNT(*) AS c FROM prompt_asset WHERE task_type IN ('review_fix','review_goal_freeze')").get() as { c: number }).c).toBe(2)
    db.close()
  })

  it('语义审读提示包含结论口径字段', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('语义书','x')").run().lastInsertRowid)
    const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
    const chapterId = Number(db.prepare(
      "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, '第一章', '', '{}', ?, 'written', 'drafted')"
    ).run(novelId, volId, '他推开门，门外站着一个人。').lastInsertRowid)
    const { messages } = buildSemanticReviewMessages(db, novelId, chapterId)
    expect(messages[0].content).toContain('verdict')
    expect(messages[0].content).toContain('rubricScores')
    expect(messages[0].content).toContain('veto')
    db.close()
  })
})
