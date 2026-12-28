// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { ChapterExecutionPage } from '../client/src/pages/ChapterExecutionPage'

const workspace = vi.hoisted(() => vi.fn())
vi.mock('../client/src/pages/chapter/hooks/useChapterWorkspace', () => ({ useChapterWorkspace: workspace }))
vi.mock('../client/src/pages/chapter/ResourcePanel', () => ({ ResourcePanel: () => null }))
vi.mock('../client/src/pages/chapter/EditorArea', () => ({ ChapterToolbar: () => null, EditorPane: () => null }))

function renderStatus(actionError: string | null) {
  workspace.mockReturnValue({
    id: 1, selectedChapter: 1, list: [{ id: 1 }], chapterIdx: 0, viewMode: 'read', focusMode: true,
    content: '原稿', hanCount: 2, statsShow: { ai: 0, human: 2 },
    contentError: null, dirtyRef: { current: false }, savedContentRef: { current: '原稿' },
    fileOps: {}, session: {}, artifacts: {}, feedback: { actionError },
    selectionInfo: { text: '' }, ai: { drafts: [], running: null }
  })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(
    <QueryClientProvider client={client}><MemoryRouter><ChapterExecutionPage /></MemoryRouter></QueryClientProvider>
  )
  client.clear()
  return root.querySelector('.statusbar')!
}

describe('专注阅读的状态栏', () => {
  it('在窄窗完整显示恢复步骤，连续英文也能在行内折行', () => {
    const message = '暂时无法生成正文。请到设置检查 ' + 'example'.repeat(25) + '。仍可手写和保存。'
    const bar = renderStatus(message)
    const error = bar.querySelector<HTMLElement>('[role="alert"]')
    expect(error?.textContent).toBe(message)
    expect(error?.style.whiteSpace).toBe('normal')
    expect(error?.style.overflowWrap).toBe('anywhere')
    expect(bar.querySelector('span')?.textContent).toContain('2 字')
  })

  it('未发生错误时不留下空警告', () => {
    expect(renderStatus(null).querySelector('[role="alert"]')).toBeNull()
  })
})
