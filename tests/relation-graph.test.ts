// 人物关系图谱（buildRelationGraph + GET /api/novels/:novelId/relation/graph 剧透进度切片）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { analyzeRelation } from '../server/src/services/consistency/relation'
import { buildRelationGraph } from '../server/src/services/consistency/relationGraph'
import { createRelationGraphRouter } from '../server/src/routes/relationGraph'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

const TEXTS = [
  '林昭把星纹玉佩递给苏晚：「你拿着，别回头。」苏晚没有接，低声说：「你自己留着。」林昭笑了笑。',
  '林昭与苏晚在渡口并肩站着，林昭说：「我会回来。」苏晚点头，把伞往他那边挪了挪。',
  '沈砚冷冷看着林昭：「把玉佩交出来。」林昭握紧玉佩退了一步，苏晚挡在林昭身前。'
]

describe('buildRelationGraph', () => {
  it('生成节点/边/关系链与态度标签；边带原文证据', () => {
    const report = analyzeRelation({
      chapters: TEXTS.map((t, i) => ({ number: i + 1, title: `第${i + 1}章`, text: t })),
      characters: ['林昭', '苏晚', '沈砚'],
      mode: 'all'
    })
    const g = buildRelationGraph({ ...report, checkedChapters: TEXTS.length })
    expect(g.ok).toBe(true)
    expect(g.nodes.map((n) => n.name).sort()).toEqual(['林昭', '沈砚', '苏晚'].sort())
    expect(g.edges.length).toBeGreaterThan(0)
    const ls = g.edges.find((e) => e.id === '林昭|苏晚' || e.id === '苏晚|林昭')
    expect(ls).toBeTruthy()
    expect(ls?.chapters).toBeGreaterThanOrEqual(2)
    expect(ls?.labels.length).toBeGreaterThan(0)
    expect(ls?.strength).toBeGreaterThan(0)
    expect(g.chains.length).toBeGreaterThan(0)
    expect(g.chains[0].nodes.length).toBeGreaterThanOrEqual(2)
    expect(g.checkedChapters).toBe(3)
  })

  it('maxNodes 截断并标注 truncated；空报告返回提示', () => {
    const report = analyzeRelation({ chapters: TEXTS.map((t, i) => ({ number: i + 1, text: t })), characters: ['林昭', '苏晚', '沈砚'], mode: 'all' })
    const g = buildRelationGraph({ ...report, checkedChapters: 3 }, { maxNodes: 2 })
    expect(g.truncated).toBe(true)
    expect(g.nodes.length).toBe(2)
    const empty = buildRelationGraph(null)
    expect(empty.ok).toBe(true)
    expect(empty.nodes).toEqual([])
    expect(empty.message).toBeTruthy()
  })
})

describe('GET /relation/graph', () => {
  it('chapter 参数只分析前 N 章（剧透安全）；非法参数 400；不存在书 404', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '关系图测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    TEXTS.forEach((t, i) => ins.run(novelId, volId, `第${i + 1}章`, t))
    for (const n of ['林昭', '苏晚', '沈砚']) db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, ?, '{}', 'roster')").run(novelId, n)

    const app = express()
    app.use(express.json())
    app.use('/api/novels', createRelationGraphRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const all = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/relation/graph`)
      expect(all.status).toBe(200)
      const body = (await all.json()) as { nodes: unknown[]; edges: unknown[]; chains: unknown[]; totalChapters: number; chapter: number }
      expect(body.totalChapters).toBe(3)
      expect(body.chapter).toBe(3)
      expect(body.nodes.length).toBeGreaterThan(0)
      expect(Array.isArray(body.chains)).toBe(true)

      const cut = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/relation/graph?chapter=1`)
      const cutBody = (await cut.json()) as { chapter: number; checkedChapters: number; nodes: Array<{ name: string }> }
      expect(cutBody.chapter).toBe(1)
      expect(cutBody.checkedChapters).toBe(1)
      expect(cutBody.nodes.some((n) => n.name === '沈砚')).toBe(false)

      expect((await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/relation/graph?chapter=0`)).status).toBe(400)
      expect((await fetch(`http://127.0.0.1:${port}/api/novels/99999/relation/graph`)).status).toBe(404)
    } finally {
      server.close()
      db.close()
    }
  })
})
