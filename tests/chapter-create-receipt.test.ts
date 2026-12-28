import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations, getSchemaVersion, SCHEMA_VERSION } from '../server/src/db/migrate'
import { registerChapterCreateRoutes } from '../server/src/routes/chapters/create'
import { apiErrorMiddleware } from '../server/src/services/apiError'

describe('新章创建回执（只在隔离内存库验证）', () => {
  let db: DatabaseSync
  let server: ReturnType<express.Express['listen']>
  let post: (body: object, novel?: number) => Promise<{ status: number; body: { id: number; code?: string; replayed?: boolean } }>
  const form = { title: '  渡口  ', volumeId: 10, operationId: 'lost-response-1' }
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM chapter').get()?.n

  beforeEach(async () => {
    db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    applyMigrations(db)
    db.exec(`
      INSERT INTO novel(id,title,inspiration) VALUES(1,'甲',''),(2,'乙','');
      INSERT INTO volume(id,novel_id,title) VALUES(10,1,'上'),(11,1,'下'),(20,2,'另一册');
    `)
    const app = express()
    const router = express.Router()
    registerChapterCreateRoutes(router, db)
    app.use(express.json(), router, apiErrorMiddleware)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject))
    const { port } = server.address() as AddressInfo
    post = async (body, novel = 1) => {
      const r = await fetch('http://127.0.0.1:' + port + '/' + novel + '/chapters', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      })
      return { status: r.status, body: await r.json() }
    }
  })
  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    db.close()
    vi.restoreAllMocks()
  })

  it('首次显式创建和并发重试只有一章，后续修改不被重放覆盖', async () => {
    const results = await Promise.all([post(form), post({ ...form, title: '渡口' }), post(form)])
    expect(results.map(r => r.status).sort()).toEqual([200, 200, 201])
    const id = results[0].body.id
    expect(results.every(r => r.body.id === id)).toBe(true)
    expect(db.prepare('SELECT title, volume_id FROM chapter').get()).toEqual({ title: '渡口', volume_id: 10 })
    db.prepare('UPDATE chapter SET title=?, content=? WHERE id=?').run('夜渡', '保留这行。', id)
    expect(await post(form)).toEqual({ status: 200, body: { id, replayed: true } })
    expect(db.prepare('SELECT title, content FROM chapter').get()).toEqual({ title: '夜渡', content: '保留这行。' })
    const receipt = db.prepare('SELECT operation_id,request_hash FROM chapter_save_receipt').get()
    expect(JSON.stringify(receipt)).not.toMatch(/渡口|夜渡|保留这行|lost-response-1/)
    expect(count()).toBe(1)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
  })

  it('相同操作号换标题、换卷均拒绝，另一书和有意同名新建不受影响', async () => {
    const first = await post(form)
    expect(first.status).toBe(201)
    for (const changed of [{ title: '别题' }, { volumeId: 11 }, { volumeId: null }]) {
      expect(await post({ ...form, ...changed })).toMatchObject({ status: 409, body: { code: 'OPERATION_ID_REUSED' } })
    }
    expect((await post({ ...form, volumeId: 20 }, 2)).status).toBe(201)
    expect((await post({ ...form, operationId: 'another' })).status).toBe(201)
    expect(count()).toBe(3)
  })

  it('兼容无编号调用，错误卷、空编号、过长编号及不存在的书不留章', async () => {
    expect((await post(form, 3)).status).toBe(404)
    expect((await post({ ...form, volumeId: 20 })).status).toBe(400)
    expect((await post({ operationId: '   ' })).status).toBe(400)
    expect((await post({ operationId: 'a'.repeat(201) })).status).toBe(400)
    expect(count()).toBe(0)
    const a = await post({})
    const b = await post({})
    expect(a.body.id).not.toBe(b.body.id)
    expect(count()).toBe(2)
    expect(db.prepare('SELECT * FROM chapter_save_receipt').all()).toHaveLength(0)
    const fresh = await post({ operationId: 'blank' })
    expect(await post({ title: ' ', volumeId: null, operationId: 'blank' })).toMatchObject({ body: { id: fresh.body.id, replayed: true } })
  })

  it('登记回执失败回滚建章，重试后删除章节级联清理回执', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON chapter_save_receipt BEGIN SELECT RAISE(ABORT,'fixture'); END")
    expect((await post(form)).status).toBe(500)
    expect(count()).toBe(0)
    db.exec('DROP TRIGGER fail_receipt')
    const made = await post(form)
    expect(made.status).toBe(201)
    db.prepare('DELETE FROM chapter WHERE id=?').run(made.body.id)
    expect(db.prepare('SELECT * FROM chapter_save_receipt').all()).toHaveLength(0)
    expect(count()).toBe(0)
  })
})
