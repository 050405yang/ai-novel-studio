// 战役九（暂存，待集成）：黄金三章体检审读 LLM 分支核心测试
import { describe, expect, it } from 'vitest'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import {
  buildGoldenThreeReviewMessages,
  GOLDEN_REVIEW_MAX_FINDINGS,
  GOLDEN_THREE_VERDICTS,
  normalizeGoldenThreeReview,
  reviewGoldenThreeWithDeps,
  type GoldenThreeReviewDeps,
  type ReviewMessage
} from '../server/src/services/consistency/goldenThreeReview'

const TEMPLATE = '体检：${metrics}\n节选：${excerpts}\n卖点：${framing}\n严格 JSON verdict∈approve|concerns|reject'

const chaptersInput = [
  { chapterNo: 1, title: '第1章', content: '他推开门。门外站着一个撑黑伞的人。“你迟到了。”那人说。' },
  { chapterNo: 2, title: '第2章', content: '雨水顺着屋檐往下淌。他忽然停住脚步，回头看了一眼。' }
]
const contentText = chaptersInput.map((c) => c.content).join('\n')
const report = analyzeGoldenThree({ chapters: chaptersInput.map((c, i) => ({ chapterId: i + 1, chapterNo: c.chapterNo, title: c.title, content: c.content })), n: 3 })

function depsWith(raw: unknown, match?: GoldenThreeReviewDeps['match']): { deps: GoldenThreeReviewDeps; calls: Array<{ messages: ReviewMessage[]; ctx: { taskType: string; label: string } }> } {
  const calls: Array<{ messages: ReviewMessage[]; ctx: { taskType: string; label: string } }> = []
  const deps: GoldenThreeReviewDeps = {
    getTemplate: (taskType) => { expect(taskType).toBe('golden_three_review'); return TEMPLATE },
    callJson: async (messages, ctx) => { calls.push({ messages, ctx }); return raw },
    ...(match ? { match } : {})
  }
  return { deps, calls }
}

describe('goldenThreeReview 正例', () => {
  it('合法 JSON → review 通过、degraded:false，messages 占位符已替换且含体检数字与节选', async () => {
    const raw = {
      verdict: 'concerns',
      summary: '首屏冲突进入偏晚，但章末钩子有效',
      strengths: ['章末钩子有效'],
      findings: [{ chapterNo: 1, code: 'first-conflict-late', severity: 'warn', metric: 'firstConflictPos', problem: '首冲突偏晚', fixHint: '把门外来客的质问提前', quote: '他推开门。' }]
    }
    const { deps, calls } = depsWith(raw)
    const r = await reviewGoldenThreeWithDeps(deps, { report, chapters: chaptersInput, content: contentText, framing: '雨夜来客 · 悬疑' })
    expect(r.degraded).toBe(false)
    expect(r.review).not.toBeNull()
    expect(r.review!.verdict).toBe('concerns')
    expect(r.review!.summary).toContain('钩子')
    expect(r.review!.findings).toHaveLength(1)
    expect(r.review!.findings[0].note).toBe('首冲突偏晚')
    expect(r.review!.findings[0].quote).toBe('他推开门。')
    expect(r.review!.findings[0].metric).toBe('firstConflictPos')
    expect(r.review!.findings[0].severity).toBe('warn')
    expect(calls).toHaveLength(1)
    expect(calls[0].ctx.taskType).toBe('golden_three_review')
    const msg = calls[0].messages[0].content
    expect(msg).toContain('他推开门。')
    expect(msg).toContain('雨夜来客 · 悬疑')
    expect(msg).toContain('firstConflictPos')
    expect(msg).not.toContain('${')
  })

  it('三档 verdict 均合法；围栏/字符串/前后缀可容错解析', () => {
    for (const verdict of GOLDEN_THREE_VERDICTS) {
      const n = normalizeGoldenThreeReview(JSON.stringify({ verdict, summary: 'ok' }), report, contentText)
      expect(n.degraded).toBe(false)
      expect(n.review!.verdict).toBe(verdict)
    }
    const fenced = normalizeGoldenThreeReview('```json\n{"verdict":"approve","summary":"好","findings":[]}\n```', report, contentText)
    expect(fenced.review!.verdict).toBe('approve')
    const wrapped = normalizeGoldenThreeReview('结果如下：{"verdict":"REJECT","summary":"不行"} 以上', report, contentText)
    expect(wrapped.review!.verdict).toBe('reject')
  })

  it('无 quote 的指标型 finding 不需要正文即可保留；strengths 截断到 6 条', () => {
    const n = normalizeGoldenThreeReview({
      verdict: 'concerns',
      strengths: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      findings: [{ chapterNo: 1, metric: 'firstParagraphChars', problem: '首段过长' }]
    }, report, contentText)
    expect(n.review!.findings).toHaveLength(1)
    expect(n.review!.findings[0].note).toBe('首段过长')
    expect(n.review!.strengths).toHaveLength(6)
  })

  it('buildGoldenThreeReviewMessages：无正文/无卖点时有默认文案，不残留占位符', () => {
    const msgs = buildGoldenThreeReviewMessages(TEMPLATE, report)
    expect(msgs[0].content).toContain('未提供正文节选')
    expect(msgs[0].content).toContain('未提供题目与卖点')
    expect(msgs[0].content).not.toContain('${')
  })
})

