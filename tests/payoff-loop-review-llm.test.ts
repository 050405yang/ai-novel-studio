// 战役九（暂存，待集成）：爽点循环审读 LLM 分支核心测试
import { describe, expect, it } from 'vitest'
import { analyzePayoffLoops, type PayoffChapterInput } from '../server/src/services/story/payoffLoop'
import {
  buildPayoffLoopReviewMessages,
  normalizePayoffLoopReview,
  PAYOFF_REVIEW_MAX_FINDINGS,
  PAYOFF_REVIEW_VERDICTS,
  reviewPayoffLoopWithDeps,
  type PayoffLoopReviewDeps,
  type PayoffReviewMessage
} from '../server/src/services/story/payoffLoopReview'

const TEMPLATE = '循环：${loops}\n章节：${chapters}\n卷目标：${policy}\n严格 JSON verdict∈approve|concerns|reject'

const chapterInputs: PayoffChapterInput[] = [
  { chapterId: 1, chapterNo: 1, title: '第1章', content: '他打脸对手，完成逆袭，赢得胜利。', summary: '主角翻身', beatPurpose: '', outlineText: '' },
  { chapterId: 2, chapterNo: 2, title: '第2章', content: '众人震惊，惊呼，脸色大变。', summary: '旁观者反应', beatPurpose: '', outlineText: '' },
  { chapterId: 3, chapterNo: 3, title: '第3章', content: '然而新的线索出现，新的目标。', summary: '衔接', beatPurpose: '', outlineText: '' }
]
const result = analyzePayoffLoops(1, chapterInputs)
const contentText = chapterInputs.map((c) => c.content).join('\n')

function depsWith(raw: unknown, match?: PayoffLoopReviewDeps['match']): { deps: PayoffLoopReviewDeps; calls: Array<{ messages: PayoffReviewMessage[]; ctx: { taskType: string; label: string } }> } {
  const calls: Array<{ messages: PayoffReviewMessage[]; ctx: { taskType: string; label: string } }> = []
  const deps: PayoffLoopReviewDeps = {
    getTemplate: (taskType) => { expect(taskType).toBe('payoff_loop_review'); return TEMPLATE },
    callJson: async (messages, ctx) => { calls.push({ messages, ctx }); return raw },
    ...(match ? { match } : {})
  }
  return { deps, calls }
}

describe('payoffLoopReview 正例', () => {
  it('前提：基线 analyzePayoffLoops 至少产出 1 个 cycle（RH-001）', () => {
    expect(result.cycles.length).toBeGreaterThanOrEqual(1)
    expect(result.cycles[0].cycleId).toBe('RH-001')
  })

  it('合法 JSON → review 通过、degraded:false，messages 占位符已替换且含 cycles/节选/卷目标', async () => {
    expect(result.cycles.some((c) => c.cycleId === 'RH-001')).toBe(true)
    const raw = {
      verdict: 'concerns',
      summary: '第 1 个循环缺人物反应',
      strengths: ['爽点释放明确'],
      findings: [{ cycleId: 'RH-001', code: 'NO_REACT', severity: 'warn', chapterNo: 1, problem: '爽点后没有人物反应', fixHint: '补两段旁观者反应', quote: '他打脸对手' }]
    }
    const { deps, calls } = depsWith(raw)
    const r = await reviewPayoffLoopWithDeps(deps, {
      result,
      content: contentText,
      chapters: chapterInputs.map((c) => ({ chapterNo: c.chapterNo, title: c.title, content: c.content })),
      policy: '第一卷：翻身打脸'
    })
    expect(r.degraded).toBe(false)
    expect(r.review!.verdict).toBe('concerns')
    expect(r.review!.findings).toHaveLength(1)
    expect(r.review!.findings[0].cycleId).toBe('RH-001')
    expect(r.review!.findings[0].note).toBe('爽点后没有人物反应')
    expect(r.review!.findings[0].quote).toBe('他打脸对手')
    expect(calls).toHaveLength(1)
    expect(calls[0].ctx.taskType).toBe('payoff_loop_review')
    const msg = calls[0].messages[0].content
    expect(msg).toContain('RH-001')
    expect(msg).toContain('第一卷：翻身打脸')
    expect(msg).toContain('他打脸对手')
    expect(msg).not.toContain('${')
  })

  it('三档 verdict 均合法；围栏/字符串/前后缀容错；缺 quote 的 finding 可保留', () => {
    for (const verdict of PAYOFF_REVIEW_VERDICTS) {
      const n = normalizePayoffLoopReview(JSON.stringify({ verdict, summary: 'ok' }), result, contentText)
      expect(n.degraded).toBe(false)
      expect(n.review!.verdict).toBe(verdict)
    }
    const fenced = normalizePayoffLoopReview('```json\n{"verdict":"approve","findings":[{"cycleId":"RH-001","problem":"无引文"}]}\n```', result, contentText)
    expect(fenced.review!.verdict).toBe('approve')
    expect(fenced.review!.findings).toHaveLength(1)
    const wrapped = normalizePayoffLoopReview('结论：{"verdict":"REJECT","summary":"不行"} 完', result, contentText)
    expect(wrapped.review!.verdict).toBe('reject')
  })

  it('buildPayoffLoopReviewMessages：无节选/无卷目标时用默认文案，不残留占位符', () => {
    const msgs = buildPayoffLoopReviewMessages(TEMPLATE, result)
    expect(msgs[0].content).toContain('未提供章节节选')
    expect(msgs[0].content).toContain('未提供卷目标')
    expect(msgs[0].content).not.toContain('${')
  })
})

