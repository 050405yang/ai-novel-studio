// @vitest-environment jsdom
// KnowledgePanel（信息边界知识层：加载/保存规则/追加认知行）与 CraftPanel 的剧情推演块
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({
  knowledgeReport: vi.fn(),
  knowledgeSaveRules: vi.fn(),
  knowledgeAddCognition: vi.fn(),
  craftPlannerSimulate: vi.fn(),
  craftSceneSim: vi.fn(),
  craftEventPlan: vi.fn(),
  craftPacing: vi.fn(),
  craftDeconstruct: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: apiMock, studioApi: { skills: vi.fn(async () => ({ skills: [] })) } }))
import { KnowledgePanel } from '../client/src/components/KnowledgePanel'
import { CraftPanel } from '../client/src/components/CraftPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

const report = {
  ok: true,
  novelId: 7,
  chapter: 2,
  rules: [{ info: '圣女是魔教卧底', scope: '少数', audience: { kind: 'list', value: ['苏晚'] } }],
  groups: {},
  problems: [],
  cognition: 1,
  derived: { rows: [], conflicts: [] },
  audit: { ok: false, issues: [{ code: 'ORPHAN_RULE', severity: 'info', message: '「圣女是魔教卧底」没有任何认知行引用' }] },
  pack: { lines: ['林昭 不得知道：圣女是魔教卧底'], text: '林昭 不得知道：圣女是魔教卧底', restricted: 1 },
  scan: { ok: true, hits: [] }
}

describe('KnowledgePanel', () => {
  it('加载知识层 → 显示章节/边界文本/审计问题；保存规则与追加认知行调用对应 API', async () => {
    apiMock.knowledgeReport.mockResolvedValue(report)
    apiMock.knowledgeSaveRules.mockResolvedValue({ ok: true, rules: 1, groups: 0 })
    apiMock.knowledgeAddCognition.mockResolvedValue({ ok: true, added: 1 })
    render(<KnowledgePanel novelId={7} />)
    expect(apiMock.knowledgeReport).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('加载知识层'))
    await waitFor(() => expect(screen.getByText(/林昭 不得知道：圣女是魔教卧底/)).toBeTruthy())
    expect(apiMock.knowledgeReport).toHaveBeenCalledWith(7)
    expect(screen.getByText(/ORPHAN_RULE/)).toBeTruthy()
    // 保存规则
    fireEvent.click(screen.getByText('编辑可见性规则（JSON）'))
    fireEvent.click(screen.getByText('保存规则'))
    await waitFor(() => expect(apiMock.knowledgeSaveRules).toHaveBeenCalled())
    // 追加认知行
    fireEvent.click(screen.getByText('追加认知行（JSON 数组）'))
    fireEvent.change(screen.getByLabelText('认知行JSON'), { target: { value: '[{"subject":"苏晚","info":"圣女是魔教卧底","verb":"knows","chapter":2}]' } })
    fireEvent.click(screen.getByText('追加认知行'))
    await waitFor(() => expect(apiMock.knowledgeAddCognition).toHaveBeenCalledWith(7, [{ subject: '苏晚', info: '圣女是魔教卧底', verb: 'knows', chapter: 2 }]))
  })
})

describe('CraftPanel 剧情推演块', () => {
  it('运行剧情推演 → 展示幕数/冲突/报告', async () => {
    apiMock.craftPlannerSimulate.mockResolvedValue({
      ok: true,
      rounds: [{ round: 1, acts: [], collisions: [], tension: 0.4 }],
      collisions: [{ kind: '前提破坏' }],
      tension: 0.42,
      report: '第 1 幕（张力 0.40）\n全剧张力均值 0.42｜冲突 1 条'
    })
    render(<CraftPanel novelId={7} />)
    fireEvent.click(screen.getByText('运行剧情推演'))
    await waitFor(() => expect(screen.getByText(/全剧张力均值 0.42｜冲突 1 条/)).toBeTruthy())
    expect(apiMock.craftPlannerSimulate).toHaveBeenCalledWith(7, expect.objectContaining({ rounds: 4 }))
  })
})
