// @vitest-environment jsdom
// 战役一（D167）：书核前端面板关键断言（契约保存/状态切换、世界书空态新增、角色完整建档）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const saveContractMock = vi.hoisted(() => vi.fn())
const contractsMock = vi.hoisted(() => vi.fn())
const lengthPolicyMock = vi.hoisted(() => vi.fn())
const worldEntriesMock = vi.hoisted(() => vi.fn())
const worldEntryCreateMock = vi.hoisted(() => vi.fn())
const worldFactsMock = vi.hoisted(() => vi.fn())
const charactersMock = vi.hoisted(() => vi.fn())
const characterCreateMock = vi.hoisted(() => vi.fn())
const relationsMock = vi.hoisted(() => vi.fn())

vi.mock('../client/src/api', () => ({
  bookCoreApi: {
    contracts: contractsMock,
    saveContract: saveContractMock,
    lengthPolicy: lengthPolicyMock,
    saveLengthPolicy: vi.fn(async () => ({ ok: true, policy: { target: 2000, min: 1800, max: 3200, source: 'novel', warnings: [] } })),
    worldEntries: worldEntriesMock,
    worldEntryCreate: worldEntryCreateMock,
    worldEntryPatch: vi.fn(async () => ({ ok: true })),
    worldEntryDelete: vi.fn(async () => ({ ok: true, deleted: true })),
    worldFacts: worldFactsMock,
    worldFactAdd: vi.fn(async () => ({ ok: true, fact: { id: 1, fact: 'x' } })),
    relations: relationsMock,
    relationCreate: vi.fn(async () => ({ ok: true })),
    relationDelete: vi.fn(async () => ({ ok: true }))
  },
  novelApi: {
    characters: charactersMock,
    characterCreate: characterCreateMock,
    characterPatch: vi.fn(async () => ({ ok: true })),
    characterDelete: vi.fn(async () => ({ ok: true })),
    charactersGenerate: vi.fn(async () => ({ characters: [] }))
  }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('../client/src/components/useConfirm', () => ({ useConfirm: () => [vi.fn(), null] }))

import { ContractPanel } from '../client/src/workspace/ContractPanel'
import { WorldBookPanel } from '../client/src/workspace/WorldBookPanel'
import { CharacterPanel } from '../client/src/workspace/CharacterPanel'

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

const parts = [
  { key: 'genre_positioning', label: '题材与读者定位', state: 'tentative', body: '都市悬疑', version: 1, updatedAt: '2026-12-23' },
  { key: 'core_appeal', label: '核心看点与差异化', state: 'blank', body: '', version: 0, updatedAt: '' },
  { key: 'reading_experience', label: '阅读体验与情绪承诺', state: 'blank', body: '', version: 0, updatedAt: '' },
  { key: 'protagonist_principles', label: '主角原则与关系边界', state: 'blank', body: '', version: 0, updatedAt: '' },
  { key: 'narrative_style', label: '叙事方式与文风基调', state: 'blank', body: '', version: 0, updatedAt: '' },
  { key: 'taboos', label: '创作禁区与不可妥协项', state: 'blank', body: '', version: 0, updatedAt: '' }
]

describe('战役一 书核面板', () => {
  it('契约六部渲染、切换已确认并保存调用 saveContract', async () => {
    contractsMock.mockResolvedValue({ ok: true, parts, readiness: { confirmed: 0, tentative: 1, blank: 5, total: 6, ready: false, pct: 0 } })
    lengthPolicyMock.mockResolvedValue({ ok: true, policy: { target: 2000, min: 1800, max: 3200, source: 'default', warnings: [] }, defaults: { target: 2000, min: 1800, max: 3200 } })
    saveContractMock.mockResolvedValue({ ok: true, part: { ...parts[0], state: 'confirmed' }, readiness: { confirmed: 1, tentative: 0, blank: 5, total: 6, ready: false, pct: 17 } })
    wrap(<ContractPanel novelId={7} />)
    await waitFor(() => expect(screen.getByText('题材与读者定位')).toBeTruthy())
    expect(screen.getByText('核心看点与差异化')).toBeTruthy()
    expect(screen.getByText(/设计就绪度 0%/)).toBeTruthy()
    const confirmButtons = screen.getAllByRole('button', { name: '已确认' })
    fireEvent.click(confirmButtons[0])
    const saveButtons = screen.getAllByRole('button', { name: '保存' })
    fireEvent.click(saveButtons[0])
    await waitFor(() => expect(saveContractMock).toHaveBeenCalled())
    expect(saveContractMock.mock.calls[0][0]).toBe(7)
    expect(saveContractMock.mock.calls[0][1]).toBe('genre_positioning')
    expect(saveContractMock.mock.calls[0][2]).toMatchObject({ state: 'confirmed', body: '都市悬疑' })
  })

  it('世界书空态带可执行按钮，新增条目调用 worldEntryCreate', async () => {
    worldEntriesMock.mockResolvedValue({ ok: true, entries: [] })
    worldFactsMock.mockResolvedValue({ ok: true, facts: [] })
    worldEntryCreateMock.mockResolvedValue({ ok: true, entry: { id: 1, name: '物忆' } })
    wrap(<WorldBookPanel novelId={7} />)
    await waitFor(() => expect(screen.getByRole('button', { name: '添加第一条设定' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '添加第一条设定' }))
    fireEvent.change(screen.getByPlaceholderText('名称（必填）'), { target: { value: '物忆' } })
    fireEvent.change(screen.getByPlaceholderText('别名（顿号/逗号分隔）'), { target: { value: '器物记忆' } })
    fireEvent.click(screen.getByRole('button', { name: '保存条目' }))
    await waitFor(() => expect(worldEntryCreateMock).toHaveBeenCalled())
    expect(worldEntryCreateMock.mock.calls[0][1]).toMatchObject({ name: '物忆', aliases: '器物记忆' })
  })

  it('角色完整建档表单保存（新列）并显示空态按钮', async () => {
    charactersMock.mockResolvedValue({ characters: [] })
    relationsMock.mockResolvedValue({ ok: true, relations: [] })
    characterCreateMock.mockResolvedValue({ id: 1 })
    wrap(<CharacterPanel novelId={7} />)
    await waitFor(() => expect(screen.getByRole('button', { name: '建立第一个角色' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '建立第一个角色' }))
    fireEvent.change(screen.getByPlaceholderText('如：林默'), { target: { value: '林默' } })
    fireEvent.change(screen.getByPlaceholderText('主角 / 配角 / 反派'), { target: { value: '主角' } })
    fireEvent.change(screen.getByPlaceholderText('性格与行为习惯'), { target: { value: '冷静谨慎' } })
    fireEvent.click(screen.getByRole('button', { name: '保存角色卡' }))
    await waitFor(() => expect(characterCreateMock).toHaveBeenCalled())
    expect(characterCreateMock.mock.calls[0][1]).toMatchObject({ name: '林默', roleType: '主角', personality: '冷静谨慎' })
  })
})
