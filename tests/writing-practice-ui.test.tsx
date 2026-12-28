// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import { buildFirstScreenCounts, firstScreenConflictDensity, verdictFromCounts } from '../server/src/services/review/thresholdVerdict'
import { WRITING_PRACTICES } from '../client/src/workspace/writingPractice'
import { GoldenThreePanel } from '../client/src/components/GoldenThreePanel'
import { WritingPracticeCard, type PracticeChoice } from '../client/src/components/WritingPracticeCard'

const api = vi.hoisted(() => ({
  goldenThree: vi.fn(), saveOpeningPlan: vi.fn(), openingPlan: async () => null,
  payoffLoop: async () => null, foreshadowCross: async () => null, tensionPolicy: async () => null
}))
vi.mock('../client/src/api', () => ({ campaign7Api: api }))

type Choices = { expectConflict: boolean; expectPower: boolean }
const quietChapter = '“好香！”她用小勺舀了一点糖。窗边的茉莉开了三朵。' +
  '隔壁小院在晒被子，竹竿从青砖砌的墙头伸过来，挂着一对印花枕套。院里那只黄猫总爱趴在竹竿底下。' +
  '她把另一把椅子搬到阳光下，擦去椅背上的露水，把刚刚摊开的书盖在膝头，又往杯子里续了点热水。' +
  '黄猫从竹竿底下挪到她脚边，慢悠悠地舔着爪子。'
function reportFor(config: Choices, content = quietChapter) {
  const report = analyzeGoldenThree({ chapters: [{ chapterId: 2, chapterNo: 1, title: '小院', content }], config })
  const counts = buildFirstScreenCounts(report)
  const lowDensity = config.expectConflict && firstScreenConflictDensity(content).lowSignalDensity
  return { ...report, thresholdVerdict: { counts, lowDensity, verdict: verdictFromCounts(counts) } }
}
const all = { expectConflict: true, expectPower: true }
let client: QueryClient
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  api.goldenThree.mockImplementation(async (_id, choices) => reportFor(choices))
})
afterEach(() => {
  cleanup()
  client.clear()
  vi.resetAllMocks()
})
function wrap(ui: React.JSX.Element) {
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}
const get = (id: string) => screen.getByTestId(id)
const click = (id: string) => fireEvent.click(get(id))
const select = (id: string, value: string) => fireEvent.change(get(id), { target: { value } })
const value = (id: string) => (get(id) as HTMLSelectElement).value

function ChapterPractice({ novelId, loading = false }: { novelId: number; loading?: boolean }) {
  const practice = useState<PracticeChoice>()
  return loading ? <p>正在加载正文…</p> : (
    <WritingPracticeCard key={novelId} novelId={novelId} initialStage="写章" selection={practice} />
  )
}

describe('写作练习', () => {
  it('同书加载下一章时保留展开、阶段、方向和手动折叠，换书后不带入', () => {
    const view = render(wrap(<ChapterPractice novelId={1} />))
    click('practice-open')
    select('practice-stage', '构思')
    select('practice-genre', '悬疑')
    view.rerender(wrap(<ChapterPractice novelId={1} loading />))
    expect(screen.queryByTestId('practice-open')).toBeNull()
    view.rerender(wrap(<ChapterPractice novelId={1} />))
    expect(value('practice-stage')).toBe('构思')
    expect(value('practice-genre')).toBe('悬疑')
    click('practice-open')
    view.rerender(wrap(<ChapterPractice novelId={1} loading />))
    view.rerender(wrap(<ChapterPractice novelId={1} />))
    expect(screen.queryByTestId('practice-card')).toBeNull()
    click('practice-open')
    expect(value('practice-genre')).toBe('悬疑')
    view.rerender(wrap(<ChapterPractice novelId={2} />))
    expect(screen.queryByTestId('practice-card')).toBeNull()
    click('practice-open')
    expect(value('practice-stage')).toBe('写章')
    expect(value('practice-genre')).toBe('慢热')
    expect(client.isFetching()).toBe(0)
  })
  it('折叠入口不发请求，开卡根据本书题材预选，可在三个阶段五种方向自由切换', () => {
    client.setQueryData(['novel', 1], { novel: { genre: '悬疑探案' } })
    render(wrap(<WritingPracticeCard novelId={1} initialStage="写章" />))
    expect(get('practice-open').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('practice-card')).toBeNull()
    click('practice-open')
    expect(value('practice-stage')).toBe('写章')
    expect(value('practice-genre')).toBe('悬疑')
    expect(WRITING_PRACTICES).toHaveLength(15)
    for (const card of WRITING_PRACTICES) {
      select('practice-stage', card.stage)
      select('practice-genre', card.genre)
      const text = get('practice-card').textContent!
      const source = get('practice-source')
      for (const part of [card.title, card.action, card.before, card.after, card.skipWhen, card.check,
        card.source.platform, card.source.byline, card.source.published, card.source.verified]) expect(text).toContain(part)
      expect(text).not.toMatch(/分数|评分|爆款率|平台规定/)
      expect(get('practice-role').textContent).toBe(card.source.role)
      expect(source.getAttribute('href')).toBe(card.source.url)
      expect(source.getAttribute('target')).toBe('_blank')
      expect(source.getAttribute('rel')).toBe('noopener noreferrer')
      expect(source.textContent).toContain(card.source.title)
    }
    click('practice-open')
    click('practice-open')
    expect(value('practice-genre')).toBe('幻想')
    expect(value('practice-stage')).toBe('修订')
    expect(api.goldenThree).not.toHaveBeenCalled()
    expect(client.isFetching()).toBe(0)
  })
  it('统计页从修订切入，选卡不重做检查，换书后恢复折叠且不串题材和偏好', async () => {
    const view = render(wrap(<GoldenThreePanel novelId={1} />))
    await screen.findByTestId('golden-result')
    click('practice-open')
    expect(value('practice-stage')).toBe('修订')
    expect(value('practice-genre')).toBe('慢热')
    select('practice-genre', '言情')
    expect(api.goldenThree).toHaveBeenCalledTimes(1)
    expect(api.saveOpeningPlan).not.toHaveBeenCalled()
    click('golden-power')
    await screen.findByTestId('golden-result')
    expect(value('practice-genre')).toBe('言情')
    client.setQueryData(['novel', 2], { novel: { genre: '都市生活' } })
    view.rerender(wrap(<GoldenThreePanel novelId={2} />))
    await screen.findByTestId('golden-result')
    expect(screen.queryByTestId('practice-card')).toBeNull()
    expect(api.goldenThree).toHaveBeenLastCalledWith(2, all)
    click('practice-open')
    expect(value('practice-genre')).toBe('现实')
  })
})

