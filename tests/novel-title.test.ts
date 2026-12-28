// D159：新建书可选书名 + 留空从灵感截取临时书名。
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { deriveTempTitle, resolveNovelTitle } from '../server/src/services/novelTitle'
import { createNovelsRouter } from '../server/src/routes/novels'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

async function withServer<T>(app: express.Express, fn: (base: string) => Promise<T>): Promise<T> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s))
  })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

describe('D159 临时书名生成', () => {
  it('去换行/多余标点，截取前 12 字并加省略号', () => {
    expect(deriveTempTitle('一个失业程序员获得能读取他人欲望的异能，进入金融暗战……')).toBe('一个失业程序员获得能读取…')
    expect(deriveTempTitle('雨夜的旧书店里\n林晚发现一本会自己续写结局的账本。')).toBe('雨夜的旧书店里林晚发现一…')
    expect(deriveTempTitle('  短句！  ')).toBe('短句')
    expect(deriveTempTitle('，。！？')).toBe('')
  })

  it('显式书名优先；留空用灵感；都空保留「未命名小说」', () => {
    expect(resolveNovelTitle('我的书名', '灵感很长很长')).toBe('我的书名')
    expect(resolveNovelTitle('  ', '雨夜的旧书店里，林晚发现一本会自己续写结局的账本。')).toBe('雨夜的旧书店里林晚发现一…')
    expect(resolveNovelTitle(undefined, '   ')).toBe('未命名小说')
  })
})

describe('D159 POST /api/novels', () => {
  it('传书名保存书名；不传/空串用灵感临时书名', async () => {
    const db = makeDb()
    const app = express()
    app.use(express.json())
    app.use('/api/novels', createNovelsRouter(db))
    app.use(apiErrorMiddleware)
    await withServer(app, async (base) => {
      const r1 = await fetch(`${base}/api/novels`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspiration: '一个失业程序员获得能读取他人欲望的异能', title: '暗战' })
      })
      expect(r1.status).toBe(201)
      const b1 = (await r1.json()) as { id: number; title: string }
      expect(b1.title).toBe('暗战')
      const row1 = db.prepare('SELECT title FROM novel WHERE id = ?').get(b1.id) as { title: string }
      expect(row1.title).toBe('暗战')

      const r2 = await fetch(`${base}/api/novels`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspiration: '雨夜的旧书店里，林晚发现一本会自己续写结局的账本。' })
      })
      expect(r2.status).toBe(201)
      const b2 = (await r2.json()) as { id: number; title: string }
      expect(b2.title).toBe('雨夜的旧书店里林晚发现一…')
      const row2 = db.prepare('SELECT title FROM novel WHERE id = ?').get(b2.id) as { title: string }
      expect(row2.title).toBe(b2.title)

      const r3 = await fetch(`${base}/api/novels`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspiration: '   ' })
      })
      expect(r3.status).toBe(201)
      expect(((await r3.json()) as { title: string }).title).toBe('未命名小说')
    })
    db.close()
  })
})
