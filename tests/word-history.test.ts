import { DatabaseSync } from 'node:sqlite'
import type { Router } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { applyMigrations, getSchemaVersion, SCHEMA_VERSION } from '../server/src/db/migrate'
import { readVersionWords } from '../server/src/services/versionWords'
import { commitChapterSave } from '../server/src/services/chapterSave'
import { registerChapterVersionRoutes } from '../server/src/routes/chapters/versions'
import { persistGeneratedChapter, persistSnapshotVersion } from '../server/src/services/chapterGeneration/persistence'
import { generateChapterCandidates } from '../server/src/services/chapterGeneration/candidates'
import { acceptRevision, proposeRevision } from '../server/src/services/consistency/revision'
import { updateVersionMeta } from '../server/src/services/versionArchive'
import { advanceStageSafely } from '../server/src/services/settle/stage'
import { maybeAutoSettle } from '../server/src/services/settle/settleRunner'

vi.mock('../server/src/services/settle/stage', () => ({ advanceStageSafely: vi.fn() }))
vi.mock('../server/src/services/settle/settleRunner', () => ({ maybeAutoSettle: vi.fn() }))
vi.mock('../server/src/services/llm/routes', () => ({ getRouteConfig: () => ({ apiKeyEncrypted: true }) }))
vi.mock('../server/src/services/llm/caller', () => ({ callLlm: async () => ({ content: '模拟候选！' }) }))
vi.mock('../server/src/services/context/dynamic', () => ({ buildChapterWriteContext: () => ({ messages: [] }) }))
vi.mock('../server/src/services/chapterGeneration/postProcess', () => ({
  postProcessGeneratedContent: async (_db: unknown, _novel: number, _chapter: number, content: string) =>
    ({ content, degradedReasons: [] })
}))

let db: DatabaseSync
type Callback = (req: unknown, res: unknown, next: (err: unknown) => never) => void
const posts = new Map<string, Callback>()
const gets = new Map<string, Callback>()
const patches = new Map<string, Callback>()

beforeEach(() => {
  vi.clearAllMocks()
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  applyMigrations(db)
  db.exec(`
    INSERT INTO novel (id, title, inspiration) VALUES (1, '书', '灵感');
    INSERT INTO chapter (id, novel_id, title, content, word_count, ai_words, human_words)
      VALUES (1, 1, '章', '第一稿', 3, 2, 9), (2, 1, '第二章', '另一章', 3, 0, 3);
  `)
  // 调用真实路由的同步处理函数，避免监听端口或触发模型。
  const router = {
    get(path: string, ...handlers: Callback[]) { gets.set(path, handlers.at(-1)!) },
    patch(path: string, ...handlers: Callback[]) { patches.set(path, handlers.at(-1)!) },
    post(path: string, ...handlers: Callback[]) { posts.set(path, handlers.at(-1)!) }
  }
  registerChapterVersionRoutes(router as unknown as Router, db)
})

afterEach(() => {
  posts.clear()
  gets.clear()
  patches.clear()
  db.close()
})

function post(suffix: string, body: object, versionId = 1, chapterId = 1) {
  const response = {
    statusCode: 200,
    payload: {} as Record<string, unknown>,
    status(code: number) { this.statusCode = code; return this },
    json(payload: Record<string, unknown>) { this.payload = payload }
  }
  const params = { novelId: '1', chapterId: String(chapterId), versionId: String(versionId) }
  posts.get('/:novelId/chapters/:chapterId/versions' + suffix)!({ params, body }, response, err => { throw err })
  return response
}

function snapshot(input = {}) {
  const response = post('', input)
  expect(response.statusCode).toBe(201)
  return Number(response.payload.versionId)
}

function restore(version: number, expectedContent: string, operationId = '恢复', chapterId = 1) {
  return post('/:versionId/restore', { expectedContent, operationId }, version, chapterId)
}

function chapter() {
  return db.prepare('SELECT content, word_count, ai_words, human_words FROM chapter WHERE id=1').get()
}