describe('payoffLoopReview verdict 非法与降级', () => {
  it('verdict 非法 / 缺失 / 空对象 / 数组 / 非 JSON → review:null, degraded:true', async () => {
    for (const raw of [{ verdict: 'great' }, { summary: '缺 verdict' }, {}, [], 'not json', null]) {
      const n = normalizePayoffLoopReview(raw, result, contentText)
      expect(n.review).toBeNull()
      expect(n.degraded).toBe(true)
      const { deps } = depsWith(raw)
      const r = await reviewPayoffLoopWithDeps(deps, { result, content: contentText })
      expect(r.review).toBeNull()
      expect(r.degraded).toBe(true)
    }
  })

  it('callJson 抛错 → review:null, degraded:true，不抛', async () => {
    const r = await reviewPayoffLoopWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { throw new Error('timeout') }
    }, { result, content: contentText })
    expect(r.review).toBeNull()
    expect(r.degraded).toBe(true)
    expect(r.droppedFindings).toEqual([])
  })

  it('getTemplate 抛错 → 同样降级，不抛', async () => {
    const r = await reviewPayoffLoopWithDeps({
      getTemplate: () => { throw new Error('db') },
      callJson: async () => ({ verdict: 'approve' })
    }, { result, content: contentText })
    expect(r.review).toBeNull()
    expect(r.degraded).toBe(true)
  })
})

describe('payoffLoopReview cycleId / quote 过滤与上限', () => {
  it('findings 超上限（>8）截断到 8 条，超出记 limit_exceeded', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ cycleId: 'RH-001', problem: `p${i}` }))
    const n = normalizePayoffLoopReview({ verdict: 'concerns', findings: many }, result, contentText)
    expect(n.review!.findings).toHaveLength(PAYOFF_REVIEW_MAX_FINDINGS)
    expect(n.droppedFindings.filter((d) => d.reason === 'limit_exceeded')).toHaveLength(2)
  })

  it('cycleId 不在 cycles 中 → 丢弃，其余保留', () => {
    const n = normalizePayoffLoopReview({
      verdict: 'concerns',
      findings: [
        { cycleId: 'RH-999', problem: '幻觉循环' },
        { cycleId: 'RH-001', problem: '真实循环' }
      ]
    }, result, contentText)
    expect(n.review!.findings).toHaveLength(1)
    expect(n.review!.findings[0].cycleId).toBe('RH-001')
    expect(n.droppedFindings).toHaveLength(1)
    expect(n.droppedFindings[0].reason).toBe('cycle_not_found')
  })

  it('全部 findings 因 cycleId 非法被丢弃 → 不降级，review 仍有效且 findings 为空', () => {
    const n = normalizePayoffLoopReview({
      verdict: 'approve',
      summary: '总体通过',
      findings: [{ cycleId: 'RH-404', problem: 'x' }, { cycleId: 'RH-405', problem: 'y' }]
    }, result, contentText)
    expect(n.degraded).toBe(false)
    expect(n.review).not.toBeNull()
    expect(n.review!.verdict).toBe('approve')
    expect(n.review!.findings).toEqual([])
    expect(n.droppedFindings).toHaveLength(2)
    expect(n.droppedFindings.every((d) => d.reason === 'cycle_not_found')).toBe(true)
  })

  it('quote 不在正文 → 丢弃；cycleId 缺失但 quote 合法的 finding 保留；未提供正文时不校验 quote', () => {
    const n = normalizePayoffLoopReview({
      verdict: 'concerns',
      findings: [
        { cycleId: 'RH-001', problem: '假引文', quote: '根本不存在的句子' },
        { problem: '全局建议', quote: '他打脸对手' }
      ]
    }, result, contentText)
    expect(n.review!.findings).toHaveLength(1)
    expect(n.review!.findings[0].note).toBe('全局建议')
    expect(n.droppedFindings[0].reason).toBe('quote_not_found')

    const keptNoContent = normalizePayoffLoopReview({ verdict: 'concerns', findings: [{ cycleId: 'RH-001', problem: 'x', quote: '无法校验' }] }, result)
    expect(keptNoContent.review!.findings).toHaveLength(1)
  })

  it('可用注入 match 函数决定 quote 命中', () => {
    const stub = (_s: string, q: string) => ({ ok: q === 'STUB_OK', degraded: false })
    const n = normalizePayoffLoopReview({
      verdict: 'concerns',
      findings: [{ cycleId: 'RH-001', problem: 'a', quote: 'STUB_OK' }, { cycleId: 'RH-001', problem: 'b', quote: '他打脸对手' }]
    }, result, contentText, stub)
    expect(n.review!.findings).toHaveLength(1)
    expect(n.review!.findings[0].quote).toBe('STUB_OK')
    expect(n.droppedFindings).toHaveLength(1)
  })
})

describe('payoffLoopReview 不改原 result', () => {
  it('调用前后 result 深比较一致（纯读诊断）', async () => {
    const before = JSON.stringify(result)
    const { deps } = depsWith({ verdict: 'approve', summary: '好', findings: [] })
    await reviewPayoffLoopWithDeps(deps, { result, content: contentText, policy: '卷目标' })
    normalizePayoffLoopReview({ verdict: 'concerns', findings: [{ cycleId: 'RH-001', problem: 'p', quote: '他打脸对手' }] }, result, contentText)
    buildPayoffLoopReviewMessages(TEMPLATE, result, { content: contentText })
    expect(JSON.stringify(result)).toBe(before)
  })
})
