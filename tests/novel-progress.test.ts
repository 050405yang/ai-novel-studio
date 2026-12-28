// D158：完本/进度语义——0 章绝不判完成；完本需目标章数（卷规划）且完成，或显式确认完本。
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { computeNovelProgress, targetChaptersForNovel } from '../server/src/services/novelProgress'
import { createNovelsRouter } from '../server/src/routes/novels'
import { createAutomationRouter } from '../server/src/routes/automation'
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

function makeApp(db: DatabaseSync): express.Express {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createNovelsRouter(db))
  app.use('/api/novels', createAutomationRouter(db))
  app.use(apiErrorMiddleware)
  return app
}

describe('D158 computeNovelProgress 语义', () => {
  it('0 章绝不判完成，也不显示 100%', () => {
    const p = computeNovelProgress({ chaptersTotal: 0, chaptersDone: 0, targetChapters: null, status: 'draft' })
    expect(p.isDone).toBe(false)
    expect(p.progressPct).toBeNull()
    expect(p.progressLabel).toBe('还没有章节')
    expect(p.statusLabel).toBe('待规划')
    // 即使显式 status=done，0 章也不算完本
    expect(computeNovelProgress({ chaptersTotal: 0, chaptersDone: 0, status: 'done' }).isDone).toBe(false)
  })

  it('1 章写完但无目标章数：显示「在写 / 已完成 1 章」，不是 100%/已完本', () => {
    const p = computeNovelProgress({ chaptersTotal: 1, chaptersDone: 1, targetChapters: null, status: 'draft' })
    expect(p.isDone).toBe(false)
    expect(p.state).toBe('writing')
    expect(p.progressPct).toBeNull()
    expect(p.progressLabel).toBe('已完成 1 章')
    expect(p.statusLabel).toBe('在写')
  })

  it('有目标章数才显示 N/M · xx%，完成才判完本', () => {
    const mid = computeNovelProgress({ chaptersTotal: 1, chaptersDone: 1, targetChapters: 3 })
    expect(mid.isDone).toBe(false)
    expect(mid.progressPct).toBe(33)
    expect(mid.progressLabel).toBe('1/3 章 · 33%')
    const done = computeNovelProgress({ chaptersTotal: 3, chaptersDone: 3, targetChapters: 3 })
    expect(done.isDone).toBe(true)
    expect(done.statusLabel).toBe('已完本')
    expect(done.progressLabel).toBe('3/3 章 · 100%')
  })

  it('显式确认完本（status=done）在有正文时生效', () => {
    const p = computeNovelProgress({ chaptersTotal: 2, chaptersDone: 2, targetChapters: null, status: 'done' })
    expect(p.isDone).toBe(true)
    expect(p.progressLabel).toBe('已完成 2 章 · 已确认完本')
  })

  it('targetChaptersForNovel 汇总各卷 chaptersPerVolume；无有效值返回 null', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('书', '灵感')").run().lastInsertRowid)
    expect(targetChaptersForNovel(db, novelId)).toBeNull()
    db.prepare("INSERT INTO volume (novel_id, title, strategy_json, order_index) VALUES (?, '卷一', ?, 0)").run(novelId, JSON.stringify({ chaptersPerVolume: 20 }))
    db.prepare("INSERT INTO volume (novel_id, title, strategy_json, order_index) VALUES (?, '卷二', ?, 1)").run(novelId, JSON.stringify({ chaptersPerVolume: 15 }))
    db.prepare("INSERT INTO volume (novel_id, title, strategy_json, order_index) VALUES (?, '手建卷', '{}', 2)").run(novelId)
    expect(targetChaptersForNovel(db, novelId)).toBe(35)
    db.close()
  })
})

