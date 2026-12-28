// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useChapterArtifacts } from '../client/src/pages/chapter/hooks/useChapterArtifacts'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Router } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { registerChapterVersionRoutes } from '../server/src/routes/chapters/versions'
import { createNovelsRouter } from '../server/src/routes/novels'
import type { NovelStats, VersionDiffInfo } from '../shared/src/types'
import { StatsPage } from '../client/src/pages/StatsPage'
import { VersionHistoryPanel } from '../client/src/pages/chapter/VersionHistoryPanel'
import type { ChapterVersion } from '../client/src/pages/chapter/types'

const bridge = vi.hoisted(() => ({
  versions: vi.fn(),
  createVersion: vi.fn(),
  chapterVersionRestore: vi.fn(),
  chapterVersionDiff: vi.fn(),
  chapterVersionDetail: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: bridge }))
vi.mock('../server/src/services/settle/stage', () => ({ advanceStageSafely: vi.fn() }))
vi.mock('../server/src/services/settle/settleRunner', () => ({ maybeAutoSettle: vi.fn() }))

let db: DatabaseSync
type Callback = (req: unknown, res: unknown, next: (err: unknown) => never) => void
const registry = new Map<string, Callback>()
function invoke<T>(path: string, body: object = {}, novelId = 1, chapterId = 1, versionId = 1): T {
  const params = { novelId: String(novelId), chapterId: String(chapterId), versionId: String(versionId) }
  const res = { code: 200, status(n: number){ this.code = n; return this }, json: vi.fn() }
  registry.get(path)!({ params, body, query: {} }, res, err => { throw err })
  expect(res.code).toBeLessThan(300)
  return res.json.mock.calls[0][0]
}

const list = (novel = 1, chapter = 1) => invoke<{versions: ChapterVersion[]}>('get', {}, novel, chapter)
const create = (body: object) => invoke<{versionId: number}>('post', body)
const restore = (version: number, expectedContent: string, operationId: string) =>
  invoke<{ content: string; replayed?: boolean }>('post/:versionId/restore', { expectedContent, operationId }, 1,1,version)
const replace = (text: string, ai: number, human: number) =>
  db.prepare('UPDATE chapter SET content=?,word_count=?,ai_words=?,human_words=? WHERE id=1').run(text, text.length, ai, human)
const current = () => db.prepare('SELECT content,ai_words,human_words FROM chapter WHERE id=1').get()

beforeEach(() => {
  vi.clearAllMocks()
  db = new DatabaseSync(':memory:', {enableForeignKeyConstraints: true})
  applyMigrations(db)
  db.exec(`
    INSERT INTO novel (id,title,inspiration) VALUES (1,'第一本','月明'),(2,'第二本','星稀');
    INSERT INTO chapter (id,novel_id,title,content,word_count,ai_words,human_words)
      VALUES (1,1,'初见','月上树梢',4,6,4),(2,1,'故人','',0,999,777),(3,2,'别书章','暗号勿带入',5,100,100);
  `)
  const route = (method: string) => (path: string, ...handlers: Callback[]) =>
    registry.set(method + path.slice('/:novelId/chapters/:chapterId/versions'.length), handlers.at(-1)!)
  registerChapterVersionRoutes({get:route('get'), patch:route('patch'), post:route('post')} as unknown as Router, db)
  bridge.versions.mockImplementation(async (n, c) => list(n,c))
  bridge.createVersion.mockImplementation(async (n,c,note) => invoke('post', {note}, n,c))
  bridge.chapterVersionRestore.mockImplementation(async (n,c,v,body) => invoke('post/:versionId/restore',body,n,c,v))
  bridge.chapterVersionDiff.mockImplementation(async (n,c,v) => invoke('get/:versionId/diff',{},n,c,v))
  bridge.chapterVersionDetail.mockImplementation(async (n,c,v) => invoke('get/:versionId',{},n,c,v))
})
afterEach(() => { cleanup(); db.close() })

