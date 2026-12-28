// @vitest-environment jsdom
// P0 熔炼面板 + 专用人物关系图谱组件
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({
  chapters: vi.fn(),
  reviewRun: vi.fn(),
  reviewRounds: vi.fn(),
  reviewDispose: vi.fn(),
  memoryList: vi.fn(),
  memoryAdd: vi.fn(),
  memoryDelete: vi.fn(),
  memorySync: vi.fn(),
  relationGraph: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: apiMock }))

import { ReviewPanel } from '../client/src/components/ReviewPanel'
import { MemoryPanel } from '../client/src/components/MemoryPanel'
import { RelationGraphPanel } from '../client/src/components/RelationGraphPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('ReviewPanel（审读发现项 + 作者裁决）', () => {
  it('运行审读 → 展示发现项；保留需理由；填写理由后 PATCH 并显示已保存', async () => {
    apiMock.chapters.mockResolvedValue({ chapters: [{ id: 3, title: '第1章', status: 'written' }] })
    apiMock.reviewRounds.mockResolvedValue({ ok: true, novelId: 5, rounds: [] })
    apiMock.reviewRun.mockResolvedValue({
      ok: true,
      counts: { total: 1, block: 0, warn: 1, info: 0, blocking: 1, inherited: 0 },
      round: {
        id: 9, novelId: 5, chapterId: 3, chapterNo: 1, fingerprint: 'fp123', strict: true, status: 'open',
        counts: { total: 1, block: 0, warn: 1, info: 0, blocking: 1, inherited: 0 }, createdAt: '', updatedAt: '',
        findings: [{
          id: 11, roundId: 9, novelId: 5, chapterId: 3, chapterNo: 1, module: 'style', code: 'WOUND_HALFWIDTH',
          severity: 'warn', blocking: true, message: '中文里混用半角标点 1 处', quote: '他说,好。', fixHint: '改用全角',
          disposition: 'pending', reason: '', inherited: false, createdAt: '', updatedAt: ''
        }]
      }
    })
    apiMock.reviewDispose.mockResolvedValue({
      ok: true,
      finding: {
        id: 11, roundId: 9, novelId: 5, chapterId: 3, chapterNo: 1, module: 'style', code: 'WOUND_HALFWIDTH',
        severity: 'warn', blocking: true, message: '中文里混用半角标点 1 处', quote: '他说,好。', fixHint: '改用全角',
        disposition: 'retained', reason: '刻意保留口语逗号', inherited: false, createdAt: '', updatedAt: ''
      }
    })
    render(<ReviewPanel novelId={5} />)
    await waitFor(() => expect(apiMock.chapters).toHaveBeenCalledWith(5))
    fireEvent.click(screen.getByText('运行审读'))
    await waitFor(() => expect(screen.getByText('中文里混用半角标点 1 处')).toBeTruthy())
    expect(screen.getByText('阻断')).toBeTruthy()
    fireEvent.click(screen.getByText('作者保留'))
    await waitFor(() => expect(screen.getByText(/必须填写理由/)).toBeTruthy())
    expect(apiMock.reviewDispose).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('理由 11'), { target: { value: '刻意保留口语逗号' } })
    fireEvent.click(screen.getByText('作者保留'))
    await waitFor(() => expect(apiMock.reviewDispose).toHaveBeenCalledWith(5, 11, { disposition: 'retained', reason: '刻意保留口语逗号' }))
    await waitFor(() => expect(screen.getByText(/已保存：作者保留/)).toBeTruthy())
  })
})

