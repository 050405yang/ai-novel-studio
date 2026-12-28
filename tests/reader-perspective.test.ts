// 战役九（暂存，待集成）：读者视角独立审读 readerPerspective 测试
import { describe, expect, it } from 'vitest'
import {
  buildReaderFindings,
  buildReaderMessages,
  emptyReaderReview,
  normalizeReaderReview,
  READER_LIMITS,
  runReaderReviewWithDeps,
  SEVERITY_TABLE,
  severityForDropPoints,
  type ReaderDeps,
  type ReaderFinding
} from '../server/src/services/review/readerPerspective'
import { isFixWarranted } from '../server/src/services/reviewPolicy'

const TEMPLATE = '目标平台：${platformProfile}\n待审正文：\n${chapters}'
const chapters = [
  { chapterNo: 1, title: '初遇', content: '他推开门。门外站着一个撑黑伞的人。“你迟到了。”那人说。' },
  { chapterNo: 2, title: '夜路', content: '雨水顺着屋檐往下淌。他忽然停住脚步，回头看了一眼。' }
]
const contentText = chapters.map((c) => c.content).join('\n')
const baseParams = { novelId: 1, chapterId: 11, chapters }

function depsWith(raw: unknown, extra: Partial<ReaderDeps> = {}): ReaderDeps {
  return { getTemplate: () => TEMPLATE, callJson: async () => raw, ...extra }
}

describe('readerPerspective 正例与证据校验', () => {
  it('正例：wouldContinue=false + 命中原文的 dropPoint → 落 1 条 reader finding，severity 正确且带稳定标识', async () => {
    const r = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [{ chapterNo: 1, quote: '“你迟到了。”那人说。', why: '对话没头没尾' }],
      wantNext: ['想知道撑伞人是谁'],
      scores: { attraction: 40, emotion: 55, curiosity: 60, payoff: 30 },
      oneLiner: '气氛够，但抓力偏弱',
      complaints: ['节奏慢'],
      praise: ['氛围好']
    }), baseParams)
    expect(r.degraded).toBe(false)
    expect(r.review.wouldContinue).toBe(false)
    expect(r.review.oneLiner).toBe('气氛够，但抓力偏弱')
    expect(r.findings).toHaveLength(1)
    const f = r.findings[0]
    expect(f.severity).toBe('info')
    expect(f.module).toBe('reader')
    expect(f.source).toBe('reader_perspective')
    expect(f.origin).toBe('ai')
    expect(f.chapterNo).toBe(1)
    expect(f.quote).toBe('“你迟到了。”那人说。')
    expect(f.stableFactKey.startsWith('reader:READER_DROP_POINT:')).toBe(true)
    expect(f.findingId.startsWith('ch-11-')).toBe(true)
  })

  it('quote 不在正文 → 被丢弃且不进 findings；命中容错（空白归一）的 quote 保留', async () => {
    const raw = {
      wouldContinue: true,
      dropPoints: [
        { chapterNo: 1, quote: '根本不存在的句子', why: '编造' },
        { chapterNo: 1, quote: '门外站着 一个撑黑伞的人。', why: '容错匹配' }
      ],
      oneLiner: '还行'
    }
    const n = normalizeReaderReview(raw, contentText)
    expect(n.droppedQuotes).toHaveLength(1)
    expect(n.droppedQuotes[0].quote).toContain('不存在')
    expect(n.droppedQuotes[0].reason).toBe('quote_not_found')
    expect(n.review.dropPoints).toHaveLength(1)
    expect(n.review.dropPoints[0].quote).toBe('门外站着 一个撑黑伞的人。')

    const r = await runReaderReviewWithDeps(depsWith(raw), baseParams)
    expect(r.findings).toHaveLength(1)
    expect(r.findings[0].quote).toBe('门外站着 一个撑黑伞的人。')
    expect(r.droppedQuotes).toHaveLength(1)
  })

  it('可注入匹配函数：自定义 match 决定 quote 是否成立，不命中者进 droppedQuotes', () => {
    const stub = (_source: string, quote: string) => ({ ok: quote === 'STUB_OK', degraded: false })
    const n = normalizeReaderReview({
      wouldContinue: true,
      dropPoints: [{ chapterNo: 1, quote: 'STUB_OK', why: 'ok' }, { chapterNo: 1, quote: '他推开门。', why: 'stub 判否' }]
    }, contentText, stub)
    expect(n.review.dropPoints.map((d) => d.quote)).toEqual(['STUB_OK'])
    expect(n.droppedQuotes).toHaveLength(1)
    expect(n.droppedQuotes[0].quote).toBe('他推开门。')
  })
})

