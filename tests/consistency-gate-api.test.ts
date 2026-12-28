// P3 迁移：写前门禁 API（契约 + 正文 → 闸门结果 + ack 可用性；只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function makeApp(db: DatabaseSync): express.Express {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createConsistencyRouter(db))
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

function seed(db: DatabaseSync): number {
  return Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '门禁测试书').lastInsertRowid)
}

describe('P3 写前门禁 API', () => {
  it('POST /:novelId/consistency/gate 返回闸门结果与摘要（must 缺项 BLOCK）', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/gate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '林昭推开门，走了进去。', contract: { musts: [{ label: '玉佩', value: '玉佩' }] } }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.status).toBe('BLOCK')
      expect(body.pass).toBe(false)
      expect(body.gates.find((g: any) => g.id === 'must').status).toBe('BLOCK')
      expect(body.report).toContain('闸门')
    })
  })

  it('带 ack 的 WARN 可被确认；空理由拒绝（400）', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const text = '一二三。'
      const contract = { wordTarget: { target: 100, tolerance: 0.2 } }
      const blocked = await fetch(`${base}/api/novels/${novelId}/consistency/gate`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, contract }),
      })
      const b1 = (await blocked.json()) as any
      expect(b1.status).toBe('WARN')

      const acceptedRes = await fetch(`${base}/api/novels/${novelId}/consistency/gate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, contract, acks: [{ ruleId: 'wordGate', reason: '悬疑留白，故意短' }] }),
      })
      const b2 = (await acceptedRes.json()) as any
      expect(b2.status).toBe('ACCEPTED')
      expect(b2.accepted).toBe(true)

      const bad = await fetch(`${base}/api/novels/${novelId}/consistency/gate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, contract, acks: [{ ruleId: 'wordGate', reason: '   ' }] }),
      })
      expect(bad.status).toBe(400)
    })
  })

  it('书不存在 404；空 text 400', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '正文', contract: {} }) })).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '' }) })).status).toBe(400)
    })
  })
})
