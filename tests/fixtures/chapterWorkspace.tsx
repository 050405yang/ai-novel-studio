import { act, cleanup, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { useChapterWorkspace } from '../../client/src/pages/chapter/hooks/useChapterWorkspace'

const api = vi.hoisted(() => ({
  chapters: vi.fn(), chapterDetail: vi.fn(), chapterCreate: vi.fn(), chapterPatch: vi.fn(), aiAction: vi.fn(),
  prompt: vi.fn(), toast: vi.fn(), createVersion: vi.fn()
}))
vi.mock('../../client/src/api', async importOriginal => ({
  ...await importOriginal<typeof import('../../client/src/api')>(),
  novelApi: api, assetsApi: api, studioApi: { solutions: async () => ({ solutions: [] }) },
  apiFetch: async () => ({ quickWords: {} })
}))
vi.mock('../../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: api.toast }) }))
vi.mock('../../client/src/components/PromptDialog', () => ({ usePrompt: () => ({ prompt: api.prompt, element: null }) }))

export { api }
const release: Array<() => void> = []
export const A = { id: 11, title: '第一章', status: 'planned' }
export const B = { id: 22, title: '第二章', status: 'written' }
export const path = '/novels/123/chapters'

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('禁止外部请求') }))
  api.chapters.mockResolvedValue({ chapters: [A, B] })
  api.chapterDetail.mockImplementation(async (_book, id) => ({ chapter: { id, content: '正文' + id } }))
  api.prompt.mockResolvedValue('新篇')
  api.chapterCreate.mockResolvedValue({ id: 33 })
  api.chapterPatch.mockRejectedValue(Error('章节已移除'))
})

afterEach(() => {
  cleanup()
  for (const fn of release.splice(0)) fn()
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

export function mount(entry = path, cache?: typeof A[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
  if (cache) client.setQueryData(['chapters', 123], { chapters: cache })
  let state!: ReturnType<typeof useChapterWorkspace>
  function Root() { state = useChapterWorkspace(); return null }
  const router = createMemoryRouter([
    { path: '/novels/:novelId/chapters', element: <Root /> },
    { path: '/novels/:novelId/stats', element: <div>写作统计</div> }
  ], { initialEntries: [entry] })
  const rendered = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  release.push(() => { router.dispose(); client.clear() })
  return {
    get s() { return state }, client, router, unmount: rendered.unmount,
    waitForContent: (id: number) => waitFor(() => expect(state.content).toBe('正文' + id)),
    select: async (id: number) => { await act(async () => { await state.selectChapter(id) }) },
    refresh: async (chapters: typeof A[]) => {
      api.chapters.mockResolvedValue({ chapters })
      await act(async () => { await client.invalidateQueries({ queryKey: ['chapters', 123] }) })
      await waitFor(() => expect(state.list.map(c => c.id)).toEqual(chapters.map(c => c.id)))
    }
  }
}