describe('readerPerspective 失败降级', () => {
  it('callJson 抛错 → degraded:true、findings 为空、不抛', async () => {
    const r = await runReaderReviewWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { throw new Error('llm timeout') }
    }, baseParams)
    expect(r.degraded).toBe(true)
    expect(r.findings).toEqual([])
    expect(r.review).toEqual(emptyReaderReview(true))
  })

  it('返回非法（非 JSON 字符串 / 空对象）→ degraded:true 且 findings 为空', async () => {
    const notJson = await runReaderReviewWithDeps(depsWith('这不是 JSON'), baseParams)
    expect(notJson.degraded).toBe(true)
    expect(notJson.findings).toEqual([])
    const emptyObj = await runReaderReviewWithDeps(depsWith({}), baseParams)
    expect(emptyObj.degraded).toBe(true)
    expect(emptyObj.findings).toEqual([])
  })

  it('返回带 ```json 围栏的字符串 → 容错解析成功', async () => {
    const r = await runReaderReviewWithDeps(depsWith('```json\n{"wouldContinue": true, "oneLiner": "能读下去"}\n```'), baseParams)
    expect(r.degraded).toBe(false)
    expect(r.review.wouldContinue).toBe(true)
    expect(r.review.oneLiner).toBe('能读下去')
    expect(r.findings).toEqual([])
  })

  it('persistFindings 抛错 → 整体降级为 degraded:true、findings 为空、不抛', async () => {
    const r = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [{ chapterNo: 1, quote: '他推开门。', why: '开头平淡' }]
    }, { persistFindings: () => { throw new Error('db busy') } }), baseParams)
    expect(r.degraded).toBe(true)
    expect(r.findings).toEqual([])
  })

  it('persistFindings 收到与返回值一致的 findings', async () => {
    let persisted: ReaderFinding[] = []
    const r = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [{ chapterNo: 1, quote: '他推开门。', why: '开头平淡' }]
    }, { persistFindings: (fs) => { persisted = fs } }), baseParams)
    expect(r.degraded).toBe(false)
    expect(persisted).toHaveLength(1)
    expect(persisted[0].findingId).toBe(r.findings[0].findingId)
  })
})

describe('readerPerspective 上限、评分刻度与默认值', () => {
  it('超上限字段被截断：dropPoints≤5、wantNext≤5、complaints≤4、praise≤3', () => {
    const n = normalizeReaderReview({
      wouldContinue: true,
      dropPoints: Array.from({ length: 7 }, (_, i) => ({ chapterNo: 1, quote: '他推开门。', why: `点${i}` })),
      wantNext: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      complaints: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
      praise: ['p1', 'p2', 'p3', 'p4', 'p5'],
      oneLiner: 'x'
    }, contentText)
    expect(n.review.dropPoints.length).toBe(READER_LIMITS.dropPoints)
    expect(n.review.wantNext.length).toBe(READER_LIMITS.wantNext)
    expect(n.review.complaints.length).toBe(READER_LIMITS.complaints)
    expect(n.review.praise.length).toBe(READER_LIMITS.praise)
  })

  it('scores 按基线 rubric 的 0-100 刻度取整 clamp；非法字段回退 null/默认', () => {
    const n = normalizeReaderReview({
      wouldContinue: 'false',
      scores: { attraction: 150, emotion: -20, curiosity: '75', payoff: 'abc' },
      dropPoints: [{ chapterNo: 1, quote: '', why: '空引文丢弃' }, null]
    }, contentText)
    expect(n.review.wouldContinue).toBe(false)
    expect(n.review.scores).toEqual({ attraction: 100, emotion: 0, curiosity: 75, payoff: null })
    expect(n.review.dropPoints).toEqual([])
    expect(n.review.wantNext).toEqual([])
    expect(n.review.complaints).toEqual([])
    expect(n.review.praise).toEqual([])
    expect(n.review.oneLiner).toBe('')
    expect(n.review.degraded).toBe(false)
  })

  it('wouldContinue 非法值回退 null；空文本不抛错', () => {
    const n = normalizeReaderReview({ wouldContinue: '也许吧', oneLiner: '有亮点' }, '')
    expect(n.review.wouldContinue).toBeNull()
    const empty = normalizeReaderReview(null, '')
    expect(empty.review).toEqual(emptyReaderReview(true))
  })
})

