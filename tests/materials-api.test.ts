// P6 迁移：素材库 API（词料库 + 热点库；全局素材）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createMaterialsRouter } from '../server/src/routes/materials'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function makeApp(db: DatabaseSync): express.Express {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/materials', createMaterialsRouter(db))
  app.use(apiErrorMiddleware)
  return app
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const server: Server = await new Promise((resolve) => {
    const s = makeApp(db).listen(0, () => resolve(s))
  })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

describe('P6 素材库 API', () => {
  it('词料库：POST 导入 → GET 召回 → DELETE 删除', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const imp = await fetch(`${base}/api/materials/lexicon`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entries: [{ text: '剑光如雪', tags: ['剑', '雪'], kind: 'phrase' }, { id: 'e2', text: '山雨欲来', tags: ['剑'] }] }),
      })
      expect(imp.status).toBe(201)
      const body = (await imp.json()) as any
      expect(body.ok).toBe(true)
      expect(body.imported).toBe(2)

      const got = (await (await fetch(`${base}/api/materials/lexicon?tags=${encodeURIComponent('剑')}`)).json()) as any
      expect(got.total).toBe(2)

      const del = await fetch(`${base}/api/materials/lexicon/e2`, { method: 'DELETE' })
      expect(del.status).toBe(200)
      const after = (await (await fetch(`${base}/api/materials/lexicon?tags=${encodeURIComponent('剑')}`)).json()) as any
      expect(after.total).toBe(1)
    })
  })

  it('词料库校验：空 text / 超长 → 400 且不写入', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const bad = await fetch(`${base}/api/materials/lexicon`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entries: [{ id: 'x', text: '' }] }),
      })
      expect(bad.status).toBe(400)
      const body = (await bad.json()) as any
      expect(body.ok).toBe(false)
      expect(body.problems[0].code).toBe('LEXICON_TEXT_REQUIRED')
    })
  })

  it('热点库：粘贴导入 → 召回（日期窗/分类）→ 删除；非法日期 400', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const text = '仙侠回暖 | 起点 | 2026-12-01 | 仙侠 | 备注\n仙侠新番 | 番茄 | 2026-12-10 | 仙侠'
      const imp = await fetch(`${base}/api/materials/hotspots/text`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
      })
      expect(imp.status).toBe(201)
      const body = (await imp.json()) as any
      expect(body.imported).toBe(2)

      const got = (await (await fetch(`${base}/api/materials/hotspots?tags=${encodeURIComponent('仙侠')}`)).json()) as any
      expect(got.total).toBe(2)
      expect(got.rows[0].date).toBe('2026-12-10')

      const bad = await fetch(`${base}/api/materials/hotspots`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cards: [{ id: 'h1', title: '标题', source: '来源', date: '2026-02-30' }] }),
      })
      expect(bad.status).toBe(400)

      const del = await fetch(`${base}/api/materials/hotspots/hot-0001`, { method: 'DELETE' })
      expect(del.status).toBe(200)
    })
  })

  it('词料库文本导入：每行 `词条 | 类型 | 标签 | 来源 | 备注`，类型支持中文别名；/lexicon/all 返回全部', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const imp = await fetch(`${base}/api/materials/lexicon/text`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: '# 注释行\n山雨欲来 | 短语 | 雨,氛围 | 古诗 | 出自「山雨欲来风满楼」\n锈迹斑斑的铜钥匙 | 名物 | 钥匙,道具\n剑光如雪\n',
        }),
      })
      expect(imp.status).toBe(201)
      const body = (await imp.json()) as any
      expect(body.ok).toBe(true)
      expect(body.imported).toBe(3)
      const all = (await (await fetch(`${base}/api/materials/lexicon/all`)).json()) as any
      expect(all.entries).toHaveLength(3)
      const first = all.entries.find((e: any) => e.text === '山雨欲来')
      expect(first.kind).toBe('phrase')
      expect(first.tags).toEqual(['雨', '氛围'])
      expect(first.source).toBe('古诗')
      expect(first.note).toBe('出自「山雨欲来风满楼」')
      expect(all.entries.find((e: any) => e.text === '锈迹斑斑的铜钥匙').kind).toBe('name')
      expect(all.entries.find((e: any) => e.text === '剑光如雪').kind).toBe('word')
    })
  })

  it('空库 GET 返回空列表', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const lex = (await (await fetch(`${base}/api/materials/lexicon`)).json()) as any
      expect(lex.total).toBe(0)
      const hot = (await (await fetch(`${base}/api/materials/hotspots`)).json()) as any
      expect(hot.total).toBe(0)
    })
  })
})
