// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import { A, B, api, path } from './fixtures/chapterWorkspace'
import { bookCoreApi } from '../client/src/api'
import { ChapterExecutionPage } from '../client/src/pages/ChapterExecutionPage'

vi.mock('../client/src/pages/chapter/ResourcePanel', () => ({
  ResourcePanel: ({ onSelectChapter }: { onSelectChapter: (id: number) => void }) =>
    <div>{[11, 22].map(id => <button key={id} onClick={() => onSelectChapter(id)}>切到{id}</button>)}</div>
}))
vi.mock('../client/src/pages/chapter/ExecutionPanel', () => ({ ExecutionPanel: () => <aside>章节写作助手</aside> }))

describe('整页切章与缺章保护', () => {
  it('连续切换章节只留下当前章的工具栏、保存入口与编辑器', async () => {
    Object.assign(api, { volumes: async () => ({ volumes: [] }) })
    vi.spyOn(bookCoreApi, 'lengthPolicy').mockResolvedValue({ policy: null } as never)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = createMemoryRouter([{ path: '/novels/:novelId/chapters', element: <ChapterExecutionPage /> }],
      { initialEntries: [path] })
    const page = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    try {
      await screen.findByText('正文11')
      for (const chapter of [B, A, B]) {
        fireEvent.click(screen.getByText('切到' + chapter.id))
        await screen.findByText('正文' + chapter.id)
        expect(page.container.querySelectorAll('.chapter-toolbar')).toHaveLength(1)
        expect(page.container.querySelector('.chapter-toolbar-title button')?.textContent).toBe(chapter.title)
        expect(screen.getAllByRole('button', { name: '保存' })).toHaveLength(1)
        expect(page.container.querySelectorAll('.cm-content')).toHaveLength(1)
      }
    } finally {
      page.unmount()
      router.dispose()
      client.clear()
    }
  })

  it('实装编辑器留在原位，可复制、不再允许修改，重新加载列表后在原处恢复编辑', async () => {
    Object.assign(api, { volumes: async () => ({ volumes: [] }) })
    vi.spyOn(bookCoreApi, 'lengthPolicy').mockResolvedValue({ policy: null } as never)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = createMemoryRouter([{ path: '/novels/:novelId/chapters', element: <ChapterExecutionPage /> }],
      { initialEntries: [path] })
    const page = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    try {
      await screen.findByText('正文11')
      const node = page.container.querySelector('.cm-content')!
      const view = EditorView.findFromDOM(node as HTMLElement)!
      expect(node.getAttribute('contenteditable')).toBe('true')
      expect(screen.getByText('章节写作助手')).toBeTruthy()
      const draft = '原位保留的结尾。'
      act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: draft } }))
      await screen.findByText(draft)
      api.chapters.mockResolvedValue({ chapters: [B] })
      await act(async () => { await client.invalidateQueries({ queryKey: ['chapters', 123] }) })
      await screen.findByText('当前章节已不在列表中')
      expect(page.container.querySelector('.cm-content')).toBe(node)
      expect(node.getAttribute('contenteditable')).toBe('false')
      for (const inputType of ['historyUndo', 'historyRedo']) {
        fireEvent(node, new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
        expect(view.state.doc.toString()).toBe(draft)
      }
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
        fireEvent.keyDown(node, { key: 'z', code: 'KeyZ', ...modifier })
        expect(view.state.doc.toString()).toBe(draft)
      }
      expect(view.state.readOnly).toBe(true)
      expect(screen.queryByText('章节写作助手')).toBeNull()
      expect(screen.getByRole('button', { name: '下载草稿副本' })).toBeTruthy()
      expect(screen.queryByText('已另存，离开本章')).toBeNull()
      api.chapters.mockResolvedValue({ chapters: [A, B] })
      fireEvent.click(screen.getByRole('button', { name: '重新加载章节列表' }))
      await waitFor(() => expect(node.getAttribute('contenteditable')).toBe('true'))
      expect(page.container.querySelector('.cm-content')).toBe(node)
      expect(view.state.readOnly).toBe(false)
      expect(view.state.doc.toString()).toBe(draft)
      expect(screen.getByText('章节写作助手')).toBeTruthy()
      expect(api.chapterDetail).toHaveBeenCalledTimes(1)
      expect(api.chapterPatch).not.toHaveBeenCalled()
    } finally {
      page.unmount()
      router.dispose()
      client.clear()
    }
  })
})