function statsCard(id = 1) {
  const handler = createNovelsRouter(db).stack.find(s => s.route?.path === '/:id/stats')?.route?.stack[0].handle
  const json = vi.fn()
  if (!handler) throw Error('未找到统计接口')
  handler({ params: { id: String(id) } } as never, { json } as never, (e: unknown) => { throw e })
  const stats: NovelStats = json.mock.calls[0][0]
  const cache = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  cache.setQueryData(['novel-stats', id], stats)
  const container = document.createElement('div')
  container.innerHTML = renderToStaticMarkup(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={['/' + id]}>
      <Routes><Route path="/:novelId" element={<StatsPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>)
  cache.clear()
  const card = container.querySelectorAll('.stat-card')[1]
  return {total: stats.total, value: card.querySelector('.stat-value')?.textContent, text: card.textContent}
}

function history(versions: ChapterVersion[], versionDiff: VersionDiffInfo | null = null) {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(<VersionHistoryPanel
    versions={versions} versionDiff={versionDiff} busy={false} streaming={false}
    actions={{ view: vi.fn(), diff: vi.fn(), restore: vi.fn() }} onClose={vi.fn()}
  />)
  return root.textContent!
}

describe('作者视角：历史、恢复、撤回、重试及来源统计', () => {
  it('用手动快照回到混写稿，再恢复前稿，统计按章节累计编辑量切换且不夹带另一本书或空章', () => {
    const start = statsCard()
    expect(start).toMatchObject({value:'60%', total:{aiWords:6,humanWords:4,words:4,written:1,unrecordedChapters:0}})
    expect(statsCard(2)).toMatchObject({value:'50%',total:{aiWords:100,humanWords:100,written:1}})
    const original = create({note:'手动快照'}).versionId
    replace('故人来访',0,11)
    const rewrite = statsCard()
    expect(rewrite).toMatchObject({value:'0%',total:{aiWords:0,humanWords:11}})
    expect(restore(original,'故人来访','恢复混写')).toMatchObject({content:'月上树梢'})
    expect(statsCard()).toEqual(start)
    const rows = list().versions
    expect(rows).toHaveLength(2)
    const panel = history(rows)
    expect(panel).toMatch(/手动快照.*月上树梢/)
    expect(panel).toMatch(/恢复前快照.*故人来访/)
    expect(panel).not.toContain('暗号勿带入')
    const before = rows.find(v => v.note === '恢复前快照')!
    expect(restore(before.id,'月上树梢','撤销恢复')).toMatchObject({content:'故人来访'})
    expect(statsCard()).toEqual(rewrite)
    expect(restore(original,'故人来访','恢复混写')).toMatchObject({content:'故人来访',replayed:true})
    expect(list().versions).toHaveLength(3)
    expect(statsCard()).toEqual(rewrite)
  })
  it('来源未记录的外稿可以回退，候选、选定和置顶标记与预览一致', () => {
    const start = statsCard()
    const v = create({note:'外来片段',content:'远帆入暮',role:'candidate'}).versionId
    expect(history(list().versions)).toMatch(/草稿.*外来片段.*远帆入暮/)
    invoke('patch/:versionId', {role:'selected',pinned:true}, 1,1,v)
    expect(history(list().versions)).toMatch(/选定稿.*置顶.*外来片段.*远帆入暮/)
    restore(v,'月上树梢','恢复外稿')
    expect(statsCard()).toMatchObject({total:{aiWords:0,humanWords:0,unrecordedChapters:1,written:1}})
    expect(statsCard().text).toContain('来源未记录')
    expect(statsCard().text).not.toContain('%')
    restore(list().versions.find(row => row.note === '恢复前快照')!.id,'远帆入暮','撤销外稿')
    expect(statsCard()).toEqual(start)
  })
})

function inEditor(initialText: string) {
  let input = initialText
  const savedContentRef = {current: input}
  const dirtyRef = {current: false}
  const notify = vi.fn(), error = vi.fn(), invalidate = vi.fn(async () => {})
  const markConflict = vi.fn()
  const confirm = vi.fn(({action}: {action: () => void}) => action())
  let pending = Promise.resolve()
  const withBusy = (_key: string, fn: () => Promise<void> | void) => {
    pending = Promise.resolve(fn())
    return pending
  }
  const {result, rerender} = renderHook(({novelId, selectedChapter}) => useChapterArtifacts({
    novelId, selectedChapter, withBusy, confirmFn: confirm, invalidate,
    notify, markConflict, savedContentRef, dirtyRef,
    readContent: () => input, setContent: next => { input = next },
    saveContent: async () => {}, onActionError:error
  }), {initialProps: {novelId:1, selectedChapter:1}})
  const run = async (action: () => void) => act(async () => { action(); await pending })
  return {
    notify, error, markConflict, invalidate, result, confirm, rerender,
    input: () => input, preview: () => history(result.current.versions!, result.current.versionDiff),
    list: () => act(async () => { await result.current.loadVersions() }),
    snapshot: () => act(async () => { await result.current.snapshotNow() }),
    view: (v: ChapterVersion) => run(() => result.current.versionActions.view(v)),
    diff: (v: ChapterVersion) => run(() => result.current.versionActions.diff(v)),
    restore: (v: ChapterVersion) => run(() => result.current.versionActions.restore(v))
  }
}

describe('开着历史面板从作者界面恢复', () => {
  it('点击手动快照可查预览与详情，恢复后不必关闭重开就能撤回并看到新统计', async () => {
    await inEditor('月上树梢').snapshot()
    replace('故人来访',0,11)
    const ui = inEditor('故人来访')
    await ui.list()
    const v = ui.result.current.versions![0]
    await ui.view(v)
    expect(ui.result.current.resourceDetail).toMatchObject({body:'月上树梢'})
    await ui.diff(v)
    expect(ui.preview()).toContain('vs 当前')
    await ui.restore(v)
    expect(ui.input()).toBe('月上树梢')
    expect(ui.markConflict).not.toHaveBeenCalled()
    expect(ui.error).not.toHaveBeenCalled()
    expect(current()).toMatchObject({content:'月上树梢',ai_words:6,human_words:4})
    expect(statsCard().value).toBe('60%')
    expect(history(list().versions)).toMatch(/恢复前快照.*故人来访/)
    expect(ui.preview()).toMatch(/恢复前快照.*故人来访/)
    expect(ui.preview()).not.toContain('vs 当前')
    const undo = ui.result.current.versions!.find(row => row.note === '恢复前快照')!
    await ui.restore(undo)
    expect(ui.input()).toBe('故人来访')
    expect(statsCard().value).toBe('0%')
    expect(ui.result.current.versions).toHaveLength(3)
  })
  it('原稿是排版空白时，恢复前确认和恢复后提示都不许诺不存在的前稿快照', async () => {
    create({note:'手动快照'})
    replace('　',0,0)
    const ui = inEditor('　')
    await ui.list()
    await ui.restore(ui.result.current.versions![0])
    expect(ui.input()).toBe('月上树梢')
    expect(list().versions).toHaveLength(1)
    expect(ui.notify.mock.calls.at(-1)![0]).not.toMatch(/已存为新版本|已保存快照/)
    expect(ui.confirm.mock.calls[0][0]).not.toMatchObject({message: expect.stringContaining('会先存入新版本')})
  })
  it.each(['versions','chapterVersionDiff','chapterVersionDetail','createVersion'] as const)('换书前的 %s 失败不可在新书误报', async (method) => {
    create({note:'手动快照'})
    const ui = inEditor('月上树梢')
    await ui.list()
    const v = ui.result.current.versions![0]
    let reject!: (error: Error) => void
    const gate = new Promise((_resolve, fail) => { reject = fail })
    bridge[method].mockReturnValueOnce(gate)
    const actions = ui.result.current
    let work: Promise<void> | undefined
    await act(async () => {
      if (method === 'versions') work = actions.loadVersions()
      if (method === 'createVersion') work = actions.snapshotNow()
      if (method === 'chapterVersionDiff') actions.versionActions.diff(v)
      if (method === 'chapterVersionDetail') actions.versionActions.view(v)
    })
    ui.rerender({novelId:2,selectedChapter:3})
    await act(async () => {
      reject(new Error('第一本书里的失效消息'))
      await work
    })
    expect(ui.error).not.toHaveBeenCalled()
  })
  it('已有历史、对比和全文在换章时清空，切回来也不会复现过期稿件', async () => {
    create({note:'测试稿'})
    const ui = inEditor('月上树梢')
    await ui.list()
    const v = ui.result.current.versions![0]
    await ui.diff(v)
    await ui.view(v)
    expect(ui.result.current.showVersions).toBe(true)
    expect(ui.result.current.resourceDetail?.body).toBe('月上树梢')
    for (const selectedChapter of [2,1]) {
      ui.rerender({novelId:1,selectedChapter})
      expect(ui.result.current.showVersions).toBe(false)
      expect(ui.result.current.versions).toBeNull()
      expect(ui.result.current.versionDiff).toBeNull()
      expect(ui.result.current.resourceDetail).toBeNull()
    }
  })
  it('同书切章保留左栏资源，切书时清空资源', async () => {
    const ui = inEditor('月上树梢')
    act(() => ui.result.current.setResourceDetail({title:'地名',body:'山城'}))
    ui.rerender({novelId:1,selectedChapter:2})
    expect(ui.result.current.resourceDetail?.body).toBe('山城')
    ui.rerender({novelId:2,selectedChapter:3})
    expect(ui.result.current.resourceDetail).toBeNull()
  })
  it('历史刷新失败也保留恢复成功的稿子，提示只需重新打开历史', async () => {
    create({note:'手动快照'})
    replace('晚风入怀',0,11)
    const ui = inEditor('晚风入怀')
    await ui.list()
    const v = ui.result.current.versions![0]
    await ui.diff(v)
    bridge.versions.mockRejectedValueOnce(new Error('历史暂不可读'))
    await ui.restore(v)
    expect(ui.input()).toBe('月上树梢')
    expect(ui.markConflict).not.toHaveBeenCalled()
    expect(ui.result.current.versionDiff).toBeNull()
    expect(ui.error).toHaveBeenCalledWith(expect.stringMatching(/已恢复.*重新打开版本历史/))
    await ui.list()
    expect(ui.preview()).toMatch(/恢复前快照.*晚风入怀/)
    expect(bridge.chapterVersionRestore).toHaveBeenCalledTimes(1)
  })
  it('作者关闭历史后迟到的版本列表不能再打开面板', async () => {
    create({note:'手动快照'})
    const ui = inEditor('月上树梢')
    await ui.list()
    const rows = list()
    let finish!: (rows: ReturnType<typeof list>) => void
    bridge.versions.mockReturnValueOnce(new Promise(resolve => {finish = resolve}))
    const pending = ui.result.current.loadVersions()
    act(() => ui.result.current.setShowVersions(false))
    await act(async () => { finish(rows); await pending })
    expect(ui.result.current.showVersions).toBe(false)
  })
  it('新请求失败仍然正常提示，原始错误不丢失', async () => {
    const ui = inEditor('月上树梢')
    bridge.versions.mockRejectedValueOnce(new Error('此章版本暂不可读'))
    await ui.list()
    expect(ui.error).toHaveBeenCalledWith('此章版本暂不可读')
    expect(ui.result.current.showVersions).toBe(false)
  })
  it('恢复完成后立即关闭面板，后台刷新失败也不弹出误报', async () => {
    create({ note:'手动快照' })
    replace('改写后', 0, 3)
    const ui = inEditor('改写后')
    await ui.list()
    let fail!: (error: Error) => void
    bridge.versions.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
    await ui.restore(ui.result.current.versions![0])
    expect(ui.input()).toBe('月上树梢')
    act(() => ui.result.current.setShowVersions(false))
    await act(async () => { fail(Error('旧面板刷新失败')) })
    expect(ui.error).not.toHaveBeenCalled()
    expect(ui.result.current.showVersions).toBe(false)
    await ui.list()
    expect(ui.preview()).toMatch(/恢复前快照.*改写后/)
  })
  it('版本详情迟到不能覆盖左栏新选的资源', async () => {
    create({ note:'手动快照' })
    const ui = inEditor('月上树梢')
    await ui.list()
    let done!: (value: unknown) => void
    bridge.chapterVersionDetail.mockReturnValueOnce(new Promise(resolve => {done = resolve}))
    act(() => ui.result.current.versionActions.view(ui.result.current.versions![0]))
    act(() => ui.result.current.setResourceDetail({title:'地点',body:'青山'}))
    await act(async () => { done({version:{content:'旧版本'}}) })
    expect(ui.result.current.resourceDetail?.body).toBe('青山')
  })
  it('恢复前发出的对比结果不能在恢复成功后重现', async () => {
    create({ note:'手动快照' })
    replace('改写后', 0, 3)
    const ui = inEditor('改写后')
    await ui.list()
    const v = ui.result.current.versions![0]
    let done!: (value: unknown) => void
    bridge.chapterVersionDiff.mockReturnValueOnce(new Promise(resolve => {done = resolve}))
    act(() => ui.result.current.versionActions.diff(v))
    await ui.restore(v)
    await act(async () => { done({versionId:v.id}) })
    expect(ui.result.current.versionDiff).toBeNull()
    expect(ui.input()).toBe('月上树梢')
  })
  it('保存快照期间关闭历史，仍保存成功且不弹回面板', async () => {
    const ui = inEditor('月上树梢')
    await ui.list()
    let done!: (value: unknown) => void
    bridge.createVersion.mockReturnValueOnce(new Promise(resolve => {done = resolve}))
    let pending!: Promise<void>
    await act(async () => { pending = ui.result.current.snapshotNow() })
    act(() => ui.result.current.setShowVersions(false))
    await act(async () => { done(create({note:'手动快照'})); await pending })
    expect(ui.result.current.showVersions).toBe(false)
    expect(ui.notify).toHaveBeenCalledWith('已创建版本快照')
    expect(list().versions).toHaveLength(1)
  })
})