function replace() {
  db.exec("UPDATE chapter SET content='后来稿件！', word_count=4, ai_words=0, human_words=4 WHERE id=1")
}

function versions() {
  return db.prepare('SELECT id, chapter_id, content, note, role FROM chapter_version ORDER BY id').all()
}

function receipts() {
  return db.prepare('SELECT chapter_id, operation_id, request_hash FROM chapter_save_receipt ORDER BY operation_id').all()
}

function generate(initialContent = '第一稿') {
  db.exec("UPDATE chapter SET status='generating', generation_token='固定标识' WHERE id=1")
  return persistGeneratedChapter(db, {
    id: 1, novelId: 1, previousStatus: 'written', generationToken: '固定标识', initialContent
  }, { content: '新章内容！', aborted: false, note: '非默认备注' })
}

describe('版本来源计数', () => {
  it('与当前正文一致的快照保存两种计数，不按总字数截断，恢复前快照也可原样还原', () => {
    const version = snapshot({ content: '第一稿', role: 'candidate', note: 'AI 生成' })
    updateVersionMeta(db, 1, 1, version, { role: 'selected', note: '用户已改名', pinned: true })
    replace()
    restore(version, '后来稿件！')
    expect(chapter()).toEqual({ content: '第一稿', word_count: 3, ai_words: 2, human_words: 9 })
    const previous = versions().at(-1)!
    expect(previous.note).toBe('恢复前快照')
    restore(Number(previous.id), '第一稿', '撤销恢复')
    expect(chapter()).toEqual({ content: '后来稿件！', word_count: 4, ai_words: 0, human_words: 4 })
  })

  it('来自编辑流程的快照也保留原稿计数，正文不匹配时不套用当前章计数', () => {
    const original = persistSnapshotVersion(db, 1, '第一稿', '改稿前快照')
    const unrelated = persistSnapshotVersion(db, 1, '其他草稿', '改稿前快照')
    replace()
    restore(original, '后来稿件！')
    expect(chapter()).toMatchObject({ ai_words: 2, human_words: 9 })
    restore(unrelated, '第一稿', '恢复外部稿')
    expect(chapter()).toMatchObject({ word_count: 4, ai_words: 0, human_words: 0 })
  })

  it('旧版没有来源记录、外部稿伪装角色与备注时均维持来源未知', () => {
    const old = db.prepare("INSERT INTO chapter_version (chapter_id, content, note) VALUES (1,'旧稿','AI 生成')").run()
    const draft = snapshot({ content: '外部稿', note: 'AI 生成', role: 'candidate', ai_words: 3, human_words: 9 })
    restore(Number(old.lastInsertRowid), '第一稿')
    expect(chapter()).toEqual({ content: '旧稿', word_count: 2, ai_words: 0, human_words: 0 })
    restore(draft, '旧稿', '恢复外部稿')
    expect(chapter()).toEqual({ content: '外部稿', word_count: 3, ai_words: 0, human_words: 0 })
    expect(receipts().some(row => String(row.operation_id).includes(':unknown:0:0'))).toBe(true)
  })

  it('真实整章生成与冲突转存的 AI 候选均记为全 AI，改名和改标签不影响计数', () => {
    expect(generate()).toMatchObject({ wordCount: 4, persisted: true })
    const generated = Number(versions().at(-1)!.id)
    replace()
    const conflict = generate('原稿已改')
    expect(conflict.persisted).toBe(false)
    expect(chapter()).toMatchObject({ content: '后来稿件！', ai_words: 0, human_words: 4 })
    for (const id of [generated, conflict.candidateVersionId!]) {
      updateVersionMeta(db, 1, 1, id, { note: '手动快照', role: 'snapshot' })
      restore(id, '后来稿件！', '恢复-' + id)
      expect(chapter()).toEqual({ content: '新章内容！', word_count: 4, ai_words: 4, human_words: 0 })
      replace()
    }
  })

  it('接受任意修订清空无依据的来源，接受前版本保留原稿计数', () => {
    const revision = proposeRevision(db, 1, 1, { content: '未知改稿', reason: '重写开头' })
    acceptRevision(db, 1, 1, revision.versionId)
    expect(chapter()).toEqual({ content: '未知改稿', word_count: 4, ai_words: 0, human_words: 0 })
    restore(Number(versions().at(-1)!.id), '未知改稿')
    expect(chapter()).toMatchObject({ content: '第一稿', ai_words: 2, human_words: 9 })
    restore(revision.versionId, '第一稿', '再用修订稿')
    expect(chapter()).toMatchObject({ content: '未知改稿', ai_words: 0, human_words: 0 })
  })

  it('多候选生成的版本明确记为 AI，候选创建期间保留原稿来源', async () => {
    const drafts = await generateChapterCandidates(db, 1, 1, { count: 2 })
    expect(drafts).toHaveLength(2)
    expect(chapter()).toMatchObject({ content: '第一稿', ai_words: 2, human_words: 9 })
    restore(drafts[1].versionId, '第一稿')
    expect(chapter()).toEqual({ content: '模拟候选！', word_count: 4, ai_words: 4, human_words: 0 })
  })

  it.each(['正文变化', '摘要错误', '计数变动', '来源重复'])('记录校验失败时降为未知，%s', kind => {
    const version = snapshot()
    if (kind === '正文变化') db.exec("UPDATE chapter_version SET content='他人稿件' WHERE chapter_id=1")
    if (kind === '摘要错误') db.exec("UPDATE chapter_save_receipt SET request_hash='无效'")
    if (kind === '计数变动') db.exec("UPDATE chapter_save_receipt SET operation_id=replace(operation_id, ':2:9', ':9:2')")
    if (kind === '来源重复') db.exec(`INSERT INTO chapter_save_receipt (chapter_id, operation_id, request_hash)
      SELECT chapter_id, operation_id || ':重复', request_hash FROM chapter_save_receipt`)
    replace()
    restore(version, '后来稿件！')
    expect(chapter()).toMatchObject({ ai_words: 0, human_words: 0 })
  })

  it('拒绝外部保存占用内部来源编号', () => {
    const version = snapshot()
    expect(() => restore(version, '第一稿', 'version-words:v1:9:generated:6:0')).toThrow('操作编号')
    expect(versions()).toHaveLength(1)
  })

  it('版本清理同步清除对应来源，仅保留其他版本及普通保存回执，删章时级联清理', () => {
    const first = snapshot()
    replace()
    restore(first, '后来稿件！')
    expect(receipts()).toHaveLength(3)
    post('/prune', { keepSnapshots: 1 })
    expect(receipts()).toHaveLength(2)
    expect(receipts().some(row => row.operation_id === '恢复')).toBe(true)
    expect(receipts().some(row => String(row.operation_id).startsWith('version-words:v1:' + first + ':'))).toBe(false)
    db.exec('DELETE FROM chapter WHERE id=1')
    expect(receipts()).toHaveLength(0)
  })

  it('来源写入失败时独立快照、生成事务均回滚，不遗留无来源版本', () => {
    db.exec(`CREATE TRIGGER reject_source BEFORE INSERT ON chapter_save_receipt
      BEGIN SELECT RAISE(ABORT, 'source failed'); END`)
    expect(() => snapshot()).toThrow('source failed')
    expect(() => generate()).toThrow('source failed')
    expect(chapter()).toEqual({ content: '第一稿', word_count: 3, ai_words: 2, human_words: 9 })
    expect(versions()).toHaveLength(0)
    expect(receipts()).toHaveLength(0)
    expect(maybeAutoSettle).not.toHaveBeenCalled()
  })

  it('来源清理失败时保留版本及其来源记录', () => {
    snapshot()
    snapshot()
    const previous = { versions: versions(), receipts: receipts() }
    db.exec(`CREATE TRIGGER reject_cleanup BEFORE DELETE ON chapter_save_receipt
      BEGIN SELECT RAISE(ABORT, 'cleanup failed'); END`)
    expect(() => post('/prune', { keepSnapshots: 1 })).toThrow('cleanup failed')
    expect({ versions: versions(), receipts: receipts() }).toEqual(previous)
  })

  it('清理前缀相近的版本不会删除第十版的来源，也不会影响其他章节', () => {
    for (let i = 0; i < 10; i++) snapshot()
    const other = persistSnapshotVersion(db, 2, '另一章', '第二章快照')
    post('/prune', { keepSnapshots: 1 })
    expect(versions().map(v => v.id)).toEqual([10, other])
    expect(receipts()).toHaveLength(2)
    replace()
    restore(10, '后来稿件！')
    expect(chapter()).toMatchObject({ ai_words: 2, human_words: 9 })
    expect(db.prepare('SELECT human_words FROM chapter WHERE id=2').get()?.human_words).toBe(3)
  })

  it('外层采纳事务回滚时嵌套保存点不提前提交快照和来源', () => {
    db.exec('BEGIN IMMEDIATE')
    persistSnapshotVersion(db, 1, '第一稿', '采纳前')
    expect(receipts()).toHaveLength(1)
    db.exec('ROLLBACK')
    expect(receipts()).toHaveLength(0)
    expect(versions()).toHaveLength(0)
  })
})

