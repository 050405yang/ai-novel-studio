// 战役五（D174）：迁移 v39（publish_field 唯一键）/ 提示词资产 46→48 / 发布资料服务与路由 / 生成降级 / 平台检查 / 平台润色
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createPublishRouter } from '../server/src/routes/publish'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { adoptPublishField, generatePublishKit, getPublishKit, savePublishKit } from '../server/src/services/publish/publishKit'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}
function seedNovel(db: DatabaseSync, title = '雨夜守灯人'): number {
  const id = Number(db.prepare('INSERT INTO novel (title, inspiration) VALUES (?, ?)').run(title, '灯灭则人散').lastInsertRowid)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(id)
  db.prepare('UPDATE novel SET framing_json = ? WHERE id = ?').run(JSON.stringify({ genre: '都市悬疑', sellingPoint: '守灯人用记忆换灯光', summary: '雨夜小镇，守灯人每次点灯都要交出一段记忆。', first30Promise: '前三章揭开灯灭的代价' }), id)
  return id
}
function cleanChapter(): string {
  return Array.from({ length: 25 }, () => '他推开门，屋里没有灯。'.repeat(8)).join('\n\n')
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createPublishRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}`) } finally { server.close() }
}

describe('迁移 v39 与提示词资产', () => {
  it('publish_field 表存在且 novel_id+key 唯一；SCHEMA_VERSION=39', () => {
    const db = makeDb()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(39)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='publish_field'").get()).toBeTruthy()
    const cols = (db.prepare('PRAGMA table_info(publish_field)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['novel_id', 'key', 'value', 'status', 'source', 'updated_at']) expect(cols).toContain(c)
    const novelId = seedNovel(db)
    db.prepare("INSERT INTO publish_field (novel_id, key, value, status, source) VALUES (?, 'book_title', '甲', 'suggested', 'ai')").run(novelId)
    expect(() => db.prepare("INSERT INTO publish_field (novel_id, key, value, status, source) VALUES (?, 'book_title', '乙', 'suggested', 'ai')").run(novelId)).toThrow()
    db.close()
  })

  it('提示词资产 46→53：publish_blurb/platform_brief 存在且 ≥500 字；规划/审读/润色资产含 platformProfile 变量（战役六 +2、战役七 +3）', () => {
    const db = makeDb()
    const rows = db.prepare("SELECT task_type, template, variables_json FROM prompt_asset WHERE task_type NOT LIKE 'anti_ai_%' AND task_type NOT LIKE 'custom%'").all() as Array<{ task_type: string; template: string; variables_json: string }>
    // 战役六（D175）新增 review_fix / review_goal_freeze（→50）；战役七（D176）新增 opening_plan / golden_three_review / payoff_loop_review（→53，只增不删）；旧等值断言同步并登记 decision-log
    // 战役八（D177）：硬编码调用点任务提示词资产化 +31（task_*），53→84；战役九（D178）：新增 reader_perspective，84→85（只增不删）
    expect(rows.length).toBe(85)
    for (const key of ['publish_blurb', 'platform_brief']) {
      const row = rows.find((r) => r.task_type === key)
      expect(row, key).toBeTruthy()
      expect(row!.template.length).toBeGreaterThanOrEqual(500)
      expect(row!.variables_json.length).toBeGreaterThan(2)
    }
    const pb = rows.find((r) => r.task_type === 'publish_blurb')!
    expect(pb.template).toContain('titles')
    expect(pb.template).toContain('blurb')
    expect(pb.template).toContain('platform_fit')
    const brief = rows.find((r) => r.task_type === 'platform_brief')!
    for (const v of ['${profileName}', '${chapterMin}', '${chapterMax}', '${positioning}', '${ruleNotice}']) expect(brief.template).toContain(v)
    for (const t of ['sys_titles', 'sys_planning', 'sys_macro', 'review_full', 'review_dim_platform_readability', 'polish_platform']) {
      const row = rows.find((r) => r.task_type === t)
      expect(row, t).toBeTruthy()
      expect(row!.variables_json).toContain('platformProfile')
    }
    db.close()
  })
})

describe('发布资料服务（publish kit）', () => {
  it('缺省空白字段；保存 upsert 不重复；采纳 confirmed；未知字段/平台 400；缺值采纳 404', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const kit = getPublishKit(db, novelId)
    expect(kit.fields).toHaveLength(9)
    expect(kit.fields.every((f) => f.status === 'blank' && f.value === '')).toBe(true)
    expect(kit.platform).toBe('generic')
    expect(kit.ruleNotice).toContain('参考规则')
    savePublishKit(db, novelId, { fields: [{ key: 'book_title', value: '雨夜守灯人', status: 'suggested', source: 'ai' }] })
    savePublishKit(db, novelId, { fields: [{ key: 'book_title', value: '雨夜守灯人2', status: 'suggested', source: 'ai' }] })
    expect(Number((db.prepare("SELECT COUNT(*) AS c FROM publish_field WHERE novel_id = ? AND key = 'book_title'").get(novelId) as { c: number }).c)).toBe(1)
    const adopted = adoptPublishField(db, novelId, 'book_title', 'author')
    expect(adopted.status).toBe('confirmed')
    expect(adopted.source).toBe('author')
    expect(() => savePublishKit(db, novelId, { fields: [{ key: 'nope', value: 'x' }] })).toThrow(/未知发布字段/)
    expect(() => savePublishKit(db, novelId, { platform: 'nope' })).toThrow(/未知平台/)
    expect(() => adoptPublishField(db, novelId, 'blurb')).toThrow(/还没有可采纳/)
    const withPlatform = savePublishKit(db, novelId, { platform: 'fanqie' })
    expect(withPlatform.platform).toBe('fanqie')
    expect(withPlatform.fields.find((f) => f.key === 'platform')?.status).toBe('confirmed')
    db.close()
  })

  it('无模型密钥时生成降级为规则草稿（degraded=true / source=rule / status=suggested）', async () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const r = await generatePublishKit(db, novelId, 'fanqie')
    expect(r.generated.degraded).toBe(true)
    expect(r.generated.source).toBe('rule')
    expect(r.kit.platform).toBe('fanqie')
    const f = (k: string): { value: string; status: string; source: string } => r.kit.fields.find((x) => x.key === k)!
    expect(f('book_title').value).toBe('雨夜守灯人')
    expect(f('book_title').status).toBe('suggested')
    expect(f('book_title').source).toBe('rule')
    expect(f('protagonist_name').value).toBe('林默')
    expect(f('blurb').value.length).toBeGreaterThanOrEqual(50)
    expect(f('blurb').value.length).toBeLessThanOrEqual(500)
    expect(f('tags').value).toContain('都市悬疑')
    expect(f('logline').value.length).toBeGreaterThan(0)
    expect(f('platform_fit').value).toContain('参考')
    expect(r.generated.message).toContain('规则草稿')
    db.close()
  })
})

describe('发布资料路由（/publish-kit /publish-check /publish-polish）', () => {
  it('参数校验：非法 novelId 400、未知 novel 404、未知平台 400', async () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/abc/publish-kit`)).status).toBe(400)
      expect((await fetch(`${base}/api/novels/99999/publish-kit`)).status).toBe(404)
      const badPlatform = await fetch(`${base}/api/novels/${novelId}/publish-kit`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'nope' })
      })
      expect(badPlatform.status).toBe(400)
      const badCheck = await fetch(`${base}/api/novels/${novelId}/publish-check`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'nope' })
      })
      expect(badCheck.status).toBe(400)
      const badPolish = await fetch(`${base}/api/novels/${novelId}/publish-polish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'nope' })
      })
      expect(badPolish.status).toBe(400)
    })
    db.close()
  })

  it('GET/PUT/生成降级/检查：保存字段与平台、生成建议、fail 检出', async () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    db.prepare("INSERT INTO chapter (novel_id, title, content, status, word_count) VALUES (?, '第一章', ?, 'written', 1800)").run(novelId, cleanChapter())
    await withServer(db, async (base) => {
      const g0 = await fetch(`${base}/api/novels/${novelId}/publish-kit`)
      expect(g0.status).toBe(200)
      const k0 = await g0.json() as { fields: Array<{ key: string }>; platforms: unknown[]; ruleNotice: string }
      expect(k0.fields).toHaveLength(9)
      expect(k0.platforms).toHaveLength(5)
      expect(k0.ruleNotice).toContain('参考规则')
      // 生成（无模型 key → 规则草稿）
      const gen = await fetch(`${base}/api/novels/${novelId}/publish-kit/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'fanqie' })
      })
      expect(gen.status).toBe(200)
      const gj = await gen.json() as { generated: { degraded: boolean; source: string }; kit: { platform: string; fields: Array<{ key: string; status: string; value: string }> } }
      expect(gj.generated.degraded).toBe(true)
      expect(gj.generated.source).toBe('rule')
      expect(gj.kit.platform).toBe('fanqie')
      expect(gj.kit.fields.find((f) => f.key === 'blurb')?.status).toBe('suggested')
      // 采纳 book_title
      const adopt = await fetch(`${base}/api/novels/${novelId}/publish-kit/adopt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'book_title', source: 'author' })
      })
      expect(adopt.status).toBe(200)
      expect(((await adopt.json()) as { field: { status: string } }).field.status).toBe('confirmed')
      // 规则草稿检查：失败 0 提醒 0（blurb 被填充到区间；章节 1800 字短段）
      const c1 = await fetch(`${base}/api/novels/${novelId}/publish-check`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({})
      })
      expect(c1.status).toBe(200)
      const cj = await c1.json() as { ok: boolean; platform: string; results: Array<{ code: string; level: string }>; summary: { fail: number; warn: number; pass: number } }
      expect(cj.platform).toBe('fanqie')
      expect(cj.summary.fail).toBe(0)
      expect(cj.summary.warn).toBe(0)
      expect(cj.results.some((r) => r.code === 'CHAPTER_OK' && r.level === 'pass')).toBe(true)
      // 把简介改短 → 检查报 fail
      const put = await fetch(`${base}/api/novels/${novelId}/publish-kit`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: [{ key: 'blurb', value: '太短', source: 'author' }] })
      })
      expect(put.status).toBe(200)
      const c2 = await (await fetch(`${base}/api/novels/${novelId}/publish-check`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'fanqie' })
      })).json() as { results: Array<{ code: string; level: string }>; summary: { fail: number } }
      expect(c2.summary.fail).toBeGreaterThan(0)
      expect(c2.results.some((r) => r.code === 'BLURB_TOO_SHORT' && r.level === 'fail')).toBe(true)
    })
    db.close()
  })

  it('publish-polish：按 profile 确定性修复（引号/省略号/emoji/段距）写版本+写正文，再检剩余提醒；保真失败只报不改', async () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const dirty = '他说"好"...😀\n\n\n\n他推开门。'
    const chId = Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status, word_count) VALUES (?, '第一章', ?, 'written', 10)").run(novelId, dirty).lastInsertRowid)
    savePublishKit(db, novelId, { platform: 'fanqie' })
    savePublishKit(db, novelId, { fields: [
      { key: 'book_title', value: '雨夜守灯人', source: 'author' }, { key: 'blurb', value: '字'.repeat(60), source: 'author' },
      { key: 'protagonist_name', value: '林默', source: 'author' }, { key: 'tags', value: '悬疑，都市', source: 'author' }
    ] })
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/publish-polish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'fanqie' })
      })
      expect(res.status).toBe(200)
      const r = await res.json() as {
        applied: boolean; platform: string; content: string
        perChapter: Array<{ applied: boolean; after: string; versionId?: number; fidelity: { ok: boolean }; changes: Array<{ rule: string }> }>
        changes: Array<{ rule: string }>; remaining: Array<{ code: string; level: string }>
      }
      expect(r.platform).toBe('fanqie')
      expect(r.applied).toBe(true)
      expect(r.perChapter[0].applied).toBe(true)
      expect(r.perChapter[0].versionId).toBeGreaterThan(0)
      expect(r.perChapter[0].fidelity.ok).toBe(true)
      expect(r.perChapter[0].after).not.toContain('😀')
      expect(r.perChapter[0].after).not.toContain('"')
      expect(r.perChapter[0].after).not.toContain('...')
      expect(r.perChapter[0].after).toContain('“好”……')
      expect(r.content).toBe(r.perChapter[0].after)
      expect(r.changes.length).toBeGreaterThan(0)
      expect(r.remaining.some((x) => x.code === 'CHAPTER_WORDS_LOW' && x.level === 'warn')).toBe(true)
      const dbCh = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chId) as { content: string }
      expect(dbCh.content).toBe(r.perChapter[0].after)
      const ver = db.prepare('SELECT content FROM chapter_version WHERE chapter_id = ? ORDER BY id DESC LIMIT 1').get(chId) as { content: string }
      expect(ver.content).toBe(dirty)
      // 再次执行：无改动、不新增版本
      const again = await (await fetch(`${base}/api/novels/${novelId}/publish-polish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'fanqie' })
      })).json() as { applied: boolean; perChapter: Array<{ changed: boolean }> }
      expect(again.applied).toBe(false)
      expect(again.perChapter[0].changed).toBe(false)
      // 预览模式 apply=false 不写库
      const ch2 = Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status, word_count) VALUES (?, '第二章', ?, 'written', 4)").run(novelId, '他说"走"...').lastInsertRowid)
      const preview = await (await fetch(`${base}/api/novels/${novelId}/publish-polish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'fanqie', chapterIds: [ch2], apply: false })
      })).json() as { applied: boolean; perChapter: Array<{ changed: boolean; applied: boolean; after: string }> }
      expect(preview.applied).toBe(false)
      expect(preview.perChapter[0].changed).toBe(true)
      expect(preview.perChapter[0].applied).toBe(false)
      expect((db.prepare('SELECT content FROM chapter WHERE id = ?').get(ch2) as { content: string }).content).toBe('他说"走"...')
    })
    // 保真失败：专名含禁用字符 → 只报不改
    const novel2 = seedNovel(db, '保真测试')
    db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '★甲', 'roster', '')").run(novel2)
    const c2 = Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status, word_count) VALUES (?, '第一章', '★甲推开门。', 'written', 4)").run(novel2).lastInsertRowid)
    savePublishKit(db, novel2, { platform: 'fanqie' })
    await withServer(db, async (base) => {
      const r = await (await fetch(`${base}/api/novels/${novel2}/publish-polish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'fanqie' })
      })).json() as { applied: boolean; perChapter: Array<{ applied: boolean; after: string; fidelity: { ok: boolean; missingNames: string[] } }>; remaining: Array<{ code: string }> }
      expect(r.applied).toBe(false)
      expect(r.perChapter[0].applied).toBe(false)
      expect(r.perChapter[0].after).toBe('★甲推开门。')
      expect(r.perChapter[0].fidelity.ok).toBe(false)
      expect(r.perChapter[0].fidelity.missingNames).toContain('★甲')
      expect(r.remaining.some((x) => x.code === 'FIDELITY_FAILED')).toBe(true)
      expect((db.prepare('SELECT content FROM chapter WHERE id = ?').get(c2) as { content: string }).content).toBe('★甲推开门。')
    })
    db.close()
  })
})