describe('前三章复核', () => {
  it('四组选择、关闭和恢复均使用服务端报告，原有阈值与提示一起更新', async () => {
    render(wrap(<GoldenThreePanel novelId={7} />))
    for (const [expectConflict, expectPower] of [[true, true], [false, true], [false, false], [true, false], [true, true]]) {
      const choices = { expectConflict, expectPower }
      const expected = reportFor(choices)
      if ((get('golden-conflict') as HTMLInputElement).checked !== expectConflict) click('golden-conflict')
      if ((get('golden-power') as HTMLInputElement).checked !== expectPower) click('golden-power')
      const result = await screen.findByTestId('golden-result')
      expect(api.goldenThree).toHaveBeenLastCalledWith(7, choices)
      expect(result.textContent).toContain(expected.summary.totalIssues + ' 项可复核')
      expect(result.textContent?.includes('首冲突位')).toBe(expectConflict)
      expect(result.textContent?.includes('特殊能力亮相')).toBe(expectPower)
      expect(result.textContent?.includes('未识别到直接冲突')).toBe(expectConflict)
      expect(result.textContent?.includes('未识别到特殊能力')).toBe(expectPower)
      expect(Boolean(screen.queryByTestId('golden-three-low-density'))).toBe(expectConflict)
      const { p0, p1, p2 } = expected.thresholdVerdict.counts
      expect(get('golden-three-threshold-verdict').textContent).toContain('P0 ' + p0 + ' · P1 ' + p1 + ' · P2 ' + p2)
      expect(result.textContent).not.toMatch(/firstConflictPos|goldenFingerReveal|hook\.kind/)
    }
  })
  it('快速切换时旧请求迟到，不能把已取消的检查结果显示回来', async () => {
    let finish!: (value: ReturnType<typeof reportFor>) => void
    api.goldenThree.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(wrap(<GoldenThreePanel novelId={7} />))
    click('golden-conflict')
    await screen.findByTestId('golden-result')
    await act(async () => { finish(reportFor(all)) })
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(get('golden-result').textContent).not.toContain('首冲突位')
    expect(screen.queryByTestId('golden-three-low-density')).toBeNull()
  })
  it('读取失败仍能练习和重试，空章不显示达标、等级、误判或零项可复核', async () => {
    api.goldenThree.mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(reportFor(all, ''))
    render(wrap(<GoldenThreePanel novelId={8} />))
    await screen.findByRole('alert')
    expect(screen.queryByTestId('golden-result')).toBeNull()
    click('practice-open')
    expect(get('practice-source')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
    const result = await screen.findByTestId('golden-result')
    expect(result.textContent).toContain('还没有可检查的正文')
    expect(result.textContent).not.toMatch(/达标|P0|可复核|待改/)
    expect(screen.queryByTestId('golden-three-issues')).toBeNull()
  })
})