describe('恢复版本的回执与事务', () => {
  it('重放返回作者后续保存的正文和字数，且只推进一次阶段和结算', () => {
    const version = snapshot()
    replace()
    expect(restore(version, '后来稿件！').payload).toEqual({
      ok: true, replayed: false, currentContent: '第一稿', content: '第一稿', wordCount: 3
    })
    replace()
    const saved = { chapter: chapter(), versions: versions(), receipts: receipts() }
    const replay = restore(version, '后来稿件！')
    expect(advanceStageSafely).toHaveBeenCalledTimes(1)
    expect(maybeAutoSettle).toHaveBeenCalledTimes(1)
    expect(replay.payload).toEqual({
      ok: true, replayed: true, currentContent: '后来稿件！', content: '后来稿件！', wordCount: 4
    })
    expect({ chapter: chapter(), versions: versions(), receipts: receipts() }).toEqual(saved)
  })

  it('已提交的恢复即使来源版本已清理，也能读取回执，不再快照或结算', () => {
    const version = snapshot()
    replace()
    restore(version, '后来稿件！')
    expect(post('/prune', { keepSnapshots: 1 }).payload.deletedIds).toEqual([version])
    const saved = versions()
    expect(restore(version, '后来稿件！').payload).toMatchObject({ replayed: true, currentContent: '第一稿' })
    expect(versions()).toEqual(saved)
    expect(maybeAutoSettle).toHaveBeenCalledTimes(1)
  })

  it('恢复回执写入失败时，正文、计数和恢复前快照一并回滚，可以安全重试', () => {
    const version = snapshot()
    replace()
    const saved = { chapter: chapter(), versions: versions(), receipts: receipts() }
    db.exec(`CREATE TRIGGER reject_restore BEFORE INSERT ON chapter_save_receipt
      WHEN NEW.operation_id='恢复' BEGIN SELECT RAISE(ABORT, 'restore failed'); END`)
    expect(() => restore(version, '后来稿件！')).toThrow('restore failed')
    expect({ chapter: chapter(), versions: versions(), receipts: receipts() }).toEqual(saved)
    expect(maybeAutoSettle).not.toHaveBeenCalled()
    db.exec('DROP TRIGGER reject_restore')
    expect(restore(version, '后来稿件！').payload.replayed).toBe(false)
    expect(versions()).toHaveLength(2)
  })

  it('空版本、跨章和缺失版本仍给出原有 400/404，不留回执或快照', () => {
    const empty = snapshot({ content: ' ' })
    const saved = { chapter: chapter(), versions: versions(), receipts: receipts() }
    expect(restore(empty, '第一稿').statusCode).toBe(400)
    expect(restore(empty, '另一章', '恢复', 2).statusCode).toBe(404)
    expect(restore(999, '第一稿').statusCode).toBe(404)
    expect({ chapter: chapter(), versions: versions(), receipts: receipts() }).toEqual(saved)
    expect(maybeAutoSettle).not.toHaveBeenCalled()
  })

  it('过期正文和操作编号复用仍阻止第二次写入', () => {
    const version = snapshot()
    replace()
    expect(() => restore(version, '第一稿')).toThrow('正文已修改')
    expect(versions()).toHaveLength(1)
    restore(version, '后来稿件！')
    expect(() => restore(version, '第一稿')).toThrow('操作编号已用于其他保存请求')
    expect(versions()).toHaveLength(2)
    expect(maybeAutoSettle).toHaveBeenCalledTimes(1)
  })
})