describe('MemoryPanel（长期记忆）', () => {
  it('查看/记录/同步/删除', async () => {
    const entry = { id: 21, owner: 'author', novelId: 0, kind: 'style', text: '多写短句', source: 'manual', chapterId: null, status: 'active', note: '', createdAt: '', updatedAt: '' }
    const bookEntry = { ...entry, id: 22, owner: 'book', novelId: 5, kind: 'fact', text: '玉佩来自旧观星台', source: 'fact:1' }
    apiMock.memoryList.mockResolvedValue({ ok: true, novelId: 5, entries: [entry, bookEntry] })
    apiMock.memoryAdd.mockResolvedValue({ ok: true, entry })
    apiMock.memorySync.mockResolvedValue({ ok: true, facts: 1, ledger: 1, upserted: 2 })
    apiMock.memoryDelete.mockResolvedValue({ ok: true, deleted: true })

    render(<MemoryPanel novelId={5} />)
    fireEvent.click(screen.getByText('查看记忆'))
    await waitFor(() => expect(screen.getByText('多写短句')).toBeTruthy())
    expect(screen.getByText('玉佩来自旧观星台')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('记忆归属'), { target: { value: 'author' } })
    fireEvent.change(screen.getByLabelText('记忆类别'), { target: { value: 'style' } })
    fireEvent.change(screen.getByLabelText('记忆内容'), { target: { value: '少用四字套语' } })
    fireEvent.click(screen.getByText('记录'))
    await waitFor(() => expect(apiMock.memoryAdd).toHaveBeenCalledWith(5, { owner: 'author', kind: 'style', text: '少用四字套语' }))
    await waitFor(() => expect(screen.getByText(/已记录作者记忆/)).toBeTruthy())

    fireEvent.click(screen.getByText('同步事实/账本'))
    await waitFor(() => expect(apiMock.memorySync).toHaveBeenCalledWith(5))
    await waitFor(() => expect(screen.getByText(/已沉淀：事实 1 条/)).toBeTruthy())

    const delButtons = screen.getAllByText('删除')
    fireEvent.click(delButtons[0])
    await waitFor(() => expect(apiMock.memoryDelete).toHaveBeenCalledWith(5, 21))
  })
})

describe('RelationGraphPanel（人物关系图谱）', () => {
  const graph = {
    ok: true, novelId: 5, chapter: 2, totalChapters: 2, checkedChapters: 2, truncated: false,
    nodes: [
      { name: '林昭', mentions: 4, chapters: 2, firstChapter: 1, lastChapter: 2, density: 1, partners: 1, topPartner: '苏晚', aliasCount: 0, appellationShift: 0, appellationLabel: '' },
      { name: '苏晚', mentions: 3, chapters: 2, firstChapter: 1, lastChapter: 2, density: 1, partners: 1, topPartner: '林昭', aliasCount: 0, appellationShift: 0, appellationLabel: '' }
    ],
    edges: [{
      id: '林昭|苏晚', a: '林昭', b: '苏晚', chapters: 2, windows: 3, firstChapter: 1, lastChapter: 2, heat: 1.5, trendLabel: '平稳',
      strength: 30, labels: ['亲近/信任'],
      attitude: { trust: 8, affection: 8, hostility: 0, ambiguity: 0, powerGap: 0, tags: [] },
      evidence: [{ chapter: 2, text: '林昭与苏晚在渡口并肩站着' }]
    }],
    chains: [{ nodes: ['林昭', '苏晚'], edgeIds: ['林昭|苏晚'], weight: 30, label: '林昭 —亲近/信任→ 苏晚' }]
  }

  it('加载 → 渲染关系链/角色节点；点击角色聚焦；按进度重算传 chapter', async () => {
    apiMock.relationGraph.mockResolvedValue(graph)
    render(<RelationGraphPanel novelId={5} />)
    fireEvent.click(screen.getByText('加载关系图'))
    await waitFor(() => expect(screen.getByText(/林昭 —亲近\/信任→ 苏晚/)).toBeTruthy())
    expect(screen.getByRole('img', { name: '人物关系图' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '角色 林昭' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '角色 林昭' }))
    await waitFor(() => expect(screen.getByText(/最常同场：苏晚/)).toBeTruthy())
    expect(screen.getByText(/林昭与苏晚在渡口并肩站着/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('看到第几章'), { target: { value: '1' } })
    fireEvent.click(screen.getByText('按进度重算'))
    await waitFor(() => expect(apiMock.relationGraph).toHaveBeenLastCalledWith(5, { chapter: 1 }))
  })
})
