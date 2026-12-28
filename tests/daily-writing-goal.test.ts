import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { once } from 'node:events'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import express from 'express'
import { applyMigrations } from '../server/src/db/migrate'
import { createAssetsRouter } from '../server/src/routes/assets'
import { registerChapterVersionRoutes } from '../server/src/routes/chapters/versions'
import { createNovelsRouter } from '../server/src/routes/novels'
import { createVolumesRouter } from '../server/src/routes/volumes'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { claimChapter } from '../server/src/services/chapterGeneration/state'
import { persistGeneratedChapter } from '../server/src/services/chapterGeneration/persistence'

let db: DatabaseSync
let server: Server
let base: string
let seq: number

// 整个路由、触发器与统计共用同一个本地日历。只在本用例的内存库替换时钟。
function day(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('invalid fixture day')
  db.exec(`DROP VIEW IF EXISTS writing_local_day;
    CREATE VIEW writing_local_day AS SELECT '${date}' AS today`)
}

// 使用表模拟墙上时钟。测试触发器只在合成库里把日期拨过午夜。
function midnightAfterWrite(table: 'writing_day' | 'writing_goal', event: 'INSERT' | 'UPDATE'): void {
  db.exec(`CREATE TABLE fixture_day(today TEXT NOT NULL);
    INSERT INTO fixture_day VALUES ('2028-02-28');
    DROP VIEW writing_local_day;
    CREATE VIEW writing_local_day AS SELECT today FROM fixture_day;
    CREATE TRIGGER fixture_midnight AFTER ${event} ON ${table}
    BEGIN UPDATE fixture_day SET today = '2028-02-29'; END`)
}

beforeEach(async () => {
  db = new DatabaseSync(':memory:', { timeout: 5000, enableForeignKeyConstraints: true })
  applyMigrations(db)
  db.exec(`INSERT INTO novel(id, title, inspiration) VALUES (1,'甲书','合成'), (2,'乙书','合成');
    INSERT INTO chapter(id, novel_id, title, content, word_count) VALUES
      (1,1,'一','',0), (2,1,'二','旧稿',2), (3,2,'一','',0)`)
  seq = 0
  day('2028-02-28')
  const router = createVolumesRouter(db)
  registerChapterVersionRoutes(router, db)
  const app = express()
  app.use(express.json(), router, createNovelsRouter(db), createAssetsRouter(db), apiErrorMiddleware)
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('listen')
  base = 'http://127.0.0.1:' + addr.port
})

afterEach(async () => {
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  db.close()
})

async function request(path: string, method = 'GET', body?: object, status = 200) {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const text = await res.text()
  expect(res.status, path + ' ' + text.slice(0, 240)).toBe(status)
  return JSON.parse(text)
}

const goal = (target: number | null, id = 1) => request('/' + id + '/daily-goal', 'PUT', { target })
const stats = async (id = 1) => (await request('/' + id + '/stats')).dailyGoal
const route = (chapter = 1, novel = 1) => '/' + novel + '/chapters/' + chapter
const edit = (from: string, to: string, human: number, chapter = 1, ai = 0, novel = 1) =>
  request(route(chapter, novel), 'PATCH', {
    expectedContent: from, content: to, humanWordsDelta: human, aiWordsDelta: ai, operationId: 'edit-' + ++seq
  })

