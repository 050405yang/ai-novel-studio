import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { createPolishRouter } from '../server/src/routes/polish'
import { createReviewRouter } from '../server/src/routes/review'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { createProposal, adoptProposal, getProposalDiff } from '../server/src/services/consistency/proposals'
import { analyzeNovelDeslop } from '../server/src/services/consistency/novelDeslop'

const { mockPolish } = vi.hoisted(() => ({ mockPolish: vi.fn() }))
vi.mock('../server/src/services/polish/llmPolish', async (original) => ({
  ...await original<typeof import('../server/src/services/polish/llmPolish')>(),
  polishBatchWithLlm: mockPolish
}))

let db: DatabaseSync
let novel: number
let volume: number
let chapter: number
const phrase = '众人不禁倒吸一口凉气,他缓缓抬头。'
const original = '街上落着雪。' + phrase
function book(): number {
  return Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('虚构测试书','x')").run().lastInsertRowid)
}
function add(content: string, n: number, novelId = novel, volumeId = volume): number {
  return Number(db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, ?, '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, volumeId, '测试章' + n, content).lastInsertRowid)
}
const edit = (next: string) => db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run(next, chapter)
const read = () => db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapter)?.content
const sources = () => db.prepare('SELECT ai_words, human_words FROM chapter WHERE id = ?').get(chapter)
const existingSources = { ai_words: 3, human_words: 9 }
const versions = () => db.prepare('SELECT content FROM chapter_version WHERE chapter_id = ?').all(chapter)
const propose = () => createProposal(db, novel, { chapterId: chapter, quote: phrase, expectedContent: original })
beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  applyMigrations(db)
  seedIfEmpty(db)
  novel = book()
  volume = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '测试卷', 0)").run(novel).lastInsertRowid)
  chapter = add(original, 1)
  db.prepare('UPDATE chapter SET ai_words = ?, human_words = ? WHERE id = ?')
    .run(existingSources.ai_words, existingSources.human_words, chapter)
})
afterEach(() => { db.close(); mockPolish.mockReset() })

