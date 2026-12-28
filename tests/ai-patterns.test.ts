// 战役八（D177）：去 AI 味句式/结构级规则（8 条自写模式 + 穿书豁免 + 按章聚集升级 + 审读落 finding）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { scanAiPatterns, AI_PATTERN_RULES } from '../server/src/services/consistency/antiAi'
import { listConsistencyIssues } from '../server/src/services/consistency/issues'

describe('去 AI 味句式级规则', () => {
  it('规则族 8 条：各模式可单独命中并带样本', () => {
    expect(AI_PATTERN_RULES.length).toBe(8)
    const r = scanAiPatterns('这不是普通的风，而是刀。他走，他停，他看，他笑。他抬头看天。他抬头看地。他抬头看人。他似乎大概明白。他停住——犹豫——又走。据说山里有人。众所周知这是对的。细纲里写着他要赢。')
    const codes = r.hits.map((h) => h.code)
    for (const c of ['AIP_NEGATE_ELEVATE', 'AIP_PARALLEL_CHAIN', 'AIP_START_REPEAT', 'AIP_QUALIFIER_STACK', 'AIP_DASH_CONNECTOR', 'AIP_VAGUE_ATTRIBUTION', 'AIP_FALSE_CONSENSUS', 'AIP_ENGINEERING_WORD']) {
      expect(codes, c).toContain(c)
    }
    for (const h of r.hits) { expect(h.count).toBeGreaterThan(0); expect(h.samples.length).toBeGreaterThan(0) }
  })
  it('穿书/现实语境豁免工程词：正文出现「穿书」「系统提示」时不报工程词', () => {
    const r = scanAiPatterns('穿书后他第一次看见系统提示：细纲已更新。')
    expect(r.hits.some((h) => h.code === 'AIP_ENGINEERING_WORD')).toBe(false)
    const plain = scanAiPatterns('细纲写着他必须赢。')
    expect(plain.hits.some((h) => h.code === 'AIP_ENGINEERING_WORD')).toBe(true)
  })
  it('按章聚集升级：同类 ≥3 或总命中 ≥8 时 escalated=true', () => {
    const r = scanAiPatterns('这不是风，而是刀。这不是雨，而是箭。这不是夜，而是幕。')
    expect(r.total).toBeGreaterThanOrEqual(3)
    expect(r.escalated).toBe(true)
    const one = scanAiPatterns('这不是风，而是刀。')
    expect(one.escalated).toBe(false)
  })
  it('审读 issues 集成：命中句式模式落 ANTI_AI_PATTERN（兼容既有 ANTI_AI_HIT 口径）', () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('模式书')").run().lastInsertRowid)
    db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, '一', ?, 'written')").run(
      novelId,
      '这不是风，而是刀。这不是雨，而是箭。这不是夜，而是幕。他停住——犹豫——又走。据说山里有人。众所周知这是对的。他抬头看天。他抬头看地。他抬头看人。'
    )
    const res = listConsistencyIssues(db, novelId)
    const row = res.issues.find((i) => i.code === 'ANTI_AI_PATTERN')
    expect(row).toBeTruthy()
    expect(row!.level).toBe('block') // 聚集升级
    db.close()
  })
})
