// 战役九（暂存，待集成）：analyze_batch（参考作品分批分析）LLM 分支核心测试
import { describe, expect, it } from 'vitest'
import {
  ANALYZE_BATCH_ERRORS,
  ANALYZE_BATCH_TASK_TYPE,
  ANALYZE_DEFAULT_PRIOR,
  ANALYZE_MAX_QUOTE_CHARS,
  analyzeBatchWithLlmWithDeps,
  analyzeBatchesWithDeps,
  buildAnalyzeBatchMessages,
  normalizeAnalyzeBatchLlm,
  retryFailedWithDeps,
  type AnalyzeBatchDeps,
  type AnalyzeBatchItem,
  type AnalyzeBatchMessage,
  type AnalyzeBatchRange
} from '../server/src/services/reference/analyzeBatchLlm'
import type { RawBatch } from '../server/src/services/reference/analyze'

const TEMPLATE = '批次正文：${batch}\n章节范围：${range}\n前序摘要：${prior}'
const QUOTE = '盒盖内侧刻着一行小字。'
const TEXT = '第一章 雨夜\n他打开木盒。盒盖内侧刻着一行小字。\n他愣住了。'
const FULL_RANGE: AnalyzeBatchRange = { text: TEXT, start: 0, end: TEXT.length, chapterIndex: 1 }

function makeMech(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: '物件证词递进',
    observation: '原作用异常物件推进信息释放。',
    explanation: '用具体物件承载信息差。',
    expectation: '读者期待解释或反转。',
    choicesConsequences: '角色为查明真相靠近危险。',
    conditions: '前文已有可回收的物件。',
    failures: '线索不回收则变成故弄玄虚。',
    questions: '能否换成行业细节？',
    noCopy: '不照搬原作人物名、设定与标志性句子。',
    evidenceQuote: QUOTE,
    ...over
  }
}

function makeRaw(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    observations: [{ chapterIndex: 1, kind: 'disclosure', summary: '先给异常物件再解释规则', evidenceQuote: QUOTE }],
    hypotheses: [{ text: '用物件承载信息差', basis: QUOTE }],
    mechanisms: [makeMech()],
    ...over
  }
}

function deterministicBatch(tag = '确定性'): RawBatch {
  return {
    observations: [{ kind: 'event', summary: `${tag}观察`, evidenceQuote: QUOTE, chapterIndex: 1 }],
    hypotheses: [{ text: `${tag}假设`, basis: '依据' }],
    mechanisms: [{
      title: `${tag}机制`,
      observation: '观察',
      explanation: '解释',
      expectation: '期待',
      choicesConsequences: '选择与后果',
      conditions: '条件',
      failures: '失效',
      questions: '问题',
      noCopy: '不可照搬',
      evidenceQuote: QUOTE
    }]
  }
}

type FakeCall = (messages: AnalyzeBatchMessage[], ctx: { taskType: string; label: string }) => unknown | Promise<unknown>

function makeDeps(call: FakeCall | unknown, opts: { template?: string | (() => string); det?: () => RawBatch } = {}): {
  deps: AnalyzeBatchDeps
  state: { msgs: AnalyzeBatchMessage[][]; ctxs: Array<{ taskType: string; label: string }>; detCalls: number; templateKeys: string[] }
} {
  const state = { msgs: [] as AnalyzeBatchMessage[][], ctxs: [] as Array<{ taskType: string; label: string }>, detCalls: 0, templateKeys: [] as string[] }
  const det = opts.det ?? (() => deterministicBatch())
  const deps: AnalyzeBatchDeps = {
    getTemplate: (taskType) => {
      state.templateKeys.push(taskType)
      if (typeof opts.template === 'function') return opts.template()
      return opts.template ?? TEMPLATE
    },
    callJson: async (messages, ctx) => {
      state.msgs.push(messages)
      state.ctxs.push(ctx)
      if (typeof call === 'function') return await (call as FakeCall)(messages, ctx)
      return call
    },
    deterministic: () => { state.detCalls += 1; return det() }
  }
  return { deps, state }
}

const BATCH_INPUT = {
  batch: TEXT,
  range: { chapterFrom: 1, chapterTo: 1 },
  prior: '前批观察：未见异常物件。',
  batchRange: FULL_RANGE,
  label: 'analyze-batch-0'
}

