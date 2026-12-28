// 战役十 A7-2（D179）：平台 rubric 路由接线（只读建议层：不写 review_round/review_finding、不参与硬门禁）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { savePublishKit } from '../server/src/services/publish/publishKit'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seedNovel(db: DatabaseSync, contents: string[]): { novelId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('rubric 样书')").run().lastInsertRowid)
  const chapterIds = contents.map((content, i) =>
    Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, ?, ?, 'written')").run(novelId, `第${i + 1}章`, content).lastInsertRowid)
  )
  return { novelId, chapterIds }
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const app = express()
  app.use(express.json())
  app.use('/api/novels', createConsistencyRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}/api/novels`)
  } finally {
    server.close()
  }
}

const han = (n: number): string => '字'.repeat(n)

describe('GET /:novelId/platform-rubric', () => {
  it('番茄 1599 字连续越线产出 finding；2300 字通过（200 含 notice/known/verdict）', async () => {
    const db = makeDb()
    const low = seedNovel(db, [han(1599), han(1599)])
    const pass = seedNovel(db, [han(2300), han(2300)])
    await withServer(db, async (base) => {
      const r1 = await fetch(`${base}/${low.novelId}/platform-rubric?platform=fanqie`)
      expect(r1.status).toBe(200)
      const j1 = (await r1.json()) as {
        notice: string; known: boolean; verdict: string; evaluatedChapters: number
        findings: Array<{ metric: string; code: string; chapterNo: number; direction: string; bound: number; value: number }>
        counts: { warn: number; info: number; block: number }
      }
      expect(j1.known).toBe(true)
      expect(j1.notice).toContain('经验基线、非官方')
      expect(j1.evaluatedChapters).toBe(2)
      const lowFinding = j1.findings.find((f) => f.metric === 'chapterWords')
      expect(lowFinding).toBeDefined()
      expect(lowFinding?.code).toBe('RUBRIC_CHAPTER_WORDS_LOW')
      expect(lowFinding?.chapterNo).toBe(2)
      expect(lowFinding?.direction).toBe('low')
      expect(lowFinding?.bound).toBe(1600)
      expect(lowFinding?.value).toBe(1599)
      expect(j1.verdict).toBe('CONCERNS')

      const r2 = await fetch(`${base}/${pass.novelId}/platform-rubric?platform=fanqie`)
      expect(r2.status).toBe(200)
      const j2 = (await r2.json()) as { findings: Array<{ metric: string }>; verdict: string }
      expect(j2.findings.some((f) => f.metric === 'chapterWords')).toBe(false)
      expect(j2.verdict).toBe('APPROVE')
    })
    db.close()
  })

  it('连续 3 章均段越线只产 1 条 finding（第 3 章触发）', async () => {
    const db = makeDb()
    const { novelId } = seedNovel(db, [han(80), han(80), han(80)])
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/${novelId}/platform-rubric?platform=fanqie`)
      expect(res.status).toBe(200)
      const j = (await res.json()) as { findings: Array<{ metric: string; chapterNo: number; consecutive: number }> }
      const para = j.findings.filter((f) => f.metric === 'avgParagraphLength')
      expect(para).toHaveLength(1)
      expect(para[0].chapterNo).toBe(3)
      expect(para[0].consecutive).toBe(3)
    })
    db.close()
  })

  it('未知平台/通用/知乎 → 400 且 message 列出 4 个 key；省略 platform 且作品平台非 4 key 亦 400', async () => {
    const db = makeDb()
    const { novelId } = seedNovel(db, [han(2300)])
    await withServer(db, async (base) => {
      for (const p of ['feilu', 'generic', 'zhihu', '']) {
        const res = await fetch(`${base}/${novelId}/platform-rubric?platform=${encodeURIComponent(p)}`)
        expect(res.status).toBe(400)
        const j = (await res.json()) as { error: string }
        for (const k of ['fanqie', 'qidian', 'jinjiang', 'qimao']) expect(j.error).toContain(k)
      }
      const omitted = await fetch(`${base}/${novelId}/platform-rubric`)
      expect(omitted.status).toBe(400)
    })
    db.close()
  })

  it('省略 platform 时取作品平台；chapterIds 只评子集；只读不写审读表', async () => {
    const db = makeDb()
    const { novelId, chapterIds } = seedNovel(db, [han(2300), han(1599), han(1599)])
    savePublishKit(db, novelId, { platform: 'fanqie' })
    await withServer(db, async (base) => {
      const auto = await fetch(`${base}/${novelId}/platform-rubric`)
      expect(auto.status).toBe(200)
      const ja = (await auto.json()) as { platform: string; evaluatedChapters: number }
      expect(ja.platform).toBe('fanqie')
      expect(ja.evaluatedChapters).toBe(3)
      const sub = await fetch(`${base}/${novelId}/platform-rubric?platform=fanqie&chapterIds=${chapterIds[0]}`)
      const js = (await sub.json()) as { evaluatedChapters: number; findings: unknown[] }
      expect(js.evaluatedChapters).toBe(1)
      expect(js.findings.some((f) => (f as { metric: string }).metric === 'chapterWords')).toBe(false)
      const qidian = await fetch(`${base}/${novelId}/platform-rubric?platform=qidian`)
      expect(qidian.status).toBe(200)
    })
    const rounds = (db.prepare('SELECT COUNT(*) AS c FROM review_round').get() as { c: number }).c
    const findings = (db.prepare('SELECT COUNT(*) AS c FROM review_finding').get() as { c: number }).c
    expect(rounds).toBe(0)
    expect(findings).toBe(0)
    db.close()
  })
})
