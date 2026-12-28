// P2 熔炼：故事图谱 API、题材模板扩容/复合题材、任务报告四态、版本草稿区/选定稿/保留策略
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { buildStoryGraph, buildNovelStoryGraph } from '../server/src/services/story/storyGraph'
import { createStoryGraphRouter } from '../server/src/routes/storyGraph'
import { GENRE_TEMPLATES, resolveGenreTemplate } from '../server/src/services/story/genreTemplates'
import { createGenresRouter } from '../server/src/routes/genres'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'
import { buildJobReport } from '../server/src/services/jobs/report'
import { createJobsRouter } from '../server/src/routes/automation'
import { registerChapterVersionRoutes } from '../server/src/routes/chapters/versions'
import { persistCandidateVersion } from '../server/src/services/chapterGeneration/persistence'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

async function listen(app: express.Express): Promise<{ server: Server; base: string }> {
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const port = (server.address() as { port: number }).port
  return { server, base: `http://127.0.0.1:${port}` }
}

describe('P2-10 故事图谱', () => {
  it('buildStoryGraph：实体/关系/证据/章号；chapter 截取防剧透；未出场角色保留但无 appears_in', () => {
    const g = buildStoryGraph({
      novelId: 1,
      characters: ['林昭', '苏晚', '沈砚'],
      chapters: [
        { id: 11, number: 1, title: '雪夜', text: '林昭推开旧观星台的门，苏晚跟在后面。' },
        { id: 12, number: 2, title: '暗格', text: '苏晚发现了玄霜剑鞘，林昭按住她的手。' },
        { id: 13, number: 3, title: '对峙', text: '沈砚在渡口拦住林昭，说出了一个秘密。' }
      ],
      foreshadows: [
        { id: 1, content: '玄霜剑鞘的星纹', status: 'laid', chapterId: 12 },
        { id: 2, content: '渡口密信', status: 'laid', chapterId: 13 }
      ],
      facts: [{ id: 5, content: '观星台暗格每甲子开启一次', chapterId: 11 }],
      factions: [{ name: '观星阁', desc: '研究星象的宗门' }, { name: '镇北军', desc: '边军' }],
      options: { chapter: 2, maxNodes: 100, maxEdges: 100 }
    })
    expect(g.ok).toBe(true)
    expect(g.chapter).toBe(2)
    expect(g.truncated).toBe(true)
    expect(g.nodes.some((n) => n.id === 'char:林昭' && n.mentions === 2)).toBe(true)
    expect(g.nodes.some((n) => n.id === 'char:沈砚' && n.mentions === 0)).toBe(true)
    expect(g.nodes.some((n) => n.id === 'ch:13')).toBe(false)
    expect(g.edges.some((e) => e.kind === 'cooccurs' && e.chapters.includes(2) && e.evidence.length > 0)).toBe(true)
    expect(g.edges.some((e) => e.kind === 'appears_in' && e.source === 'char:沈砚')).toBe(false)
    expect(g.edges.some((e) => e.kind === 'foreshadow_in' && e.target === 'ch:12')).toBe(true)
    expect(g.edges.some((e) => e.kind === 'fact_in' && e.target === 'ch:11')).toBe(true)
    expect(g.stats.chapters).toBe(2)
  })

  it('GET /story/graph：返回实体与证据；chapter 截取；不存在书 404；非法参数 400', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵异', '故事图谱测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '林昭', '{}')").run(novelId)
    db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '苏晚', '{}')").run(novelId)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    const ch1 = Number(ins.run(novelId, volId, '第1章', '林昭与苏晚在旧观星台发现剑鞘。').lastInsertRowid)
    const ch2 = Number(ins.run(novelId, volId, '第2章', '沈砚在渡口拦住林昭。').lastInsertRowid)
    db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, '剑鞘星纹的秘密', 'laid')").run(novelId, ch1)
    db.prepare("INSERT INTO fact (novel_id, chapter_id, content, confirmed) VALUES (?, ?, '观星台暗格已开启', 1)").run(novelId, ch2)
    db.prepare('INSERT INTO world (novel_id, factions_json) VALUES (?, ?)').run(novelId, JSON.stringify([{ name: '观星阁', desc: '宗门' }]))

    const app = express()
    app.use('/api/novels', createStoryGraphRouter(db))
    app.use(apiErrorMiddleware)
    const { server, base } = await listen(app)
    try {
      const r = await fetch(`${base}/api/novels/${novelId}/story/graph`)
      expect(r.status).toBe(200)
      const body = (await r.json()) as any
      expect(body.ok).toBe(true)
      expect(body.nodes.some((n: any) => n.id === 'char:林昭')).toBe(true)
      expect(body.edges.some((e: any) => e.kind === 'appears_in')).toBe(true)
      expect(body.edges.some((e: any) => e.kind === 'foreshadow_in')).toBe(true)
      expect(body.edges.some((e: any) => e.kind === 'fact_in')).toBe(true)

      const cut = await fetch(`${base}/api/novels/${novelId}/story/graph?chapter=1`)
      const cutBody = (await cut.json()) as any
      expect(cutBody.chapter).toBe(1)
      expect(cutBody.nodes.some((n: any) => n.id === 'ch:' + ch2)).toBe(false)
      expect(cutBody.edges.some((e: any) => e.kind === 'fact_in')).toBe(false)

      expect((await fetch(`${base}/api/novels/99999/story/graph`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/story/graph?chapter=0`)).status).toBe(400)
    } finally {
      server.close()
      db.close()
    }
  })

  it('buildNovelStoryGraph：从 DB 读取角色/章节/伏笔/事实/势力', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '图谱DB测试').lastInsertRowid)
    db.prepare("INSERT INTO character (novel_id, name) VALUES (?, '林昭')").run(novelId)
    db.prepare("INSERT INTO chapter (novel_id, title, content, status) VALUES (?, '第1章', '林昭在渡口等船。', 'written')").run(novelId)
    const g = buildNovelStoryGraph(db, novelId)
    expect(g.nodes.some((n) => n.kind === 'character' && n.mentions === 1)).toBe(true)
    expect(g.nodes.some((n) => n.kind === 'chapter')).toBe(true)
    db.close()
  })
})

describe('P2-11 题材模板扩容与复合题材', () => {
  it('内置模板 ≥12 且含高频题材；resolveGenreTemplate 支持复合与别名；未知返回 null', () => {
    expect(GENRE_TEMPLATES.length).toBeGreaterThanOrEqual(12)
    const keys = GENRE_TEMPLATES.map((t) => t.key)
    for (const k of ['xuanhuan', 'xianxia', 'dushi', 'xuanyi', 'kehuan', 'moshi', 'lishi', 'youxi', 'wuxian', 'zhongtian', 'yanqing', 'gongdou']) {
      expect(keys).toContain(k)
    }
    const one = resolveGenreTemplate('科幻')
    expect(one?.composite).toBe(false)
    expect(one?.key).toBe('kehuan')
    const two = resolveGenreTemplate('玄幻+悬疑')
    expect(two?.composite).toBe(true)
    expect(two?.keys).toEqual(['xuanhuan', 'xuanyi'])
    expect(two?.label).toBe('玄幻+悬疑')
    expect(two?.beats.some((b) => b.includes('次题材·悬疑'))).toBe(true)
    expect(two?.conflicts.length).toBeGreaterThan(0)
    expect(resolveGenreTemplate('不存在的题材')).toBeNull()
    expect(resolveGenreTemplate('')).toBeNull()
  })

  it('API /api/genres/templates 与 /templates/resolve；空 text 400', async () => {
    const db = makeDb()
    const app = express()
    app.use('/api/genres', createGenresRouter(db))
    app.use(apiErrorMiddleware)
    const { server, base } = await listen(app)
    try {
      const list = await fetch(`${base}/api/genres/templates`)
      expect(list.status).toBe(200)
      const lb = (await list.json()) as any
      expect(lb.templates.length).toBeGreaterThanOrEqual(12)
      expect(typeof lb.templates[0].dimensions.world).toBe('string')

      const r = await fetch(`${base}/api/genres/templates/resolve?text=${encodeURIComponent('末世+种田')}`)
      const rb = (await r.json()) as any
      expect(rb.ok).toBe(true)
      expect(rb.template.composite).toBe(true)
      expect(rb.template.labels).toEqual(['末世', '种田'])

      const miss = await fetch(`${base}/api/genres/templates/resolve?text=${encodeURIComponent('未知题材')}`)
      expect(((await miss.json()) as any).ok).toBe(false)
      expect((await fetch(`${base}/api/genres/templates/resolve?text=`)).status).toBe(400)
    } finally {
      server.close()
      db.close()
    }
  })

  it('复合题材注入写前上下文：流派节奏模板 + 核心冲突（复合题材）', () => {
    const db = makeDb()
    seedIfEmpty(db)
    const novelId = Number(
      db.prepare('INSERT INTO novel (inspiration, title, framing_json) VALUES (?, ?, ?)')
        .run('x', '复合题材测试书', JSON.stringify({ genre: '玄幻+悬疑', summary: '少年查案' })).lastInsertRowid
    )
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const chId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, '第1章', '摘要', '{}', '', 'planned')").run(novelId, volId).lastInsertRowid)
    const text = buildChapterWriteContext(db, novelId, chId).messages[0].content ?? ''
    expect(text).toContain('【流派节奏模板（玄幻+悬疑）】')
    expect(text).toContain('【核心冲突（复合题材）】')
    expect(text).toContain('次题材·悬疑')
    db.close()
  })
})

describe('P2-12 任务结果报告', () => {
  it('四态判定：完成/部分完成/需处理/未完成 + 续跑提示', () => {
    const done = buildJobReport({ id: 1, type: 'production', status: 'done', progress: 100, result: { total: 10, done: 10, failed: 0 } })
    expect(done.state).toBe('completed')
    expect(done.resumable).toBe(false)
    expect(done.label).toBe('完成')

    const partial = buildJobReport({ id: 2, type: 'production', status: 'done', progress: 100, result: { total: 10, done: 6, failed: 4 } })
    expect(partial.state).toBe('partial')
    expect(partial.resumable).toBe(true)
    expect(partial.report).toContain('成功 6')

    const nothing = buildJobReport({ id: 3, type: 'production', status: 'done', progress: 100, result: { total: 10, done: 0, failed: 10 } })
    expect(nothing.state).toBe('needs_attention')
    expect(nothing.resumable).toBe(true)

    const failed = buildJobReport({ id: 4, type: 'director', status: 'failed', progress: 30, error: '模型超时' })
    expect(failed.state).toBe('needs_attention')
    expect(failed.reason).toBe('模型超时')
    expect(failed.report).toContain('续跑')

    expect(buildJobReport({ id: 5, type: 'director', status: 'cancelled', progress: 20 }).state).toBe('incomplete')
    expect(buildJobReport({ id: 6, type: 'director', status: 'running', progress: 50 }).state).toBe('incomplete')
    expect(buildJobReport({ id: 7, type: 'director', status: 'queued', progress: 0 }).state).toBe('incomplete')
    expect(buildJobReport({ id: 8, type: 'custom', status: 'done', progress: 100 }).state).toBe('completed')
  })

  it('路由：GET /api/jobs 与 /api/jobs/:id 带 report；/api/jobs/:id/report；404', async () => {
    const db = makeDb()
    db.prepare("INSERT INTO job (type, status, progress, payload_json, result_json) VALUES ('production', 'done', 100, '{\"novelId\":1}', '{\"total\":5,\"done\":3,\"failed\":2}')").run()
    const app = express()
    app.use('/api', createJobsRouter(db))
    app.use(apiErrorMiddleware)
    const { server, base } = await listen(app)
    try {
      const list = await fetch(`${base}/api/jobs`)
      const lb = (await list.json()) as any
      expect(lb.jobs[0].report.state).toBe('partial')
      expect(lb.jobs[0].report.resumable).toBe(true)

      const detail = await fetch(`${base}/api/jobs/1`)
      expect(((await detail.json()) as any).job.report.label).toBe('部分完成')

      const rep = await fetch(`${base}/api/jobs/1/report`)
      const rb = (await rep.json()) as any
      expect(rb.ok).toBe(true)
      expect(rb.report.state).toBe('partial')
      expect((await fetch(`${base}/api/jobs/999/report`)).status).toBe(404)
    } finally {
      server.close()
      db.close()
    }
  })
})

describe('P2-13 草稿分支/留档', () => {
  it('版本角色标签：候选→草稿区、PATCH 选定稿（唯一）/置顶/备注；列表带 counts', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '留档测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const chId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', '当前正文内容', 'written')").run(novelId, volId).lastInsertRowid)
    const candidateId = persistCandidateVersion(db, chId, '候选正文甲', '修订提案：重写开头')
    db.prepare("INSERT INTO chapter_version (chapter_id, content, note) VALUES (?, '快照乙', '手动快照')").run(chId)

    const app = express()
    app.use(express.json())
    app.use('/api/novels', (() => { const r = express.Router(); registerChapterVersionRoutes(r, db); return r })())
    app.use(apiErrorMiddleware)
    const { server, base } = await listen(app)
    try {
      const list = await fetch(`${base}/api/novels/${novelId}/chapters/${chId}/versions`)
      const lb = (await list.json()) as any
      const cand = lb.versions.find((v: any) => v.id === candidateId)
      expect(cand.role).toBe('candidate')
      expect(lb.counts.candidate).toBe(1)
      expect(lb.counts.snapshot).toBe(1)

      const patch = await fetch(`${base}/api/novels/${novelId}/chapters/${chId}/versions/${candidateId}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'selected', pinned: true, note: '选定稿：开篇更紧凑' })
      })
      expect(patch.status).toBe(200)
      const pb = (await patch.json()) as any
      expect(pb.version.role).toBe('selected')
      expect(pb.version.pinned).toBe(true)
      expect(pb.counts.selected).toBe(1)

      const bad = await fetch(`${base}/api/novels/${novelId}/chapters/${chId}/versions/${candidateId}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'nope' })
      })
      expect(bad.status).toBe(400)
      const missing = await fetch(`${base}/api/novels/${novelId}/chapters/${chId}/versions/99999`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true })
      })
      expect(missing.status).toBe(404)
    } finally {
      server.close()
      db.close()
    }
  })

  it('保留策略 prune：保留最新快照/草稿；pinned/selected/修订提案与已接受永不删', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '清理测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const chId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', '当前正文', 'written')").run(novelId, volId).lastInsertRowid)
    const ins = db.prepare('INSERT INTO chapter_version (chapter_id, content, note, role, pinned) VALUES (?, ?, ?, ?, ?)')
    for (let i = 1; i <= 10; i++) ins.run(chId, `快照${i}`, `快照${i}`, 'snapshot', i === 1 ? 1 : 0)
    for (let i = 1; i <= 5; i++) ins.run(chId, `候选${i}`, `候选${i}`, 'candidate', 0)
    const selectedId = Number(ins.run(chId, '选定正文', '选定稿', 'selected', 0).lastInsertRowid)
    ins.run(chId, '修订提案正文', '修订提案：旧理由', 'candidate', 0)
    ins.run(chId, '已接受正文', '修订提案：旧理由【已接受】', 'candidate', 0)

    const app = express()
    app.use(express.json())
    app.use('/api/novels', (() => { const r = express.Router(); registerChapterVersionRoutes(r, db); return r })())
    app.use(apiErrorMiddleware)
    const { server, base } = await listen(app)
    try {
      const prune = await fetch(`${base}/api/novels/${novelId}/chapters/${chId}/versions/prune`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keepSnapshots: 3, keepCandidates: 1 })
      })
      expect(prune.status).toBe(200)
      const pb = (await prune.json()) as any
      expect(pb.ok).toBe(true)
      expect(pb.deleted).toBeGreaterThan(0)
      const rows = db.prepare('SELECT id, content, note, role, pinned FROM chapter_version WHERE chapter_id = ? ORDER BY id').all(chId) as any[]
      expect(rows.some((r) => r.content === '快照1' && r.pinned === 1)).toBe(true) // pinned 保留
      expect(rows.some((r) => r.id === selectedId)).toBe(true) // selected 保留
      expect(rows.some((r) => r.note.includes('修订提案'))).toBe(true) // 修订链保留
      expect(rows.filter((r) => r.role === 'snapshot').length).toBeLessThanOrEqual(4) // 最新 3 + pinned
      expect(rows.some((r) => r.content === '快照3')).toBe(false)
    } finally {
      server.close()
      db.close()
    }
  })
})