describe('analyzeBatchLlm 正例', () => {
  it('合法 JSON 对象 → 通过、degraded:false，messages 真实变量已渲染且无 ${ 残留，ctx.taskType 正确', async () => {
    const raw = makeRaw()
    const { deps, state } = makeDeps(raw)
    const r = await analyzeBatchWithLlmWithDeps(deps, BATCH_INPUT)
    expect(r.degraded).toBe(false)
    expect(r.reason).toBeUndefined()
    expect(r.batch.observations).toHaveLength(1)
    expect(r.batch.observations[0]).toMatchObject({ kind: 'disclosure', summary: '先给异常物件再解释规则', evidenceQuote: QUOTE, chapterIndex: 1 })
    expect(r.batch.hypotheses).toEqual([{ text: '用物件承载信息差', basis: QUOTE }])
    expect(r.batch.mechanisms).toHaveLength(1)
    expect(r.batch.mechanisms[0]).toMatchObject({ title: '物件证词递进', noCopy: '不照搬原作人物名、设定与标志性句子。', evidenceQuote: QUOTE })
    expect(state.detCalls).toBe(0)
    expect(state.templateKeys).toEqual([ANALYZE_BATCH_TASK_TYPE])
    expect(ANALYZE_BATCH_TASK_TYPE).toBe('analyze_batch')
    expect(state.ctxs[0]).toEqual({ taskType: 'analyze_batch', label: 'analyze-batch-0' })
    const content = state.msgs[0][0].content
    expect(content).toContain(TEXT)
    expect(content).toContain('第1章')
    expect(content).toContain('前批观察：未见异常物件。')
    expect(content).not.toContain('${')
  })

  it('JSON 字符串 / ```json 围栏 / 前后缀 / batch 包裹均可解析', () => {
    const json = JSON.stringify(makeRaw())
    expect(normalizeAnalyzeBatchLlm(json, FULL_RANGE).batch).not.toBeNull()
    expect(normalizeAnalyzeBatchLlm('```json\n' + json + '\n```', FULL_RANGE).batch).not.toBeNull()
    expect(normalizeAnalyzeBatchLlm('分析如下：' + json + ' 完毕', FULL_RANGE).batch).not.toBeNull()
    const wrapped = normalizeAnalyzeBatchLlm({ batch: makeRaw() }, FULL_RANGE)
    expect(wrapped.reason).toBeNull()
    expect(wrapped.batch!.mechanisms[0].title).toBe('物件证词递进')
  })

  it('observations/hypotheses 缺省视为空数组；观测条目非法则过滤，chapterIndex 缺省取批章号', () => {
    const n = normalizeAnalyzeBatchLlm({
      observations: [null, { summary: '' }, { kind: 'rhythm', summary: '节奏对比' }],
      mechanisms: [makeMech()]
    }, { ...FULL_RANGE, chapterIndex: 4 })
    expect(n.reason).toBeNull()
    expect(n.batch!.hypotheses).toEqual([])
    expect(n.batch!.observations).toEqual([{ kind: 'rhythm', summary: '节奏对比', evidenceQuote: '', chapterIndex: 4 }])

    const onlyMech = normalizeAnalyzeBatchLlm({ mechanisms: [makeMech()] }, FULL_RANGE)
    expect(onlyMech.reason).toBeNull()
    expect(onlyMech.batch!.observations).toEqual([])
    expect(onlyMech.batch!.hypotheses).toEqual([])
  })

  it('buildAnalyzeBatchMessages：range 支持字符串/对象/缺省，prior 缺省给默认文案', () => {
    const str = buildAnalyzeBatchMessages(TEMPLATE, { batch: 'B', range: '第3-5章', prior: 'P' })
    expect(str).toEqual([{ role: 'user', content: '批次正文：B\n章节范围：第3-5章\n前序摘要：P' }])
    const obj = buildAnalyzeBatchMessages(TEMPLATE, { batch: 'B', range: { chapterFrom: 3, chapterTo: 5 } })
    expect(obj[0].content).toContain('第3-5章')
    expect(obj[0].content).toContain(ANALYZE_DEFAULT_PRIOR)
    expect(obj[0].content).not.toContain('${')
    const same = buildAnalyzeBatchMessages(TEMPLATE, { batch: 'B', range: { chapterFrom: 2, chapterTo: 2 } })
    expect(same[0].content).toContain('第2章')
    const empty = buildAnalyzeBatchMessages(TEMPLATE, { batch: 'B' })
    expect(empty[0].content).toContain('未提供章节范围')
  })
})

