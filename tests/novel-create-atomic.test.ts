import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createNovelsRouter } from '../server/src/routes/novels'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { createInspiration, getInspiration } from '../server/src/services/inspire/inspirations'
import { createNovel, createNovelSchema } from '../server/src/services/bookCore/createNovel'
import { getApiBaseUrl, novelApi, setApiBaseUrl } from '../client/src/api'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  applyMigrations(db)
  return db
}

const requirements = [
  {
    id: 'r1', text: '主角必须叫苏青', enabled: true, level: 'must' as const,
    createdAt: '2026-12-26T03:00:00.000Z', keyword: '苏青', replaceWith: '苏青'
  },
  { id: 'r2', text: '历史线禁止穿越', enabled: true, level: 'must' as const, createdAt: '2026-12-26T03:00:00.000Z' }
]

describe('开书时保存创作约束', () => {
  it('用真实客户端建书，首次读取作品即可取得两条要求，校验失败不留书', async () => {
    const db = makeDb()
    const app = express()
    app.use(express.json())
    app.use('/api/novels', createNovelsRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })
    const { port } = server.address() as { port: number }
    const originalUrl = getApiBaseUrl()
    setApiBaseUrl('http://127.0.0.1:' + port + '/api')
    try {
      const created = await novelApi.create('故城的灯', '归途', requirements)
      const detail = await novelApi.detail(created.id)
      expect(detail.novel.constraints).toEqual(requirements)
      await expect(novelApi.create('另一座城', undefined, [{ ...requirements[0], text: '   ' }]))
        .rejects.toMatchObject({ status: 400 })
      expect(db.prepare('SELECT COUNT(*) n FROM novel WHERE id > 0').get()?.n).toBe(1)
      expect(db.prepare('SELECT COUNT(*) n FROM world').get()?.n).toBe(1)
    } finally {
      setApiBaseUrl(originalUrl)
      server.close()
      db.close()
    }
  })

  it.each([false, true])('保存失败完整回滚，重试只留下完整的一本书，七要素开关 %s', (seven) => {
    const db = makeDb()
    try {
      const source = createInspiration(db, { title: '故城的灯' })
      const input = createNovelSchema.parse({
        inspiration: '故城的灯', inspirationId: source.id, constraints: requirements,
        ...(seven && { sevenElements: { coreIdea: '故城的灯', protagonistDesire: '让守灯人回家' } })
      })
      db.exec("CREATE TRIGGER stop_save BEFORE UPDATE OF constraints_json ON novel BEGIN SELECT RAISE(ABORT, '拒绝保存约束'); END")
      expect(() => createNovel(db, input)).toThrow('拒绝保存约束')
      expect(db.prepare('SELECT COUNT(*) n FROM novel WHERE id > 0').get()?.n).toBe(0)
      expect(db.prepare('SELECT COUNT(*) n FROM world').get()?.n).toBe(0)
      expect(db.prepare('SELECT COUNT(*) n FROM contract_part').get()?.n).toBe(0)
      expect(getInspiration(db, source.id)).toMatchObject({ status: 'inbox', novelId: null })
      db.exec('DROP TRIGGER stop_save')
      const created = createNovel(db, input)
      expect(db.prepare('SELECT COUNT(*) n FROM novel WHERE id > 0').get()?.n).toBe(1)
      expect(db.prepare('SELECT COUNT(*) n FROM world').get()?.n).toBe(1)
      expect(db.prepare('SELECT COUNT(*) n FROM contract_part').get()?.n).toBe(seven ? 6 : 0)
      expect(getInspiration(db, source.id)).toMatchObject({ status: 'adopted', novelId: created.id })
    } finally {
      db.close()
    }
  })
})