describe('切书后版本历史只认当前书章', () => {
  function call(method: Map<string, Callback>, suffix: string, novelId: number, chapterId: number, versionId: number, body = {}) {
    const response = {
      statusCode: 200,
      payload: {} as Record<string, unknown>,
      status(code: number) { this.statusCode = code; return this },
      json(payload: Record<string, unknown>) { this.payload = payload }
    }
    const params = { novelId: String(novelId), chapterId: String(chapterId), versionId: String(versionId) }
    method.get('/:novelId/chapters/:chapterId/versions' + suffix)!({ params, body, query: {} }, response, err => { throw err })
    return response
  }

  beforeEach(() => {
    db.exec(`INSERT INTO novel (id, title, inspiration) VALUES (2, '另一本', '其他灵感');
      INSERT INTO chapter (id, novel_id, title, content, word_count, ai_words, human_words)
      VALUES (3, 2, '第三章', '别书正文', 4, 1, 3)`)
  })

  it.each(['/:versionId', '/:versionId/diff'])('查看 %s 时旧书章号不能带入新书，换章后也不展示其他章', suffix => {
    const version = snapshot({ content: '第一本的旧版' })
    const other = Number(call(posts, '', 2, 3, 1, { content: '另一本的旧版' }).payload.versionId)
    for (const [book, chapter, id] of [[2, 1, version], [1, 3, other], [1, 2, version], [1, 1, other]]) {
      const response = call(gets, suffix, book, chapter, id)
      expect(response.statusCode).toBe(404)
      expect(response.payload).toEqual({ error: 'version not found' })
    }
    expect(call(gets, '/:versionId', 2, 3, other).payload).toMatchObject({ version: {
      id: other, content: '另一本的旧版', createdAt: expect.any(String)
    } })
    expect(call(gets, '/:versionId/diff', 2, 3, other).payload).toMatchObject({
      versionId: other, added: 1, removed: 1, lines: expect.arrayContaining([
        { type: 'del', text: '另一本的旧版' }, { type: 'add', text: '别书正文' }
      ])
    })
  })

  it('版本列表、手动快照、置顶、选定和清理拒绝切书后残留的章号', () => {
    const version = snapshot({ role: 'candidate' })
    const other = Number(call(posts, '', 2, 3, 1, { role: 'candidate' }).payload.versionId)
    const saved = db.prepare('SELECT total_changes() AS count').get()
    for (const [book, chapter, id] of [[2, 1, version], [1, 3, other]]) {
      expect(call(gets, '', book, chapter, id).statusCode).toBe(404)
      expect(call(posts, '', book, chapter, id).statusCode).toBe(404)
      expect(call(patches, '/:versionId', book, chapter, id, { pinned: true, role: 'selected' }).statusCode).toBe(404)
      expect(call(posts, '/prune', book, chapter, id, { keepCandidates: 0 }).statusCode).toBe(404)
    }
    expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(saved)
    expect(call(gets, '', 1, 1, version).payload.versions).toEqual([expect.objectContaining({ id: version, pinned: false, role: 'candidate' })])
    expect(call(gets, '', 2, 3, other).payload.versions).toEqual([expect.objectContaining({ id: other, pinned: false, role: 'candidate' })])
    expect(receipts()).toHaveLength(2)
  })
})