describe('analyzeBatchLlm 非法输入 → deterministic 回退', () => {
  it('非法 JSON / 空字符串 → parse_failed；null/数字/数组 → not_object', async () => {
    expect(normalizeAnalyzeBatchLlm('不是 JSON', FULL_RANGE)).toEqual({ batch: null, reason: ANALYZE_BATCH_ERRORS.parse })
    expect(normalizeAnalyzeBatchLlm('', FULL_RANGE).reason).toBe('parse_failed')
    for (const raw of [null, 42, [], '[]']) {
      expect(normalizeAnalyzeBatchLlm(raw, FULL_RANGE).reason).toBe('not_object')
    }
  })

  it('空对象 / 缺 mechanisms / 机制缺字段 / observations 类型错 → missing_field', async () => {
    expect(normalizeAnalyzeBatchLlm({}, FULL_RANGE).reason).toBe('missing_field')
    expect(normalizeAnalyzeBatchLlm({ observations: [] }, FULL_RANGE).reason).toBe('missing_field')
    expect(normalizeAnalyzeBatchLlm({ mechanisms: 'oops' }, FULL_RANGE).reason).toBe('missing_field')
    expect(normalizeAnalyzeBatchLlm({ observations: 'oops', mechanisms: [makeMech()] }, FULL_RANGE).reason).toBe('missing_field')
    expect(normalizeAnalyzeBatchLlm({ hypotheses: {}, mechanisms: [makeMech()] }, FULL_RANGE).reason).toBe('missing_field')
    for (const field of ['title', 'observation', 'explanation', 'expectation', 'choicesConsequences', 'conditions', 'failures', 'questions', 'noCopy']) {
      const raw = makeRaw({ mechanisms: [makeMech({ [field]: '   ' })] })
      expect(normalizeAnalyzeBatchLlm(raw, FULL_RANGE).reason).toBe('missing_field')
    }
    expect(normalizeAnalyzeBatchLlm({ mechanisms: [null] }, FULL_RANGE).reason).toBe('missing_field')
  })

  it('无机制证据：mechanisms 空数组 / evidenceQuote 为空 → no_mechanism_evidence', () => {
    expect(normalizeAnalyzeBatchLlm({ mechanisms: [] }, FULL_RANGE).reason).toBe('no_mechanism_evidence')
    expect(normalizeAnalyzeBatchLlm(makeRaw({ mechanisms: [makeMech({ evidenceQuote: '  ' })] }), FULL_RANGE).reason).toBe('no_mechanism_evidence')
    expect(normalizeAnalyzeBatchLlm(makeRaw({ mechanisms: [makeMech({ evidenceQuote: undefined })] }), FULL_RANGE).reason).toBe('no_mechanism_evidence')
  })

  it('越界：引文不在正文 / 不在批范围 / 超 300 字 → out_of_range / evidence_too_long', () => {
    expect(normalizeAnalyzeBatchLlm(makeRaw({ mechanisms: [makeMech({ evidenceQuote: '正文里没有这句。' })] }), FULL_RANGE).reason).toBe('out_of_range')
    const cut = TEXT.indexOf(QUOTE)
    const beforeQuote: AnalyzeBatchRange = { text: TEXT, start: 0, end: cut, chapterIndex: 1 }
    expect(normalizeAnalyzeBatchLlm(makeRaw(), beforeQuote).reason).toBe('out_of_range')
    const afterQuote: AnalyzeBatchRange = { text: TEXT, start: cut + QUOTE.length, end: TEXT.length, chapterIndex: 1 }
    expect(normalizeAnalyzeBatchLlm(makeRaw(), afterQuote).reason).toBe('out_of_range')
    const longQuote = '字'.repeat(ANALYZE_MAX_QUOTE_CHARS + 1)
    expect(normalizeAnalyzeBatchLlm(makeRaw({ mechanisms: [makeMech({ evidenceQuote: longQuote })] }), FULL_RANGE).reason).toBe('evidence_too_long')
    expect(normalizeAnalyzeBatchLlm({ mechanisms: [makeMech({ evidenceQuote: '任意未校验正文的引文。' })] }).reason).toBeNull()
  })

  it('校验不过 → 回退 deterministic + degraded:true + reason；deterministic 返回值原样透传', async () => {
    const cases: Array<[unknown, string]> = [
      ['不是 JSON', 'parse_failed'],
      [{}, 'missing_field'],
      [{ mechanisms: [] }, 'no_mechanism_evidence'],
      [makeRaw({ mechanisms: [makeMech({ title: '' })] }), 'missing_field'],
      [makeRaw({ mechanisms: [makeMech({ evidenceQuote: '找不到的引文。' })] }), 'out_of_range']
    ]
    for (const [raw, reason] of cases) {
      const fb = deterministicBatch(`固定-${reason}`)
      const { deps, state } = makeDeps(raw, { det: () => fb })
      const r = await analyzeBatchWithLlmWithDeps(deps, BATCH_INPUT)
      expect(r.degraded).toBe(true)
      expect(r.reason).toBe(reason)
      expect(r.batch).toBe(fb)
      expect(state.detCalls).toBe(1)
    }
  })

  it('callJson 抛错 / getTemplate 抛错 → 回退 deterministic + degraded:true + llm_error，不抛', async () => {
    const fb = deterministicBatch('异常回退')
    const r1 = await analyzeBatchWithLlmWithDeps(
      { getTemplate: () => TEMPLATE, callJson: async () => { throw new Error('timeout') }, deterministic: () => fb },
      BATCH_INPUT
    )
    expect(r1.degraded).toBe(true)
    expect(r1.reason).toBe('llm_error')
    expect(r1.batch).toBe(fb)

    const r2 = await analyzeBatchWithLlmWithDeps(
      { getTemplate: () => { throw new Error('db') }, callJson: async () => makeRaw(), deterministic: () => fb },
      BATCH_INPUT
    )
    expect(r2.degraded).toBe(true)
    expect(r2.reason).toBe('llm_error')
    expect(r2.batch).toBe(fb)

    const r3 = await analyzeBatchWithLlmWithDeps(
      { getTemplate: () => TEMPLATE, callJson: async () => '不是 JSON', deterministic: () => { throw new Error('det boom') } },
      BATCH_INPUT
    )
    expect(r3.degraded).toBe(true)
    expect(r3.reason).toBe('parse_failed')
    expect(r3.batch).toEqual({ observations: [], hypotheses: [], mechanisms: [] })
  })
})

