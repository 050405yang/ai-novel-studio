// 战役十 C2-1（D179）：写前预检走查断言（不改产品，按当前实现锁定 computePrecheck / computeChapterState.nextAction）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { computeChapterState, computePrecheck } from '../server/src/services/settle/prewrite'
import { saveChapterOutline } from '../server/src/services/bookCore/structures'
import { saveLengthPolicy } from '../server/src/services/bookCore/contracts'
import { createSettleRouter } from '../server/src/routes/settle'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

interface Fixture {
  novelId: number
  chapterId: number
}

function baseFixture(opts: {
  content?: string
  stage?: string
  outline?: 'missing' | 'draft' | 'confirmed'
  outlineText?: string
  lengthPolicy?: boolean
  blocking?: boolean
  placeholderInContent?: boolean
  aliasConflict?: boolean
}): { db: DatabaseSync; fx: Fixture } {
  const db = makeDb()
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('预检走查书')").run().lastInsertRowid)
  const content = opts.placeholderInContent ? `${opts.content ?? '正文'}[待补]` : (opts.content ?? '')
  const stage = opts.stage ?? 'planned'
  const chapterId = Number(
    db.prepare("INSERT INTO chapter (novel_id, title, content, status, stage) VALUES (?, '第一章', ?, ?, ?)").run(novelId, content, content ? 'written' : 'planned', stage).lastInsertRowid
  )
  db.prepare("INSERT INTO character (novel_id, name, aliases_json) VALUES (?, '林默', '[]')").run(novelId)
  if (opts.aliasConflict) {
    db.prepare("INSERT INTO character (novel_id, name, aliases_json) VALUES (?, '苏晚', '[\"林默\"]')").run(novelId)
  }
  const outline = opts.outline ?? (opts.content === undefined ? 'missing' : 'confirmed')
  if (outline !== 'missing') {
    saveChapterOutline(db, novelId, chapterId, {
      locator: { scene: opts.outlineText ?? '雨夜来客' },
      units: [],
      state: outline === 'confirmed' ? 'confirmed' : 'draft'
    })
  }
  if (opts.lengthPolicy !== false) saveLengthPolicy(db, novelId, { target: 2000, min: 1800, max: 3200 })
  if (opts.blocking) {
    const roundId = Number(db.prepare("INSERT INTO review_round (novel_id, chapter_id, chapter_no, fingerprint) VALUES (?, ?, 1, 'h')").run(novelId, chapterId).lastInsertRowid)
    db.prepare("INSERT INTO review_finding (round_id, novel_id, chapter_id, chapter_no, module, code, severity, blocking, message, quote, disposition) VALUES (?, ?, ?, 1, 'consistency', 'X', 'block', 1, '未裁决', '正文', 'pending')").run(roundId, novelId, chapterId)
  }
  return { db, fx: { novelId, chapterId } }
}