describe('每日写作目标 · 独立合成书与受控本地日期', () => {
  it('保存中跨午夜时，计分和峰值仍同日，重放不换日，非编辑器写入没有遗留日期', async () => {
    await goal(4)
    midnightAfterWrite('writing_day', 'INSERT')
    const payload = { expectedContent: '', content: '春风入夜', humanWordsDelta: 4, operationId: 'midnight-save' }
    await request(route(), 'PATCH', payload)
    expect(db.prepare('SELECT day, target, words FROM writing_day').all())
      .toEqual([{ day: '2028-02-28', target: 4, words: 4 }])
    expect(db.prepare('SELECT day, words FROM writing_chapter_peak').all())
      .toEqual([{ day: '2028-02-28', words: 4 }])
    expect(db.prepare('SELECT * FROM writing_save_day').all()).toEqual([])
    expect(await stats()).toEqual({ date: '2028-02-29', target: 4, todayWords: 0, streak: 1 })
    expect((await request(route(), 'PATCH', payload)).replayed).toBe(true)
    await edit('春风入夜', '春风入夜又闻雨', 0, 1, 3)
    expect(db.prepare('SELECT day, words FROM writing_chapter_peak ORDER BY day').all())
      .toEqual([{ day: '2028-02-28', words: 4 }, { day: '2028-02-29', words: 7 }])
    expect((await stats()).todayWords).toBe(0)
  })

  it('调目标过程中跨午夜时只重算同一天，并返回该天一致的状态', async () => {
    await goal(4)
    await edit('', '春风入夜', 4)
    midnightAfterWrite('writing_goal', 'UPDATE')
    expect(await goal(5)).toEqual({ date: '2028-02-28', target: 5, todayWords: 4, streak: 0 })
    expect(db.prepare('SELECT day, target, words FROM writing_day').all())
      .toEqual([{ day: '2028-02-28', target: 5, words: 4 }])
    expect(await stats()).toEqual({ date: '2028-02-29', target: 5, todayWords: 0, streak: 0 })
  })

  it('默认停记，按书独立，旧稿不补记，汉字以外的变化不算增长', async () => {
    await edit('', '旧时雨', 3)
    expect(await stats()).toMatchObject({ target: null, todayWords: 0, streak: 0 })
    await goal(3)
    await edit('旧时雨', '旧时雨ABC？！123', 5)
    await edit('', '另一本', 3, 3, 0, 2)
    expect(await stats()).toEqual({ date: '2028-02-28', target: 3, todayWords: 0, streak: 0 })
    expect((await stats(2)).target).toBeNull()
    await edit('旧时雨ABC？！123', '旧时雨又来', 2)
    expect((await stats()).todayWords).toBe(2)
  })

  it('等长改稿不加，删后重写只记超过同章当日最高的部分，多章相加', async () => {
    await goal(7)
    await edit('', '春风入夜。', 4)
    await edit('春风入夜。', '春风吹雨。', 2)
    await edit('春风吹雨。', '春风', 0)
    await edit('春风', '春风归来', 2)
    expect((await stats()).todayWords).toBe(4)
    await edit('春风归来', '春风归来时分', 4)
    await edit('旧稿', '旧稿新', 1, 2)
    expect(await stats()).toMatchObject({ todayWords: 7, streak: 1 })
    db.exec('DELETE FROM chapter WHERE id=1')
    expect((await stats()).todayWords).toBe(7)
  })

  it('AI 与无来源的整章写入只抬高基线，混合保存按人工插入和实际增长中较小者计', async () => {
    await goal(4)
    await edit('', '春风入夜', 0, 1, 4)
    await edit('春风入夜', '春风入夜忽闻笛', 1, 1, 2)
    expect((await stats()).todayWords).toBe(1)
    // 走生产生成落库入口，只用合成的模型结果。先长后短，两笔都绕开编辑器。
    const long = claimChapter(db, 1, 1, '春风入夜忽闻笛')
    expect(persistGeneratedChapter(db, long, { content: '一二三四五六七八九十', aborted: false }))
      .toEqual({ persisted: true, wordCount: 10 })
    const short = claimChapter(db, 1, 1, '一二三四五六七八九十')
    expect(persistGeneratedChapter(db, short, { content: '一二', title: '新标题', aborted: false }))
      .toEqual({ persisted: true, wordCount: 2 })
    expect((await stats()).todayWords).toBe(1)
    expect(db.prepare('SELECT words FROM writing_chapter_peak WHERE chapter_id=1').get()).toEqual({ words: 10 })
    await edit('一二', '一二三四五六七八九十', 8)
    expect((await stats()).todayWords).toBe(1)
    await edit('一二三四五六七八九十', '一二三四五六七八九十甲', 7)
    expect((await stats()).todayWords).toBe(2)
  })

  it('未覆盖正文的生成候选不会抬高峰值，也不影响下一笔人工保存', async () => {
    await goal(3)
    const pending = claimChapter(db, 1, 1, '')
    await edit('', '春风', 2)
    const result = persistGeneratedChapter(db, pending, { content: '春风入夜花千树', aborted: false })
    expect(result.persisted).toBe(false)
    expect(result.candidateVersionId).toBeGreaterThan(0)
    expect(db.prepare('SELECT words FROM writing_chapter_peak WHERE chapter_id=1').get()).toEqual({ words: 2 })
    await edit('春风', '春风来', 1)
    expect(await stats()).toMatchObject({ todayWords: 3, streak: 1 })
  })

  it('导入和转工作书均不加，首次缩短再补回也不算新增', async () => {
    const { id } = await request('/import/book', 'POST', { title: '导入合成书', chapters: [{ content: '春风入夜。' }] }, 201)
    await request('/import/book/' + id + '/convert', 'POST', { steps: ['activate'] })
    const ch = db.prepare('SELECT id FROM chapter WHERE novel_id=?').get(id) as { id: number }
    await goal(1, id)
    await edit('春风入夜。', '春风', 0, ch.id, 0, id)
    await edit('春风', '春风吹雨', 2, ch.id, 0, id)
    expect((await stats(id)).todayWords).toBe(0)
    await edit('春风吹雨', '春风吹雨来', 1, ch.id, 0, id)
    expect((await stats(id)).todayWords).toBe(1)
  })

  it('还原更长旧版、重放、还原短版后补回均不新增，即便来源累计增加', async () => {
    await edit('', '春风入夜', 4)
    const long = (await request(route() + '/versions', 'POST', {}, 201)).versionId
    await edit('春风入夜', '春', 0)
    const short = (await request(route() + '/versions', 'POST', {}, 201)).versionId
    await goal(2)
    const restore = (id: number, expectedContent: string) => request(route() + '/versions/' + id + '/restore', 'POST',
      { expectedContent, operationId: 'restore-' + id })
    await restore(long, '春')
    expect((await restore(long, '春')).replayed).toBe(true)
    await restore(short, '春风入夜')
    await edit('春', '春风吹雨', 3)
    expect((await stats()).todayWords).toBe(0)
  })

  it('同日和隔日重试不重复，冲突或复用编号不动进度，跨日按当前存量重置基线', async () => {
    await goal(2)
    const body = { operationId: 'once', expectedContent: '', content: '春风入夜', humanWordsDelta: 4 }
    await request(route(), 'PATCH', body)
    expect((await request(route(), 'PATCH', body)).replayed).toBe(true)
    await request(route(), 'PATCH', { ...body, content: '另一次写入' }, 409)
    await request(route(), 'PATCH', { ...body, operationId: 'conflict', content: '过时的写入' }, 409)
    await edit('春风入夜', '春', 0)
    expect((await stats()).todayWords).toBe(4)
    day('2028-02-29')
    expect((await request(route(), 'PATCH', body)).replayed).toBe(true)
    expect(await stats()).toMatchObject({ todayWords: 0, streak: 1 })
    await edit('春', '春风来', 2)
    expect(await stats()).toMatchObject({ todayWords: 2, streak: 2 })
  })

  it('回执落库失败整笔回滚，原操作可重试且不残留最高值', async () => {
    await goal(2)
    db.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON chapter_save_receipt
      WHEN NEW.operation_id='retry' BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`)
    const body = { operationId: 'retry', expectedContent: '', content: '春风', humanWordsDelta: 2 }
    await request(route(), 'PATCH', body, 500)
    expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('')
    expect((await stats()).todayWords).toBe(0)
    db.exec('DROP TRIGGER fail_receipt')
    await request(route(), 'PATCH', body)
    expect((await stats()).todayWords).toBe(2)
  })

  it('关闭停记，同日重开保留进度、峰值和关闭期间留下的存量，缺日中断', async () => {
    await goal(3)
    await edit('', '春风入夜', 4)
    await goal(null)
    await edit('春风入夜', '春', 0)
    await goal(3)
    await edit('春', '春风吹雨', 3)
    expect((await stats()).todayWords).toBe(4)
    await goal(null)
    await edit('春风吹雨', '春风吹雨到江南', 3)
    await goal(3)
    await edit('春风吹雨到江南', '春风吹雨到江南岸', 1)
    expect((await stats()).todayWords).toBe(5)
    await goal(null)
    day('2028-02-29')
    await edit('春风吹雨到江南岸', '春风吹雨到江南岸边', 1)
    day('2028-03-01')
    await goal(1)
    expect(await stats()).toMatchObject({ todayWords: 0, streak: 0 })
  })

  it('当日调目标即时重算，历史冻结，跨闰日和月底，今天未达标算到昨天', async () => {
    await goal(2)
    await edit('', '春风', 2)
    await goal(3)
    expect((await stats()).streak).toBe(0)
    await goal(2)
    expect((await stats()).streak).toBe(1)
    day('2028-02-29')
    await goal(4)
    await edit('春风', '春风吹雨来', 3)
    expect((await stats()).streak).toBe(1)
    await goal(3)
    expect((await stats()).streak).toBe(2)
    day('2028-03-01')
    expect(await stats()).toEqual({ date: '2028-03-01', target: 3, todayWords: 0, streak: 2 })
    day('2028-03-02')
    expect((await stats()).streak).toBe(0)
  })

  it.each([0, -1, 1.1, '100', true, undefined, Number.MAX_SAFE_INTEGER + 1])('拒绝无效目标 %s', async target => {
    await request('/1/daily-goal', 'PUT', { target }, 400)
    expect((await stats()).target).toBeNull()
  })
  it('拒绝不存在的书', async () => {
    await request('/999/daily-goal', 'PUT', { target: 1 }, 404)
  })
})