describe('analyzeBatchLlm 逐批执行与重试', () => {
  const FULL = '第1批：盒盖内侧刻着一行小字。\n第2批：盒盖内侧刻着一行小字。\n第3批：盒盖内侧刻着一行小字。'
  const batches: AnalyzeBatchItem[] = [1, 2, 3].map((n, i) => {
    const start = FULL.indexOf(`第${n}批`)
    return {
      index: i,
      chapterFrom: n,
      chapterTo: n,
      start,
      end: i + 1 < 3 ? FULL.indexOf(`第${n + 1}批`) : FULL.length,
      batchText: FULL.slice(start, i + 1 < 3 ? FULL.indexOf(`第${n + 1}批`) : FULL.length)
    }
  })

  function labelIndex(label: string): number {
    const m = label.match(/-(\d+)$/)
    return m ? Number(m[1]) : -1
  }

  it('3 批里 1 批非法 → 仅该批 degraded + reason，其余成功；不中断整轮；allDegraded:false', async () => {
    const calls: string[] = []
    const { deps } = makeDeps((_messages, ctx) => {
      calls.push(ctx.label)
      if (labelIndex(ctx.label) === 1) return { mechanisms: [makeMech({ evidenceQuote: '正文没有的引文。' })] }
      return makeRaw()
    })
    const res = await analyzeBatchesWithDeps(deps, batches, {
      fullText: FULL,
      prior: '共同前序',
      deterministic: (item) => deterministicBatch(`批次-${item.index}`)
    })
    expect(res.total).toBe(3)
    expect(res.results.map((r) => r.index)).toEqual([0, 1, 2])
    expect(res.results.map((r) => r.degraded)).toEqual([false, true, false])
    expect(res.results[1].reason).toBe('out_of_range')
    expect(res.results[1].batch.mechanisms[0].title).toBe('批次-1机制')
    expect(res.results[0].batch.mechanisms[0].title).toBe('物件证词递进')
    expect(res.degradedBatches).toEqual([1])
    expect(res.degradedCount).toBe(1)
    expect(res.allDegraded).toBe(false)
    expect(calls.sort()).toEqual(['analyze-batch-0', 'analyze-batch-1', 'analyze-batch-2'])
  })

  it('全部失败（callJson 全抛错）→ allDegraded:true，每批各自确定性回退', async () => {
    const { deps } = makeDeps(() => { throw new Error('network') })
    const res = await analyzeBatchesWithDeps(deps, batches, {
      deterministic: (item) => deterministicBatch(`兜底-${item.index}`)
    })
    expect(res.allDegraded).toBe(true)
    expect(res.degradedBatches).toEqual([0, 1, 2])
    expect(res.results.map((r) => r.reason)).toEqual(['llm_error', 'llm_error', 'llm_error'])
    expect(res.results.map((r) => r.batch.mechanisms[0].title)).toEqual(['兜底-0机制', '兜底-1机制', '兜底-2机制'])
  })

  it('空批列表 → total:0、allDegraded:false', async () => {
    const { deps } = makeDeps(makeRaw())
    const res = await analyzeBatchesWithDeps(deps, [], {})
    expect(res).toEqual({ results: [], degradedBatches: [], degradedCount: 0, total: 0, allDegraded: false })
  })

  it('retry 一次成功：仅失败批重调 callJson，其余不重复调用，degraded 清空', async () => {
    const counts: Record<string, number> = {}
    const { deps } = makeDeps((_messages, ctx) => {
      counts[ctx.label] = (counts[ctx.label] ?? 0) + 1
      if (labelIndex(ctx.label) === 1 && counts[ctx.label] === 1) return '不是 JSON'
      return makeRaw()
    })
    const opts = { fullText: FULL, deterministic: (item: AnalyzeBatchItem) => deterministicBatch(`重试-${item.index}`) }
    const first = await analyzeBatchesWithDeps(deps, batches, opts)
    expect(first.degradedBatches).toEqual([1])
    expect(first.results[1].reason).toBe('parse_failed')
    const retried = await retryFailedWithDeps(deps, batches, first, opts)
    expect(retried.allDegraded).toBe(false)
    expect(retried.degradedBatches).toEqual([])
    expect(retried.degradedCount).toBe(0)
    expect(retried.results[1].degraded).toBe(false)
    expect(retried.results[1].batch.mechanisms[0].title).toBe('物件证词递进')
    expect(counts).toEqual({ 'analyze-batch-0': 1, 'analyze-batch-1': 2, 'analyze-batch-2': 1 })
  })

  it('retry 仍失败：保留确定性回退，reason 保留，仅多调一次', async () => {
    const counts: Record<string, number> = {}
    const { deps } = makeDeps((_messages, ctx) => {
      counts[ctx.label] = (counts[ctx.label] ?? 0) + 1
      if (labelIndex(ctx.label) === 1) throw new Error('still down')
      return makeRaw()
    })
    const opts = { fullText: FULL, deterministic: (item: AnalyzeBatchItem) => deterministicBatch(`仍失败-${item.index}`) }
    const first = await analyzeBatchesWithDeps(deps, batches, opts)
    const retried = await retryFailedWithDeps(deps, batches, first, opts)
    expect(retried.degradedBatches).toEqual([1])
    expect(retried.results[1].reason).toBe('llm_error')
    expect(retried.results[1].batch.mechanisms[0].title).toBe('仍失败-1机制')
    expect(counts['analyze-batch-1']).toBe(2)
    expect(counts['analyze-batch-0']).toBe(1)
    expect(counts['analyze-batch-2']).toBe(1)
  })
})