describe('goldenThreeReview verdict 非法与降级', () => {
  it('verdict 非法 / 缺失 / 空对象 / 数组 → review:null, degraded:true', async () => {
    for (const raw of [{ verdict: 'maybe', summary: 'x' }, { summary: '缺 verdict' }, {}, [], '不是 JSON', null, 42]) {
      const n = normalizeGoldenThreeReview(raw, report, contentText)
      expect(n.review).toBeNull()
      expect(n.degraded).toBe(true)
      const { deps } = depsWith(raw)
      const r = await reviewGoldenThreeWithDeps(deps, { report, content: contentText, chapters: chaptersInput })
      expect(r.review).toBeNull()
      expect(r.degraded).toBe(true)
    }
  })

  it('callJson 抛错 → review:null, degraded:true，不抛', async () => {
    const r = await reviewGoldenThreeWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { throw new Error('llm down') }
    }, { report, content: contentText, chapters: chaptersInput })
    expect(r.review).toBeNull()
    expect(r.degraded).toBe(true)
    expect(r.droppedFindings).toEqual([])
  })

  it('getTemplate 抛错 → 同样降级，不抛', async () => {
    const r = await reviewGoldenThreeWithDeps({
      getTemplate: () => { throw new Error('db') },
      callJson: async () => ({ verdict: 'approve' })
    }, { report, content: contentText, chapters: chaptersInput })
    expect(r.review).toBeNull()
    expect(r.degraded).toBe(true)
  })
})

describe('goldenThreeReview findings 上限与 quote 校验', () => {
  it('findings 超上限（>8）被截断到 8 条，超出部分记 droppedFindings(limit_exceeded)', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ chapterNo: 1, metric: 'firstConflictPos', problem: `问题${i}` }))
    const n = normalizeGoldenThreeReview({ verdict: 'concerns', findings: many }, report, contentText)
    expect(n.review!.findings).toHaveLength(GOLDEN_REVIEW_MAX_FINDINGS)
    expect(n.droppedFindings.filter((d) => d.reason === 'limit_exceeded')).toHaveLength(2)
  })

  it('quote 不在正文 → 整条 finding 丢弃（不造证据），其余合法 finding 保留', () => {
    const n = normalizeGoldenThreeReview({
      verdict: 'concerns',
      findings: [
        { chapterNo: 1, problem: '编造引文', quote: '根本不存在的原文句子' },
        { chapterNo: 1, problem: '真实引文', quote: '门外站着一个撑黑伞的人。' }
      ]
    }, report, contentText)
    expect(n.review).not.toBeNull()
    expect(n.review!.findings).toHaveLength(1)
    expect(n.review!.findings[0].note).toBe('真实引文')
    expect(n.droppedFindings).toHaveLength(1)
    expect(n.droppedFindings[0].reason).toBe('quote_not_found')
    expect(n.droppedFindings[0].quote).toContain('不存在')
  })

  it('findings 因 quote 全被丢弃时 review 仍有效（findings 为空），不降级', () => {
    const n = normalizeGoldenThreeReview({ verdict: 'approve', summary: '好', findings: [{ problem: 'x', quote: '不存在' }] }, report, contentText)
    expect(n.degraded).toBe(false)
    expect(n.review).not.toBeNull()
    expect(n.review!.findings).toEqual([])
    expect(n.droppedFindings).toHaveLength(1)
  })

  it('未提供正文时不校验 quote（保留）；提供正文时走注入的 match 函数', () => {
    const keptNoContent = normalizeGoldenThreeReview({ verdict: 'concerns', findings: [{ problem: 'x', quote: '无法校验的引文' }] }, report)
    expect(keptNoContent.review!.findings).toHaveLength(1)
    const stub = (_s: string, q: string) => ({ ok: q === 'STUB_OK', degraded: false })
    const injected = normalizeGoldenThreeReview({
      verdict: 'concerns',
      findings: [{ problem: 'a', quote: 'STUB_OK' }, { problem: 'b', quote: '他推开门。' }]
    }, report, contentText, stub)
    expect(injected.review!.findings.map((f) => f.quote)).toEqual(['STUB_OK'])
    expect(injected.droppedFindings).toHaveLength(1)
  })
})

describe('goldenThreeReview 不改原 report', () => {
  it('调用前后 report 深比较一致（纯读诊断）', async () => {
    const before = JSON.stringify(report)
    const { deps } = depsWith({ verdict: 'approve', summary: '好', strengths: ['x'], findings: [] })
    await reviewGoldenThreeWithDeps(deps, { report, chapters: chaptersInput, content: contentText, framing: 'f' })
    normalizeGoldenThreeReview({ verdict: 'concerns', findings: [{ quote: '他推开门。', problem: 'p' }] }, report, contentText)
    buildGoldenThreeReviewMessages(TEMPLATE, report, { content: contentText })
    expect(JSON.stringify(report)).toBe(before)
  })
})
