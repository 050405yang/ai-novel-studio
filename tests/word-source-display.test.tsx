// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { createNovelsRouter } from '../server/src/routes/novels'
import type { NovelStats } from '../shared/src/types'
import { StatsPage } from '../client/src/pages/StatsPage'
import { ChapterExecutionPage } from '../client/src/pages/ChapterExecutionPage'

const workspace = vi.hoisted(() => vi.fn())
vi.mock('../client/src/pages/chapter/hooks/useChapterWorkspace', () => ({ useChapterWorkspace: workspace }))
vi.mock('../client/src/pages/chapter/ResourcePanel', () => ({ ResourcePanel: () => null }))
vi.mock('../client/src/pages/chapter/EditorArea', () => ({ ChapterToolbar: () => null, EditorPane: () => null }))

// 直接调用 /stats 同步处理函数，静态渲染真实页面，不监听端口或加载远程数据。
type Chapter = [content: string, words: number, ai: number, human: number]
function aggregate(...chapters: Chapter[]): NovelStats {
  const db = new DatabaseSync(':memory:')
  try {
    applyMigrations(db)
    db.exec("INSERT INTO novel (id, title, inspiration, status) VALUES (1, '统计', '测试', 'draft')")
    db.exec("INSERT INTO novel (id, title, inspiration, status) VALUES (2, '另一本', '测试', 'draft')")
    db.exec("INSERT INTO chapter (novel_id, title, content) VALUES (2, '测试章', '其他书未记录的章节')")
    const insert = db.prepare("INSERT INTO chapter (novel_id, title, content, word_count, ai_words, human_words) VALUES (1, '测试章', ?, ?, ?, ?)")
    for (const chapter of chapters) insert.run(...chapter)
    const router = createNovelsRouter(db)
    const handler = router.stack.find(s => s.route?.path === '/:id/stats')?.route?.stack[0].handle
    const json = vi.fn()
    if (!handler) throw Error('缺少写作统计路由')
    handler({ params: { id: '1' } } as never, { json } as never, (e: unknown) => { throw e })
    return json.mock.calls[0][0]
  } finally { db.close() }
}

function sourceCard(stats: NovelStats) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  client.setQueryData(['novel-stats', 1], stats)
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/1']}>
        <Routes><Route path="/:novelId" element={<StatsPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  client.clear()
  const card = root.querySelectorAll('.stat-card')[1]
  return { text: card?.textContent ?? '', value: card?.querySelector('.stat-value')?.textContent }
}

describe('来源统计只解释有记录的编辑字数', () => {
  it('旧稿和外部稿不会被归为全人工，即使没有汉字也有正文', () => {
    const stats = aggregate(['旧稿', 2, 0, 0], ['Once…', 0, 0, 0])
    const { text: card } = sourceCard(stats)
    expect(card).toContain('来源未记录')
    expect(card).not.toContain('%')
    expect(stats.total).toMatchObject({ written: 2, unrecordedChapters: 2 })
  })
  it('编辑量可能超过正文，混合来源按有记录的两项之和计算，未记录章单列', () => {
    const stats = aggregate(['正文', 2, 6, 4], ['未知', 2, 0, 0], ['', 0, 0, 0])
    const { text: card, value } = sourceCard(stats)
    expect(value).toBe('60%')
    expect(card).toContain('AI 6 字')
    expect(card).toContain('人工 4 字')
    expect(card).toContain('1 章来源未记录')
    expect(card).toContain('合计')
    expect(stats.total).toMatchObject({ words: 4, aiWords: 6, humanWords: 4, written: 2, unrecordedChapters: 1 })
  })
  it('空章和只含排版空白的章不计未知，也不把删除前的累计量带进汇总', () => {
    const stats = aggregate(['', 0, 8, 0], ['　\n\t \ufeff\u2002\u00a0', 0, 0, 7])
    const { text: card } = sourceCard(stats)
    expect(card).toContain('暂无正文')
    expect(card).not.toMatch(/未记录|%/)
    expect(stats.total).toMatchObject({ written: 0, unrecordedChapters: 0, aiWords: 0, humanWords: 0 })
  })
  it('空书不混入其他书的未记录章，已有统计字段保持原意', () => {
    expect(aggregate().total).toMatchObject({ chapters: 0, written: 0, unrecordedChapters: 0, aiWords: 0, humanWords: 0 })
    expect(aggregate(['正文一', 100, 80, 20], ['', 0, 0, 0]).total)
      .toMatchObject({ chapters: 2, words: 100, aiWords: 80, humanWords: 20, written: 1, unrecordedChapters: 0 })
  })
  it.each([[1, 999, '<1%'], [999, 1, '>99%'], [0, 10, '0%'], [10, 0, '100%']] as const)(
    'AI %i、人工 %i 的比例不会把混写四舍五入成单一来源', (ai, human, expected) => {
      const { text, value } = sourceCard(aggregate(['一', 1, ai, human]))
      expect(value).toBe(expected)
      expect(text).not.toContain('未记录')
    }
  )
  it.each([
    ['旧稿', 2, 0, 0, '2 字 · 来源未记录'],
    ['Once…', 0, 0, 0, '0 字 · 来源未记录'],
    ['正文', 2, 6, 4, '2 字 · 已记录人工 4 字、AI 6 字'],
    ['　\n', 0, 5, 4, '0 字']
  ] as const)('状态栏和阅读视图按实际内容显示 %s', (content, hanCount, aiWords, humanWords, expected) => {
    workspace.mockReturnValue({
      content, hanCount, statsShow: { ai: aiWords, human: humanWords },
      id: 1, selectedChapter: 1, list: [{ id: 1 }], chapterIdx: 0, viewMode: 'read', focusMode: true,
      contentError: null, dirtyRef: { current: false }, savedContentRef: { current: content },
      fileOps: {}, session: {}, artifacts: {}, feedback: {}, selectionInfo: { text: '' }, ai: { drafts: [], running: null }
    })
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    const root = document.createElement('div')
    root.innerHTML = renderToStaticMarkup(
      <QueryClientProvider client={client}><MemoryRouter><ChapterExecutionPage /></MemoryRouter></QueryClientProvider>
    )
    client.clear()
    expect(root.querySelector('.statusbar span')?.textContent).toBe(expected)
    expect(root.querySelector('.muted.t-small')?.textContent).toBe(expected)
  })
})