describe('D158 API：书架列表与工作台下一步', () => {
  it('GET /api/novels：0 章待规划、1 章无目标在写、有目标才可能已完本', async () => {
    const db = makeDb()
    const emptyId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('空书', '灵感')").run().lastInsertRowid)
    const oneId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('一章书', '灵感')").run().lastInsertRowid)
    db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, '第一章', '正文', 'written')").run(oneId)
    const targetId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('目标书', '灵感')").run().lastInsertRowid)
    db.prepare("INSERT INTO volume (novel_id, title, strategy_json, order_index) VALUES (?, '卷一', ?, 0)").run(targetId, JSON.stringify({ chaptersPerVolume: 1 }))
    db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, '第一章', '正文', 'written')").run(targetId)
    await withServer(makeApp(db), async (base) => {
      const body = (await (await fetch(`${base}/api/novels`)).json()) as {
        novels: Array<{ id: number; isDone: boolean; statusLabel: string; progressLabel: string; progressPct: number | null }>
      }
      const byId = new Map(body.novels.map((n) => [n.id, n]))
      expect(byId.get(emptyId)).toMatchObject({ isDone: false, statusLabel: '待规划', progressLabel: '还没有章节', progressPct: null })
      expect(byId.get(oneId)).toMatchObject({ isDone: false, statusLabel: '在写', progressLabel: '已完成 1 章', progressPct: null })
      expect(byId.get(targetId)).toMatchObject({ isDone: true, statusLabel: '已完本', progressLabel: '1/1 章 · 100%', progressPct: 100 })
    })
    db.close()
  })

  it('GET /api/novels/:id/status：0 章给「还没开始」引导，不再出现「本书已完成」', async () => {
    const db = makeDb()
    const id = Number(db.prepare("INSERT INTO novel (title, inspiration, status) VALUES ('空书', '灵感', 'draft')").run().lastInsertRowid)
    await withServer(makeApp(db), async (base) => {
      const body = (await (await fetch(`${base}/api/novels/${id}/status`)).json()) as {
        isDone: boolean
        nextSteps: { title: string; description: string; action?: { label: string; to: string } }
      }
      expect(body.isDone).toBe(false)
      expect(body.nextSteps.title).toContain('还没开始')
      expect(body.nextSteps.description).not.toContain('本书已完成')
      expect(body.nextSteps.description).not.toContain('已写完')
      expect(body.nextSteps.action?.to).toBe(`/novels/${id}/chapters`)
    })
    db.close()
  })

  it('GET /api/novels/:id/status：1 章写完无目标 → 继续写作或确认完本；设目标完成 → 本书已完成', async () => {
    const db = makeDb()
    const id = Number(db.prepare("INSERT INTO novel (title, inspiration, status) VALUES ('一章书', '灵感', 'producing')").run().lastInsertRowid)
    db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, '第一章', '正文', 'written')").run(id)
    await withServer(makeApp(db), async (base) => {
      const first = (await (await fetch(`${base}/api/novels/${id}/status`)).json()) as {
        isDone: boolean
        nextSteps: { title: string; description: string }
      }
      expect(first.isDone).toBe(false)
      expect(first.nextSteps.title).toBe('继续写作或确认完本')
      expect(first.nextSteps.description).not.toContain('本书已完成')

      db.prepare("INSERT INTO volume (novel_id, title, strategy_json, order_index) VALUES (?, '卷一', ?, 0)").run(id, JSON.stringify({ chaptersPerVolume: 1 }))
      const second = (await (await fetch(`${base}/api/novels/${id}/status`)).json()) as {
        isDone: boolean
        targetChapters: number | null
        nextSteps: { title: string }
      }
      expect(second.isDone).toBe(true)
      expect(second.targetChapters).toBe(1)
      expect(second.nextSteps.title).toBe('本书已完成')
    })
    db.close()
  })
})

describe('D166 已写章节计数口径（chaptersDone 与 chaptersCount 分离）', () => {
  it('5 章中仅 1 章 written：详情与列表 chaptersCount=5 / chaptersDone=1', async () => {
    const db = makeDb()
    const id = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('混合书', '灵感')").run().lastInsertRowid)
    for (let i = 1; i <= 5; i++) {
      db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, ?, ?, ?)").run(
        id,
        `第${i}章`,
        i === 1 ? '正文' : '',
        i === 1 ? 'written' : 'planned'
      )
    }
    await withServer(makeApp(db), async (base) => {
      const detail = (await (await fetch(`${base}/api/novels/${id}`)).json()) as {
        novel: { chaptersCount: number; chaptersDone: number }
      }
      expect(detail.novel.chaptersCount).toBe(5)
      expect(detail.novel.chaptersDone).toBe(1)
      const list = (await (await fetch(`${base}/api/novels`)).json()) as {
        novels: Array<{ id: number; chaptersDone: number; chaptersTotal: number }>
      }
      expect(list.novels.find((n) => n.id === id)).toMatchObject({ chaptersDone: 1, chaptersTotal: 5 })
    })
    db.close()
  })

  it('全部 planned：chaptersCount=3 / chaptersDone=0', async () => {
    const db = makeDb()
    const id = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('计划书', '灵感')").run().lastInsertRowid)
    for (let i = 1; i <= 3; i++) {
      db.prepare("INSERT INTO chapter (novel_id, title, status) VALUES (?, ?, 'planned')").run(id, `第${i}章`)
    }
    await withServer(makeApp(db), async (base) => {
      const detail = (await (await fetch(`${base}/api/novels/${id}`)).json()) as {
        novel: { chaptersCount: number; chaptersDone: number }
      }
      expect(detail.novel.chaptersCount).toBe(3)
      expect(detail.novel.chaptersDone).toBe(0)
      const list = (await (await fetch(`${base}/api/novels`)).json()) as {
        novels: Array<{ id: number; chaptersDone: number; chaptersTotal: number }>
      }
      expect(list.novels.find((n) => n.id === id)).toMatchObject({ chaptersDone: 0, chaptersTotal: 3 })
    })
    db.close()
  })
})