async function withApi(run: (request: (path: string, body?: object) => Promise<Response>) => Promise<void>) {
  const app = express()
  app.use(express.json())
  app.use('/novels', createConsistencyRouter(db), createPolishRouter(db), createReviewRouter(db))
  app.use(apiErrorMiddleware)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  try {
    await run((path, body) => fetch(`http://127.0.0.1:${port}/novels/${novel}/${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }))
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('去套话只允许本章唯一原文', () => {
  it('全书仅作参考，长篇第九章仍能拿到专属短句，重复或跨章句无法采纳', async () => {
    for (let n = 2; n <= 8; n++) add(original, n)
    const last = add('九号。' + phrase, 9)
    const foreign = book()
    const foreignVol = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '测试卷', 0)").run(foreign).lastInsertRowid)
    const other = add('异书。' + phrase, 1, foreign, foreignVol)
    const summary = analyzeNovelDeslop(db, novel)
    expect(summary.currentInstructions).toBeUndefined()
    await withApi(async (request) => {
      const path = 'consistency/deslop?chapterId='
      for (const bad of ['0', '-1', '1.5', '空', '9007199254740992']) expect((await request(path + bad)).status).toBe(400)
      expect((await request(path + other)).status).toBe(404)
      const queried = await request(path + last)
      expect(queried.status).toBe(200)
      const { currentInstructions, instructions } = await queried.json()
      expect(instructions).toEqual(summary.instructions)
      expect(currentInstructions.length).toBeLessThanOrEqual(18)
      expect(currentInstructions).toContainEqual(expect.objectContaining({ chapterId: last, quote: phrase }))
    })
    edit(phrase.repeat(2))
    const repeated = analyzeNovelDeslop(db, novel, { chapterId: chapter })
    expect(repeated.currentInstructions?.some((item) => !!item.quote)).toBe(false)
    expect(() => createProposal(db, novel, { chapterId: chapter, quote: phrase })).toThrow(/多处/)
    expect(() => createProposal(db, novel, { chapterId: other, quote: phrase })).toThrow(/不存在/)
  })

  it('过滤缺失、过长、空白、重叠原文与不匹配的旧底稿', async () => {
    await withApi(async (request) => {
      const path = `chapters/${chapter}/deslop/proposal`
      for (const quote of ['', '  ', '仅作示例', '重'.repeat(301)]) expect((await request(path, { quote })).status).toBe(400)
      expect((await request(path, { quote: phrase, expectedContent: phrase })).status).toBe(409)
    })
    edit('山山山')
    expect(() => createProposal(db, novel, { chapterId: chapter, quote: '山山', replacement: '岭' })).toThrow(/多处/)
    expect(db.prepare('SELECT COUNT(*) AS n FROM review_proposal').get()?.n).toBe(0)
  })

  it('采纳校验整章，保留引文但改动前文时也不能应用旧提案，旧无摘要提案保持兼容', () => {
    const { id, note } = propose()
    expect(note).toBe('')
    expect(getProposalDiff(db, novel, id).proposal.note).toBe('')
    expect(() => adoptProposal(db, novel, id, { chapterId: chapter + 1 })).toThrow(/章节不匹配/)
    expect(() => adoptProposal(db, novel, id, { expectedContent: '旧底稿' })).toThrow(/失效/)
    edit('天晴了。' + phrase)
    expect(() => adoptProposal(db, novel, id)).toThrow(/失效/)
    expect(versions()).toHaveLength(0)
    db.prepare("UPDATE review_proposal SET note = '' WHERE id = ?").run(id)
    const adopted = adoptProposal(db, novel, id)
    expect(read()).toBe(adopted.content)
    expect(versions()).toEqual([{ content: '天晴了。' + phrase }])
    expect(() => adoptProposal(db, novel, id)).toThrow(/已处置/)
    expect(versions()).toHaveLength(1)
  })

  it('旧提案的缺失、重复引文及清空风险一律拦截', () => {
    const { id } = propose()
    db.prepare("UPDATE review_proposal SET note = '', after_text = '' WHERE id = ?").run(id)
    edit('雪停了。')
    expect(() => adoptProposal(db, novel, id)).toThrow()
    edit(phrase.repeat(2))
    expect(() => adoptProposal(db, novel, id)).toThrow(/多处/)
    edit(phrase)
    expect(() => adoptProposal(db, novel, id)).toThrow(/清空/)
    expect(read()).toBe(phrase)
    expect(versions()).toHaveLength(0)
  })

  it('改稿后重新选中同一句不重算来源，新旧提案和处置结果均隐藏底稿摘要', async () => {
    await withApi(async (request) => {
      const readPublic = async (response: Response, status = 200) => {
        expect(response.status).toBe(status)
        const json = await response.json()
        expect(JSON.stringify(json)).not.toMatch(/review-base:sha256:|[a-f0-9]{64}/)
        return json
      }
      const create = async (expectedContent: string) => {
        const reply = await request(`chapters/${chapter}/deslop/proposal`, { quote: phrase, expectedContent })
        const { proposal } = await readPublic(reply, 201)
        expect(proposal.note).toBe('')
        return proposal.id
      }
      const path = 'review/proposals'
      const old = await create(original)
      expect(db.prepare('SELECT note FROM review_proposal WHERE id = ?').get(old)?.note).toMatch(/^review-base:sha256:[a-f0-9]{64}$/)
      const amended = '暮色四合。' + phrase + '门开了。'
      edit(amended)
      const selected = await create(amended)
      const duplicate = await create(amended)
      await readPublic(await request(path))
      const { proposal } = await readPublic(await request(`${path}/${selected}`))
      await readPublic(await request(`${path}/${old}/adopt`, {}), 409)
      expect(read()).toBe(amended)
      const rejected = await readPublic(await request(`${path}/${old}/reject`, { note: '保留旧稿' }))
      expect(rejected.proposal.note).toBe('保留旧稿')
      const applied = await readPublic(await request(`${path}/${selected}/adopt`, { expectedContent: amended }))
      expect(applied.proposal.note).toContain('已采纳')
      for (const id of [selected, duplicate]) await readPublic(await request(`${path}/${id}/adopt`, {}), 409)
      await readPublic(await request(path))
      expect(read()).toBe(amended.replace(phrase, proposal.afterText))
      expect(versions()).toEqual([{ content: amended }])
      expect(sources()).toEqual(existingSources)
    })
  })

  it('提案更新故障回滚正文和版本，故障解除后只允许采纳一次', async () => {
    await withApi(async (request) => {
      const response = await request(`chapters/${chapter}/deslop/proposal`, { quote: phrase, expectedContent: original })
      expect(response.status).toBe(201)
      const { proposal, diff } = await response.json()
      expect(diff.added).toBeGreaterThan(0)
      const path = `review/proposals/${proposal.id}/adopt`
      const input = { chapterId: chapter, expectedContent: original }
      expect((await request(path, { ...input, chapterId: 0 })).status).toBe(400)
      db.exec("CREATE TRIGGER interrupt_adopt BEFORE UPDATE ON review_proposal BEGIN SELECT RAISE(ABORT,'模拟中断'); END")
      expect(() => adoptProposal(db, novel, proposal.id)).toThrow(/模拟中断/)
      expect(getProposalDiff(db, novel, proposal.id).proposal.status).toBe('open')
      expect(read()).toBe(original)
      expect(versions()).toHaveLength(0)
      db.exec('DROP TRIGGER interrupt_adopt')
      const adopted = await request(path, input)
      expect(adopted.status).toBe(200)
      expect((await adopted.json()).content).toBe(read())
      expect((await request(path, input)).status).toBe(409)
      expect(versions()).toEqual([{ content: original }])
    })
  })
})

describe('润色回写', () => {
  it('模型明确保留原文时，预览与应用一致，绝不改用规则替换正文', async () => {
    mockPolish.mockResolvedValue({ content: original, degraded: false })
    await withApi(async (request) => {
      const path = `chapters/${chapter}/polish/`
      const body = { engine: 'llm', batches: ['expression'] }
      const preview = await (await request(path + 'preview', body)).json()
      expect(preview).toMatchObject({ after: original, degraded: false, changed: false })
      for (const guard of [{ expectedAfter: preview.after, expectedContent: original }, {}]) {
        const saved = await request(path + 'apply', { ...body, ...guard })
        expect(saved.status).toBe(200)
        expect(await saved.json()).toMatchObject({ content: original, degraded: false, changed: false })
      }
      expect(read()).toBe(original)
      expect(sources()).toEqual(existingSources)
      expect(versions()).toHaveLength(0)
    })
  })

  it.each(['rule', 'llm', 'fallback'])('润色 %s 只在实际整章模型改写时覆盖来源，重复提交不重新计数', async (mode) => {
    const rewritten = '暮色里落着碎雪。他收起伞，独自往河堤走去。'
    mockPolish.mockResolvedValue({ content: rewritten, degraded: mode === 'fallback' })
    await withApi(async (request) => {
      const path = `chapters/${chapter}/polish/`
      const options = { engine: mode === 'rule' ? 'rule' : 'llm', batches: ['expression', 'platform'] }
      const preview = await (await request(path + 'preview', options)).json()
      expect(preview.changed).toBe(true)
      if (mode === 'llm') expect(preview.after).toBe(rewritten)
      else expect(preview.after).not.toBe(rewritten)
      const body = { ...options, expectedContent: original, expectedAfter: preview.after }
      const response = await request(path + 'apply', body)
      expect(response.status).toBe(200)
      const saved = await response.json()
      const count = (preview.after.match(/[\u4e00-\u9fff]/g) ?? []).length
      expect(saved).toMatchObject({ changed: true, content: preview.after, wordCount: count })
      if (mode !== 'rule') expect(saved.degraded).toBe(mode === 'fallback')
      else expect(mockPolish).not.toHaveBeenCalled()
      expect((await request(path + 'apply', body)).status).toBe(409)
      expect(read()).toBe(preview.after)
      expect(db.prepare('SELECT word_count FROM chapter WHERE id = ?').get(chapter)?.word_count).toBe(count)
      expect(sources()).toEqual(mode === 'llm' ? { ai_words: count, human_words: 0 } : existingSources)
      expect(versions()).toEqual([{ content: original }])
    })
  })

  it('只提交已预览的目标结果，写入失败则快照随正文回滚', async () => {
    await withApi(async (request) => {
      const path = `chapters/${chapter}/polish/`
      const { before, after } = await (await request(path + 'preview', {})).json()
      expect(before).toBe(original)
      expect(after).not.toBe(before)
      const body = { expectedContent: before, expectedAfter: after }
      expect((await request(path + 'apply', { ...body, expectedAfter: '不是预览稿' })).status).toBe(409)
      db.exec("CREATE TRIGGER interrupt_polish BEFORE UPDATE ON chapter BEGIN SELECT RAISE(ABORT,'模拟中断'); END")
      expect((await request(path + 'apply', body)).status).toBeGreaterThanOrEqual(400)
      expect(versions()).toHaveLength(0)
      expect(read()).toBe(original)
      db.exec('DROP TRIGGER interrupt_polish')
      const saved = await request(path + 'apply', body)
      expect(saved.status).toBe(200)
      expect((await saved.json()).content).toBe(after)
      expect(read()).toBe(after)
      expect(versions()).toEqual([{ content: original }])
    })
  })

  it('模拟模型等待中有新稿，回执不能覆盖作者补写', async () => {
    mockPolish.mockImplementationOnce(async () => {
      await Promise.resolve()
      edit('作者补写。' + original)
      return { content: '模型改写。', degraded: false }
    })
    await withApi(async (request) => {
      const response = await request(`chapters/${chapter}/polish/apply`, {
        batches: ['expression'], engine: 'llm', expectedContent: original
      })
      expect(mockPolish).toHaveBeenCalledOnce()
      expect(response.status).toBe(409)
      expect(read()).toBe('作者补写。' + original)
      expect(versions()).toHaveLength(0)
    })
  })
})