describe('analyzeBatchLlm 不可变', () => {
  it('调用前后 raw / batchInput / batches 深比较一致，previous 结果不被修改', async () => {
    const raw = makeRaw()
    const rawBefore = JSON.stringify(raw)
    const inputBefore = JSON.stringify(BATCH_INPUT)
    const { deps } = makeDeps(() => raw)
    const r = await analyzeBatchWithLlmWithDeps(deps, BATCH_INPUT)
    expect(r.degraded).toBe(false)
    expect(JSON.stringify(raw)).toBe(rawBefore)
    expect(JSON.stringify(BATCH_INPUT)).toBe(inputBefore)
    normalizeAnalyzeBatchLlm(raw, FULL_RANGE)
    expect(JSON.stringify(raw)).toBe(rawBefore)

    const items: AnalyzeBatchItem[] = [{ index: 0, chapterFrom: 1, chapterTo: 1, start: 0, end: TEXT.length, batchText: TEXT }]
    const itemsBefore = JSON.stringify(items)
    const first = await analyzeBatchesWithDeps(deps, items, { fullText: TEXT })
    const firstBefore = JSON.stringify(first)
    await retryFailedWithDeps(deps, items, first, { fullText: TEXT })
    expect(JSON.stringify(items)).toBe(itemsBefore)
    expect(JSON.stringify(first)).toBe(firstBefore)
  })
})
