// 战役七（D176）：黄金三章量化体检（纯函数 + 路由）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'

function goodChapter(no: number): string {
  const lines: string[] = ['滚！', '“你凭什么拿我的东西？”他冷笑一声，把门踹开。']
  if (no === 1) lines.push('他忽然觉醒，眼前浮出只有自己能看见的系统面板。')
  for (let k = 0; k < 60; k++) lines.push(`“第${k}次，你还要抢我的东西？”他咬牙顶回去，手指重重敲在桌面上，眼里没有半点退让的意思。`)
  for (let k = 0; k < 25; k++) lines.push('他停住。')
  lines.push('雨声压在屋檐上，旧街的灯一盏接一盏亮起来，远处有人拖着步子走过积水，影子被拉得很长很长，却始终没有回头看一眼铺子门口那盏忽明忽暗的灯。')
  lines.push('风从巷口灌进来，把门板吹得轻轻撞在墙上，桌上的纸页翻了两下又落回去，屋里只剩钟摆一下一下地响，像在数着谁剩下的时间。')
  lines.push('忽然，门外传来敲门声。')
  return lines.join('\n')
}
function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use('/api/novels', createConsistencyRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}

describe('黄金三章量化体检', () => {
  it('合格三章：各项指标由服务端计算，原始值/阈值/pass 齐全，金手指与钩子率通过', () => {
    const chapters = [1, 2, 3].map((n) => ({ chapterId: n, chapterNo: n, title: `第${n}章`, content: goodChapter(n) }))
    const r = analyzeGoldenThree({ chapters, n: 3 })
    expect(r.chapters.length).toBe(3)
    expect(r.summary.issues).toEqual([])
    expect(r.summary.pass).toBe(true)
    expect(r.summary.hookRate.pass).toBe(true)
    expect(r.summary.goldenFingerReveal.value).toBe(1)
    for (const c of r.chapters) {
      for (const m of Object.values(c.metrics)) {
        expect(m).toHaveProperty('value')
        expect(m).toHaveProperty('threshold')
        expect(typeof m.pass).toBe('boolean')
        expect(typeof m.reason).toBe('string')
      }
      expect(c.hook.kind).not.toBe('none')
      expect(c.hook.hookType).toBeTruthy()
      expect(c.openingHook.hookType).toBeTruthy()
    }
  })

  it('反例：字数不足/无对话/无冲突/无钩子/无金手指 → 不通过并给出问题定位', () => {
    const r = analyzeGoldenThree({
      chapters: [
        { chapterId: 1, chapterNo: 1, title: '短章', content: '他坐着。\n\n他走了。' },
        { chapterId: 2, chapterNo: 2, title: '短章二', content: '天亮了。\n\n天黑了。' }
      ],
      n: 3
    })
    expect(r.summary.pass).toBe(false)
    const metrics = r.summary.issues.map((i) => i.metric)
    expect(metrics).toEqual(expect.arrayContaining(['chars', 'dialogueRatio', 'firstConflictPos', 'endingHook']))
    expect(r.summary.goldenFingerReveal.pass).toBe(false)
    expect(r.summary.hookRate.pass).toBe(false)
    expect(r.summary.issues.every((i) => i.chapterNo === 1 || i.chapterNo === 2 || i.chapterNo === null)).toBe(true)
  })

  it('路由 GET /golden-three：返回数值/阈值/问题定位与钩子类型表；chapterIds 可筛选', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('体检书')").run().lastInsertRowid)
    const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
    const ids: number[] = []
    for (let n = 1; n <= 3; n++) {
      ids.push(Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')").run(novelId, volId, `第${n}章`, goodChapter(n)).lastInsertRowid))
    }
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/${novelId}/golden-three?chapterIds=${ids[0]},${ids[1]}`)
      expect(res.status).toBe(200)
      const body = await res.json() as { chapters: unknown[]; summary: { chapterCount: number }; hookTypes: unknown[]; suggestions: unknown[] }
      expect(body.chapters.length).toBe(2)
      expect(body.summary.chapterCount).toBe(2)
      expect(Array.isArray(body.hookTypes)).toBe(true)
      expect(body.hookTypes.length).toBeGreaterThanOrEqual(10)
      expect(Array.isArray(body.suggestions)).toBe(true)
    })
    db.close()
  })

  it('首屏取所选非空章，题材选项只影响待修项；旧标点计数不再左右提示', async () => {
    const db = makeDb()
    try {
      const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('章节筛选')").run().lastInsertRowid)
      const insert = db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, ?, ?, 'written')")
      insert.run(novelId, '一', '滚出去！' + '她'.repeat(150))
      const emptyId = Number(insert.run(novelId, '二', '   ').lastInsertRowid)
      const selectedId = Number(insert.run(novelId, '三', '她打算去街角喝茶！' + '她'.repeat(150)).lastInsertRowid)
      await withServer(db, async (base) => {
        const url = `${base}/${novelId}/golden-three?chapterIds=${emptyId},${selectedId}`
        const read = async (suffix: string, endpoint = url) => {
          const res = await fetch(endpoint + suffix)
          expect(res.status).toBe(200)
          return await res.json() as ReturnType<typeof analyzeGoldenThree> & {
            thresholdVerdict: { counts: { p1: number; p2: number }; lowDensity: boolean; density: { signalHits: number; lowDensity: boolean } }
          }
        }
        const normal = await read('')
        expect(normal.chapters.map((c) => c.chapterId)).toEqual([selectedId])
        expect(normal.thresholdVerdict).toMatchObject({
          lowDensity: true, density: { lowDensity: false, signalHits: 0, lowSignalDensity: true }
        })
        const custom = await read('&expectConflict=0&expectPower=0')
        expect(custom.config).toMatchObject({ expectConflict: false, expectPower: false })
        expect(custom.thresholdVerdict.lowDensity).toBe(false)
        expect(custom.thresholdVerdict.counts.p1).toBe(normal.thresholdVerdict.counts.p1 - 1)
        expect(custom.thresholdVerdict.counts.p2).toBe(normal.thresholdVerdict.counts.p2 - 1)
        expect(custom.chapters[0].metrics).toEqual(normal.chapters[0].metrics)
        expect(custom.summary.totalIssues).toBe(normal.summary.totalIssues - 2)
        const explicit = await read('&n=1&expectPower=1')
        expect(explicit.config.expectPower).toBe(true)
        const empty = await read('', url.split(',')[0])
        expect(empty.chapters).toEqual([])
        expect(empty.thresholdVerdict).toMatchObject({ lowDensity: false, density: { chars: 0, signalHits: 0 } })
      })
    } finally { db.close() }
  })
})