describe('C2-1 写前预检走查（表驱动）', () => {
  const cases: Array<{
    name: string
    setup: Parameters<typeof baseFixture>[0]
    expectCodes: string[]
    forbidCodes?: string[]
    nextAction: string
  }> = [
    {
      name: '正文空 + 已确认细纲 + 篇幅已配 → EMPTY_CONTENT(info)，下一步 generate',
      setup: { content: '', outline: 'confirmed' },
      expectCodes: ['EMPTY_CONTENT'],
      nextAction: 'generate'
    },
    {
      name: '无细纲 + 正文空 → OUTLINE_MISSING，下一步 outline',
      setup: { content: '', outline: 'missing' },
      expectCodes: ['OUTLINE_MISSING', 'EMPTY_CONTENT'],
      nextAction: 'outline'
    },
    {
      name: '细纲草稿未确认 → OUTLINE_UNCONFIRMED；正文空仍 generate',
      setup: { content: '', outline: 'draft' },
      expectCodes: ['OUTLINE_UNCONFIRMED'],
      nextAction: 'generate'
    },
    {
      name: '篇幅未配置（默认）→ LENGTH_UNCONFIGURED',
      setup: { content: '已有正文。', outline: 'confirmed', lengthPolicy: false },
      expectCodes: ['LENGTH_UNCONFIGURED'],
      nextAction: 'write'
    },
    {
      name: '正文占位符 → PLACEHOLDER_CONTENT',
      setup: { content: '已有正文。', outline: 'confirmed', placeholderInContent: true },
      expectCodes: ['PLACEHOLDER_CONTENT'],
      nextAction: 'write'
    },
    {
      name: '细纲占位符 → PLACEHOLDER_OUTLINE',
      setup: { content: '', outline: 'confirmed', outlineText: '【待定】' },
      expectCodes: ['PLACEHOLDER_OUTLINE'],
      nextAction: 'generate'
    },
    {
      name: '别名冲突 → ALIAS_CONFLICT',
      setup: { content: '已有正文。', outline: 'confirmed', aliasConflict: true },
      expectCodes: ['ALIAS_CONFLICT'],
      nextAction: 'write'
    },
    {
      name: '未裁决阻断项 → UNRESOLVED_BLOCKING(block)，下一步 decide-blocking（不得指向继续写/生成）',
      setup: { content: '已有正文。', outline: 'confirmed', blocking: true },
      expectCodes: ['UNRESOLVED_BLOCKING'],
      nextAction: 'decide-blocking'
    },
    {
      name: '正文已有且已审读 → polish-or-settle',
      setup: { content: '已有正文。', outline: 'confirmed', stage: 'reviewed' },
      expectCodes: [],
      nextAction: 'polish-or-settle'
    },
    {
      name: '正文已有且已润色 → settle',
      setup: { content: '已有正文。', outline: 'confirmed', stage: 'polished' },
      expectCodes: [],
      nextAction: 'settle'
    },
    {
      name: '已沉淀 → export',
      setup: { content: '已有正文。', outline: 'confirmed', stage: 'settled' },
      expectCodes: [],
      nextAction: 'export'
    },
    {
      name: '已起草 → review',
      setup: { content: '已有正文。', outline: 'confirmed', stage: 'drafted' },
      expectCodes: [],
      nextAction: 'review'
    }
  ]

  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const { db, fx } = baseFixture(c.setup)
    try {
      const items = computePrecheck(db, fx.novelId, fx.chapterId)
      const codes = items.map((i) => i.code)
      for (const code of c.expectCodes) expect(codes).toContain(code)
      for (const code of c.forbidCodes ?? []) expect(codes).not.toContain(code)
      const state = computeChapterState(db, fx.novelId, fx.chapterId)
      expect(state.nextAction.key).toBe(c.nextAction)
      expect(state.precheck.items).toEqual(items)
    } finally {
      db.close()
    }
  })

  it('红线：存在阻断项时 nextAction.key=decide-blocking 且不指向继续写/生成/写下一章；并给出阻断计数', () => {
    const { db, fx } = baseFixture({ content: '已有正文。', outline: 'confirmed', stage: 'reviewed', blocking: true })
    try {
      const state = computeChapterState(db, fx.novelId, fx.chapterId)
      expect(state.precheck.blockers).toBeGreaterThanOrEqual(1)
      expect(state.nextAction.key).toBe('decide-blocking')
      expect(state.nextAction.tab).toBe('check')
      expect(['generate', 'write', 'continue', 'review', 'polish-or-settle', 'settle', 'export', 'outline']).not.toContain(state.nextAction.key)
      const block = state.precheck.items.find((i) => i.code === 'UNRESOLVED_BLOCKING')
      expect(block?.level).toBe('block')
      expect(state.precheck.ok).toBe(false)
    } finally {
      db.close()
    }
  })

  it('HTTP GET /:novelId/chapters/:chapterId/prewrite 200，响应键集与 computeChapterState 一致', async () => {
    const { db, fx } = baseFixture({ content: '已有正文。', outline: 'confirmed', stage: 'drafted' })
    const app = express()
    app.use(express.json())
    app.use('/api/novels', createSettleRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/novels/${fx.novelId}/chapters/${fx.chapterId}/prewrite`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, unknown>
      const expected = computeChapterState(db, fx.novelId, fx.chapterId)
      expect(body.ok).toBe(true)
      expect(Object.keys(body).sort()).toEqual(['ok', ...Object.keys(expected)].sort())
      expect(body.nextAction).toEqual(expected.nextAction)
      expect(body.precheck).toEqual(expected.precheck)
      expect(body.stage).toBe(expected.stage)
    } finally {
      server.close()
      db.close()
    }
  })
})