describe('v42 旧库与交错保存', () => {
  function oldReceipt(operationId: string, versionId = 1) {
    const request = { kind: 'restore', versionId, expectedContent: '旧稿', operationId }
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex')
    db.prepare('INSERT INTO chapter_save_receipt(chapter_id,operation_id,request_hash) VALUES (1,?,?)').run(operationId, hash)
  }

  it('无回执且正文过期时，缺失版本、跨章和空版本仍优先按原契约报错', () => {
    const version = snapshot()
    const empty = snapshot({ content: ' ' })
    const saved = { chapter: chapter(), versions: versions(), receipts: receipts() }
    expect(restore(version, '过期', '新编号', 2).statusCode).toBe(404)
    expect(restore(9999, '过期').statusCode).toBe(404)
    expect(restore(empty, '过期').statusCode).toBe(400)
    expect(() => restore(version, '过期')).toThrow('正文已修改')
    expect({ chapter: chapter(), versions: versions(), receipts: receipts() }).toEqual(saved)
    expect(maybeAutoSettle).not.toHaveBeenCalled()
    expect(advanceStageSafely).not.toHaveBeenCalled()
  })

  it('同编号旧回执只允许原章重放，另一章独立校验并只结算一次', () => {
    const source = snapshot({ role: 'candidate' })
    const second = Number(post('', { content: '另一章原稿' }, 1, 2).payload.versionId)
    oldReceipt('旧操作', source)
    post('/prune', { keepCandidates: 0 })
    expect(versions().map(row => row.id)).toEqual([second])
    expect(restore(source, '旧稿', '旧操作').payload).toMatchObject({ replayed: true, content: '第一稿' })
    expect(restore(source, '旧稿', '旧操作', 2).statusCode).toBe(404)
    expect(() => restore(second, '旧稿', '旧操作', 2)).toThrow('正文已修改')
    expect(() => restore(second, '旧稿', '旧操作')).toThrow('操作编号已用于其他保存请求')
    expect(restore(second, '另一章', '旧操作', 2).payload.replayed).toBe(false)
    db.exec("UPDATE chapter SET content='乙新稿' WHERE id=2")
    const saved = db.prepare('SELECT total_changes() AS count').get()
    expect(restore(second, '另一章', '旧操作', 2).payload).toMatchObject({ replayed: true, content: '乙新稿' })
    expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(saved)
    expect(maybeAutoSettle).toHaveBeenCalledTimes(1)
    expect(advanceStageSafely).toHaveBeenCalledTimes(1)
  })

  it('旧库启动不改表，零计数缺少来源时不猜，单边为零仍恢复实际计数', () => {
    db.exec("INSERT INTO chapter_version(chapter_id,content,note) VALUES (1,'旧稿','AI 生成')")
    oldReceipt('旧操作')
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    const schema = () => db.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all()
    const before = { schema: schema(), receipts: receipts(), versions: versions() }
    applyMigrations(db)
    expect({ schema: schema(), receipts: receipts(), versions: versions() }).toEqual(before)
    expect(restore(1, '旧稿', '旧操作').payload).toMatchObject({ replayed: true, currentContent: '第一稿' })
    restore(1, '第一稿')
    expect(chapter()).toMatchObject({ content: '旧稿', ai_words: 0, human_words: 0 })
    expect(readVersionWords(db, 1, snapshot(), '旧稿')).toEqual({ source: 'unknown', ai: 0, human: 0 })
    for (const [ai, human] of [[0, 5], [5, 0]]) {
      db.prepare('UPDATE chapter SET ai_words=?, human_words=? WHERE id=1').run(ai, human)
      const id = snapshot()
      expect(readVersionWords(db, 1, id, '旧稿')).toEqual({ source: 'snapshot', ai, human })
      replace()
      restore(id, '后来稿件！', '单边-' + ai)
      expect(chapter()).toMatchObject({ content: '旧稿', ai_words: ai, human_words: human })
    }
  })

  it.each(['external', 'snapshot:2:9'])('旧编号与新前缀或完整编号冲突仍能分开读写，%s', suffix => {
    const operation = 'version-words:v1:1:' + suffix
    oldReceipt(operation)
    oldReceipt(operation + ':1')
    const saved = receipts()
    const version = snapshot()
    expect(readVersionWords(db, 1, version, '第一稿')).toEqual({ source: 'snapshot', ai: 2, human: 9 })
    replace()
    restore(version, '后来稿件！')
    expect(chapter()).toMatchObject({ content: '第一稿', ai_words: 2, human_words: 9 })
    expect(post('/prune', { keepSnapshots: 1 }).payload.deletedIds).toEqual([version])
    expect(receipts().filter(r => String(r.operation_id).startsWith('version-words:v1:1:'))).toEqual(saved)
    expect(restore(version, '旧稿', operation).payload).toMatchObject({ replayed: true, currentContent: '第一稿' })
    expect(() => restore(version, '别的请求', operation)).toThrow('操作编号')
  })

  it('原有操作编号落在保留前缀时，已提交可重放，未提交仍拒绝', () => {
    const operation = 'version-words:v1:1:old'
    oldReceipt(operation)
    const before = { versions: versions(), chapter: chapter(), receipts: receipts() }
    expect(restore(1, '旧稿', operation).payload).toMatchObject({ replayed: true, currentContent: '第一稿' })
    expect(() => restore(1, '第一稿', operation + ':new')).toThrow('操作编号')
    expect({ versions: versions(), chapter: chapter(), receipts: receipts() }).toEqual(before)
    expect(maybeAutoSettle).not.toHaveBeenCalled()
  })

  it('旧版本未保存来源时，清理也不能删除旧普通回执', () => {
    const operation = 'version-words:v1:1:generated:2:0'
    db.exec("INSERT INTO chapter_version(chapter_id,content,note) VALUES (1,'旧稿','旧快照')")
    oldReceipt(operation)
    const saved = receipts()
    snapshot()
    expect(post('/prune', { keepSnapshots: 1 }).payload.deletedIds).toEqual([1])
    expect(receipts().filter(r => r.operation_id === operation)).toEqual(saved)
  })

  it('恢复、撤销、人工编辑后旧回执交错重试，不重算、不覆盖、跨章独立', () => {
    const original = snapshot()
    replace()
    restore(original, '后来稿件！', 'A')
    const undo = Number(versions().at(-1)!.id)
    restore(undo, '第一稿', 'B')
    expect(chapter()).toEqual({ content: '后来稿件！', word_count: 4, ai_words: 0, human_words: 4 })
    const req = { expectedContent: '后来稿件！', operationId: 'C' }
    const write = vi.fn(() => db.exec("UPDATE chapter SET content='后来稿件新',word_count=5,human_words=5 WHERE id=1"))
    commitChapterSave(db, 1, 1, req, req, write)
    const other = persistSnapshotVersion(db, 2, '另一章原稿', '另章')
    restore(other, '另一章', 'A', 2)
    post('/prune', { keepSnapshots: 1 })
    const saved = { chapter: chapter(), versions: versions(), receipts: receipts() }
    expect(restore(undo, '第一稿', 'B').payload).toMatchObject({ replayed: true, currentContent: '后来稿件新' })
    expect(restore(original, '后来稿件！', 'A').payload).toMatchObject({ replayed: true, currentContent: '后来稿件新' })
    expect(commitChapterSave(db, 1, 1, req, req, write)).toMatchObject({ replayed: true })
    expect(write).toHaveBeenCalledTimes(1)
    expect({ chapter: chapter(), versions: versions(), receipts: receipts() }).toEqual(saved)
    expect(maybeAutoSettle).toHaveBeenCalledTimes(3)
    db.exec('DELETE FROM chapter WHERE id=1')
    expect(receipts().map(r => r.chapter_id)).toEqual([2, 2, 2])
    expect(versions().map(v => v.chapter_id)).toEqual([2, 2])
  })
})

