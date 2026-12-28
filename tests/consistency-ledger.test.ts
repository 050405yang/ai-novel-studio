// P4 账本扩展：从 P1–P4 确定性分析结果显式入账（relation/arc/pledge/cognition/ladder）
// 纪律：只建被分析实际写入的类别；入账是显式动作（POST sync），幂等、只写账本不碰正文。
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { syncLedgerFromAnalysis, listLedgerEntries } from '../server/src/services/consistency/ledger'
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

function seedNovel(db: DatabaseSync): { novelId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '账本扩展测试书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const chapterIds: number[] = []
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  chapterIds.push(Number(ins.run(novelId, volumeId, '第1章', '炼气期之上是筑基期。筑基期之上是金丹期。炼气期难，筑基期难，金丹期更难。\n\n三日内他必须交出东西。三月初七，他到了青云山。').lastInsertRowid))
  chapterIds.push(Number(ins.run(novelId, volumeId, '第2章', '「你来晚了。」林昭说。\n\n「路上有事。」沈砚答。\n\n林昭与沈砚并肩而行。').lastInsertRowid))
  chapterIds.push(Number(ins.run(novelId, volumeId, '第3章', '沈砚冷笑：「你太天真了。」林昭咬牙：「你竟敢背叛我！」\n\n林昭恨得咬牙。沈砚夺走了灵脉。').lastInsertRowid))
  db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, ?, 'laid')").run(novelId, chapterIds[0], '青冥玉佩的来历 [plan:2][tier:核心]')
  const insChar = db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, ?, '{}', 'roster')")
  insChar.run(novelId, '林昭')
  insChar.run(novelId, '沈砚')
  return { novelId, chapterIds }
}

describe('P4 账本扩展（ledger_entry）', () => {
  it('syncLedgerFromAnalysis 把分析结果入账：relation/arc/pledge/cognition/ladder 各类有条目', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const r = syncLedgerFromAnalysis(db, novelId)
    expect(r.ok).toBe(true)
    const kinds = new Set(r.byKind.map((x) => x.kind))
    for (const k of ['relation', 'arc', 'pledge', 'cognition', 'ladder']) expect(kinds.has(k)).toBe(true)
  })

  it('入账幂等：重复 sync 不膨胀（同 key 覆盖更新）', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const a = syncLedgerFromAnalysis(db, novelId)
    const b = syncLedgerFromAnalysis(db, novelId)
    expect(b.total).toBe(a.total)
    const count = (db.prepare('SELECT COUNT(*) AS c FROM ledger_entry WHERE novel_id = ?').get(novelId) as { c: number }).c
    expect(count).toBe(a.total)
  })

  it('入账不碰正文：章节 content/updated_at 与同步前一致', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    syncLedgerFromAnalysis(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
  })

  it('listLedgerEntries 按 kind 过滤；kind 非法报错', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    syncLedgerFromAnalysis(db, novelId)
    const all = listLedgerEntries(db, novelId)
    expect(all.length).toBeGreaterThan(0)
    const relations = listLedgerEntries(db, novelId, 'relation')
    expect(relations.every((x) => x.kind === 'relation')).toBe(true)
    expect(relations.length).toBeGreaterThan(0)
  })

  it('API：POST /:novelId/consistency/ledger/sync → GET /:novelId/consistency/ledger?kind=relation；404/400', async () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    await withServer(db, async (base) => {
      const sync = await fetch(`${base}/api/novels/${novelId}/consistency/ledger/sync`, { method: 'POST' })
      expect(sync.status).toBe(200)
      const body = (await sync.json()) as any
      expect(body.ok).toBe(true)
      expect(body.total).toBeGreaterThan(0)

      const got = (await (await fetch(`${base}/api/novels/${novelId}/consistency/ledger?kind=relation`)).json()) as any
      expect(got.entries.length).toBeGreaterThan(0)
      expect(got.entries.every((e: any) => e.kind === 'relation')).toBe(true)

      expect((await fetch(`${base}/api/novels/99999/consistency/ledger`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/ledger?kind=bad`)).status).toBe(400)
      expect((await fetch(`${base}/api/novels/99999/consistency/ledger/sync`, { method: 'POST' })).status).toBe(404)
    })
  })
})