describe('readerPerspective severity 服务端映射与自动修隔离', () => {
  it('同章 dropPoints 计数映射：3 条→block、2 条→warn、1 条→info（按章独立计数）', async () => {
    const r3 = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [
        { chapterNo: 1, quote: '他推开门。', why: '1' },
        { chapterNo: 1, quote: '门外站着一个撑黑伞的人。', why: '2' },
        { chapterNo: 1, quote: '“你迟到了。”', why: '3' }
      ]
    }), baseParams)
    expect(r3.findings).toHaveLength(3)
    expect(r3.findings.every((f) => f.severity === 'block')).toBe(true)

    const r2 = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [
        { chapterNo: 1, quote: '他推开门。', why: '1' },
        { chapterNo: 1, quote: '门外站着一个撑黑伞的人。', why: '2' }
      ]
    }), baseParams)
    expect(r2.findings.every((f) => f.severity === 'warn')).toBe(true)

    const mixed = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [
        { chapterNo: 1, quote: '他推开门。', why: '1' },
        { chapterNo: 1, quote: '门外站着一个撑黑伞的人。', why: '2' },
        { chapterNo: 2, quote: '雨水顺着屋檐往下淌。', why: '3' }
      ]
    }), baseParams)
    expect(mixed.findings.filter((f) => f.chapterNo === 1).every((f) => f.severity === 'warn')).toBe(true)
    expect(mixed.findings.filter((f) => f.chapterNo === 2).every((f) => f.severity === 'info')).toBe(true)
  })

  it('severityForDropPoints 与 SEVERITY_TABLE 边界：0/1→info、2→warn、3/4→block', () => {
    expect(SEVERITY_TABLE.length).toBe(3)
    expect(severityForDropPoints(0)).toBe('info')
    expect(severityForDropPoints(1)).toBe('info')
    expect(severityForDropPoints(2)).toBe('warn')
    expect(severityForDropPoints(3)).toBe('block')
    expect(severityForDropPoints(99)).toBe('block')
    expect(severityForDropPoints(Number.NaN)).toBe('info')
  })

  it('读者 findings 不触发 isFixWarranted 的 high 分支（severity 只会是 block/warn/info）', async () => {
    const r = await runReaderReviewWithDeps(depsWith({
      wouldContinue: false,
      dropPoints: [
        { chapterNo: 1, quote: '他推开门。', why: '1' },
        { chapterNo: 1, quote: '门外站着一个撑黑伞的人。', why: '2' },
        { chapterNo: 1, quote: '“你迟到了。”', why: '3' }
      ]
    }), baseParams)
    expect(r.findings.every((f) => f.severity !== 'high')).toBe(true)
    expect(isFixWarranted(70, r.findings)).toBe(false)
    expect(isFixWarranted(80, r.findings)).toBe(false)
  })

  it('buildReaderFindings：同引文同章生成稳定 factKey/findingId，不同引文不同', () => {
    const a = buildReaderFindings(5, [{ chapterNo: 1, quote: '他推开门。', why: 'a' }, { chapterNo: 1, quote: '他推开门。', why: 'b' }])
    expect(a[0].stableFactKey).toBe(a[1].stableFactKey)
    expect(a[0].findingId).toBe(a[1].findingId)
    const b = buildReaderFindings(5, [{ chapterNo: 1, quote: '门外站着一个撑黑伞的人。', why: 'c' }])
    expect(b[0].stableFactKey).not.toBe(a[0].stableFactKey)
  })
})

describe('readerPerspective 消息构建（只给正文+平台）', () => {
  it('buildReaderMessages 渲染模板：含章节号/标题/正文与目标平台，不残留占位符', () => {
    const msgs = buildReaderMessages(TEMPLATE, chapters, { platformProfile: '番茄：快节奏、强钩子' })
    expect(msgs).toHaveLength(1)
    expect(msgs[0].role).toBe('user')
    expect(msgs[0].content).toContain('第1章 初遇')
    expect(msgs[0].content).toContain('他推开门。')
    expect(msgs[0].content).toContain('第2章 夜路')
    expect(msgs[0].content).toContain('番茄：快节奏、强钩子')
    expect(msgs[0].content).not.toContain('${')
  })

  it('未传 platformProfile → 使用默认文案，不出现 undefined', () => {
    const msgs = buildReaderMessages(TEMPLATE, chapters)
    expect(msgs[0].content).toContain('未指定')
    expect(msgs[0].content).not.toContain('undefined')
  })
})