describe('版本保留策略与事务边界', () => {
  // 在同一内存库写锁建立前插入另一位作者已完成的提交，精确复现两步之间的交错。
  function beforeLock(interleave: () => void) {
    const original = db.exec.bind(db)
    const spy = vi.spyOn(db, 'exec').mockImplementation(sql => {
      if (sql === 'BEGIN IMMEDIATE') {
        spy.mockRestore()
        interleave()
      }
      original(sql)
    })
  }

  it.each(['pinned=1', "role='selected'"])('获取写锁前已保护的版本和来源不可删除，%s', protection => {
    const id = snapshot()
    snapshot()
    beforeLock(() => db.prepare('UPDATE chapter_version SET ' + protection + ' WHERE id=?').run(id))
    expect(post('/prune', { keepSnapshots: 1 }).payload.deletedIds).toEqual([])
    expect(readVersionWords(db, 1, id, '第一稿')).toMatchObject({ source: 'snapshot', ai: 2, human: 9 })
  })

  it('旧选定稿保持选定，目标在写锁建立前被清理时返回未找到', () => {
    const id = snapshot()
    const latest = snapshot()
    const selected = snapshot({ role: 'selected' })
    beforeLock(() => {
      expect(post('/prune', { keepSnapshots: 1 }).payload.deletedIds).toEqual([id])
    })
    expect(() => updateVersionMeta(db, 1, 1, id, { role: 'selected' })).toThrow('version not found')
    expect(versions()).toMatchObject([{ id: latest, role: 'snapshot' }, { id: selected, role: 'selected' }])
  })

  it('编辑第 201 个旧版时返回该版的实际元数据和完整计数', () => {
    const id = snapshot()
    for (let i = 0; i < 200; i++) snapshot()
    expect(updateVersionMeta(db, 1, 1, id, { pinned: true, note: '保留' })).toMatchObject({
      version: { id, pinned: true, note: '保留' }, counts: { total: 201, pinned: 1 }
    })
  })

  it('清理快照时保留并发冲突产生的人工唯一副本，不视为全人工', () => {
    const id = snapshot({ note: '人工草稿：并发冲突保留', content: '未提交的本地改稿' })
    const ordinary = snapshot()
    snapshot()
    expect(post('/prune', { keepSnapshots: 1 }).payload.deletedIds).toEqual([ordinary])
    expect(receipts()).toHaveLength(2)
    restore(id, '第一稿')
    expect(chapter()).toMatchObject({ content: '未提交的本地改稿', ai_words: 0, human_words: 0 })
  })

  it('零候选限额仍保留选定、置顶和修订链，未删成功的版本不销毁来源', () => {
    const skipped = snapshot({ role: 'candidate' })
    const removed = snapshot({ role: 'candidate' })
    const pinned = snapshot({ role: 'candidate' })
    updateVersionMeta(db, 1, 1, pinned, { pinned: true })
    snapshot({ role: 'selected' })
    snapshot({ role: 'candidate', note: '修订提案：改开头' })
    snapshot({ role: 'candidate', note: '旧稿【已接受】' })
    db.exec(`CREATE TRIGGER skip_delete BEFORE DELETE ON chapter_version
      WHEN OLD.id=${skipped} BEGIN SELECT RAISE(IGNORE); END`)
    expect(post('/prune', { keepCandidates: 0 }).payload).toMatchObject({
      deleted: 1, deletedIds: [removed], kept: 5, counts: { total: 5, candidate: 4, selected: 1, pinned: 1 }
    })
    expect(readVersionWords(db, 1, skipped, '第一稿')).toMatchObject({ source: 'snapshot', ai: 2, human: 9 })
    expect(receipts()).toHaveLength(5)
  })
})
