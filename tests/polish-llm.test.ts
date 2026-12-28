// 战役九（暂存，待集成）：润色三批 LLM 分支核心（llmPolish）测试
import { describe, expect, it } from 'vitest'
import {
  buildPolishMessages,
  lengthRatioOf,
  normalizePolishOutput,
  POLISH_LENGTH_RATIO,
  POLISH_TASK_TYPES,
  polishBatchWithLlm,
  type LlmPolishDeps,
  type PolishCallContext,
  type PolishMessage
} from '../server/src/services/polish/llmPolish'

const TEMPLATES: Record<string, string> = {
  polish_expression: 'EXPR 表达清理：${content}',
  polish_rhythm: 'RHYTHM 节奏重塑：${content}',
  polish_platform: 'PLATFORM 平台格式：${content}\n规则：${platformProfile}'
}

const BEFORE = '他缓缓抬起头，仿佛在诉说着什么，空气仿佛凝固，屋里静了下来。'
const GOOD_AFTER = '他慢慢抬起头，屋里的声响都停了，屋里静了下来。'

function makeDeps(raw: unknown, over: Partial<LlmPolishDeps> = {}): { deps: LlmPolishDeps; calls: Array<{ messages: PolishMessage[]; ctx: PolishCallContext }> } {
  const calls: Array<{ messages: PolishMessage[]; ctx: PolishCallContext }> = []
  const deps: LlmPolishDeps = {
    getTemplate: (taskType) => TEMPLATES[taskType] ?? '',
    callJson: async (messages, ctx) => { calls.push({ messages, ctx }); return raw },
    ...over
  }
  return { deps, calls }
}

describe('polishBatchWithLlm 正例', () => {
  it('合法 JSON → 返回新内容、degraded:false，callJson 收到 messages 且模板占位符已替换', async () => {
    const { deps, calls } = makeDeps({ content: GOOD_AFTER })
    const r = await polishBatchWithLlm(deps, { chapterId: 7, content: BEFORE }, 'expression')
    expect(r.degraded).toBe(false)
    expect(r.content).toBe(GOOD_AFTER)
    expect(r.batchKind).toBe('expression')
    expect(r.reason).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0].ctx.taskType).toBe('polish_expression')
    expect(calls[0].ctx.batchKind).toBe('expression')
    expect(calls[0].ctx.chapterId).toBe(7)
    expect(calls[0].messages).toHaveLength(1)
    expect(calls[0].messages[0].role).toBe('user')
    expect(calls[0].messages[0].content).toContain(BEFORE)
    expect(calls[0].messages[0].content).toContain('EXPR 表达清理：')
    expect(calls[0].messages[0].content).not.toContain('${')
  })

  it('三种 kind 各自读取正确模板 taskType（polish_expression / polish_rhythm / polish_platform）', async () => {
    const seen: string[] = []
    const deps: LlmPolishDeps = {
      getTemplate: (t) => { seen.push(t); return TEMPLATES[t] ?? '' },
      callJson: async () => ({ content: BEFORE }),
      platformProfile: '番茄：短段、强钩子'
    }
    await polishBatchWithLlm(deps, { content: BEFORE }, 'expression')
    await polishBatchWithLlm(deps, { content: BEFORE }, 'rhythm')
    const plat = await polishBatchWithLlm(deps, { content: BEFORE }, 'platform')
    expect(seen).toEqual([POLISH_TASK_TYPES.expression, POLISH_TASK_TYPES.rhythm, POLISH_TASK_TYPES.platform])
    expect(seen).toEqual(['polish_expression', 'polish_rhythm', 'polish_platform'])
    expect(plat.degraded).toBe(false)
  })

  it('platform 批把 platformProfile 填入模板；未给时用默认文案而非 undefined', () => {
    const withProfile = buildPolishMessages(TEMPLATES.polish_platform, { content: '正文' }, 'platform', '起点：节奏稳')
    expect(withProfile[0].content).toContain('起点：节奏稳')
    expect(withProfile[0].content).toContain('正文')
    expect(withProfile[0].content).not.toContain('${')
    const noProfile = buildPolishMessages(TEMPLATES.polish_platform, { content: '正文' }, 'platform')
    expect(noProfile[0].content).toContain('未指定')
    expect(noProfile[0].content).not.toContain('undefined')
  })

  it('buildPolishMessages 只替换 content 变量（expression 模板不含平台变量也不报错）', () => {
    const msgs = buildPolishMessages(TEMPLATES.polish_expression, { content: '甲乙丙' }, 'expression')
    expect(msgs[0].content).toBe('EXPR 表达清理：甲乙丙')
  })

  it('normalizePolishOutput 容错：```json 围栏 / 首尾解释文字 / 正文内含花括号', () => {
    expect(normalizePolishOutput('```json\n{"content":"围栏 JSON"}\n```', BEFORE)).toBe('围栏 JSON')
    expect(normalizePolishOutput('好的，结果如下：{"content":"带前后缀"} 以上。', BEFORE)).toBe('带前后缀')
    expect(normalizePolishOutput({ content: '正文{含 braces}' }, BEFORE)).toBe('正文{含 braces}')
    expect(normalizePolishOutput('{"content":"甲《乙》丙"}', BEFORE)).toBe('甲《乙》丙')
  })
})

describe('polishBatchWithLlm 非法/失败回退', () => {
  it('非法 JSON 字符串 → 回退 before + degraded:true + reason invalid_output', async () => {
    const { deps } = makeDeps('这不是 JSON')
    const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'expression')
    expect(r.degraded).toBe(true)
    expect(r.content).toBe(BEFORE)
    expect(r.reason).toBe('invalid_output')
  })

  it('空 content / 非字符串 content / 数组 / null → 回退 before + degraded:true', async () => {
    for (const raw of [{ content: '' }, { content: '   ' }, { content: 123 }, { content: null }, [], null, { text: 'x' }]) {
      const { deps } = makeDeps(raw)
      const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'rhythm')
      expect(r.degraded).toBe(true)
      expect(r.content).toBe(BEFORE)
      expect(r.reason).toBe('invalid_output')
    }
  })

  it('callJson 抛错 → 回退 before + degraded:true + reason llm_error，不抛', async () => {
    const deps: LlmPolishDeps = {
      getTemplate: (t) => TEMPLATES[t] ?? '',
      callJson: async () => { throw new Error('network down') }
    }
    const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'expression')
    expect(r.degraded).toBe(true)
    expect(r.content).toBe(BEFORE)
    expect(r.reason).toBe('llm_error')
  })

  it('getTemplate 抛错 → 同样回退 llm_error，不抛', async () => {
    const deps: LlmPolishDeps = {
      getTemplate: () => { throw new Error('db error') },
      callJson: async () => ({ content: BEFORE })
    }
    const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'expression')
    expect(r.degraded).toBe(true)
    expect(r.content).toBe(BEFORE)
    expect(r.reason).toBe('llm_error')
  })

  it('checkFidelity 返回 ok:false → 回退 before + degraded:true，并保留其 reason', async () => {
    let seenArgs: [string, string] | null = null
    const { deps } = makeDeps({ content: GOOD_AFTER }, {
      checkFidelity: (b, a) => { seenArgs = [b, a]; return { ok: false, reason: 'missing_protected_name' } }
    })
    const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'expression')
    expect(r.degraded).toBe(true)
    expect(r.content).toBe(BEFORE)
    expect(r.reason).toBe('missing_protected_name')
    expect(seenArgs).toEqual([BEFORE, GOOD_AFTER])
  })

  it('checkFidelity 返回 ok:false 且无 reason → reason 为 fidelity_failed', async () => {
    const { deps } = makeDeps({ content: GOOD_AFTER }, { checkFidelity: () => ({ ok: false }) })
    const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'expression')
    expect(r.degraded).toBe(true)
    expect(r.reason).toBe('fidelity_failed')
  })
})

describe('polishBatchWithLlm 长度门槛与 before 语义', () => {
  it('长度越界（过短/过长）→ 回退 before + reason length_out_of_range', async () => {
    const base = '甲'.repeat(100)
    const tooShort = '甲'.repeat(40)
    const tooLong = '甲'.repeat(160)
    const rShort = await polishBatchWithLlm(makeDeps({ content: tooShort }).deps, { content: base }, 'expression')
    expect(rShort.degraded).toBe(true)
    expect(rShort.content).toBe(base)
    expect(rShort.reason).toBe('length_out_of_range')
    const rLong = await polishBatchWithLlm(makeDeps({ content: tooLong }).deps, { content: base }, 'expression')
    expect(rLong.degraded).toBe(true)
    expect(rLong.content).toBe(base)
    expect(rLong.reason).toBe('length_out_of_range')
  })

  it('长度边界：恰为 0.5x 与 1.5x 通过；可传自定义 bounds', async () => {
    const base = '甲'.repeat(100)
    for (const ok of ['甲'.repeat(50), '甲'.repeat(150)]) {
      const r = await polishBatchWithLlm(makeDeps({ content: ok }).deps, { content: base }, 'expression')
      expect(r.degraded).toBe(false)
      expect(r.content).toBe(ok)
    }
    const strict = await polishBatchWithLlm(makeDeps({ content: '甲'.repeat(80) }).deps, { content: base }, 'expression', { minRatio: 0.9, maxRatio: 1.1 })
    expect(strict.degraded).toBe(true)
    expect(strict.reason).toBe('length_out_of_range')
  })

  it('lengthRatioOf：正常比值、空 before 边界', () => {
    expect(lengthRatioOf('甲'.repeat(100), '甲'.repeat(50))).toBe(0.5)
    expect(lengthRatioOf('', '')).toBe(1)
    expect(lengthRatioOf('', 'x')).toBe(Number.POSITIVE_INFINITY)
    expect(POLISH_LENGTH_RATIO.min).toBe(0.5)
    expect(POLISH_LENGTH_RATIO.max).toBe(1.5)
  })

  it('batch 同时给 content 与 before：LLM 收到 content，失败回退 before', async () => {
    const calls: PolishMessage[][] = []
    const deps: LlmPolishDeps = {
      getTemplate: (t) => TEMPLATES[t] ?? '',
      callJson: async (messages) => { calls.push(messages); throw new Error('boom') }
    }
    const r = await polishBatchWithLlm(deps, { content: '当前正文', before: '原始正文' }, 'expression')
    expect(calls[0][0].content).toContain('当前正文')
    expect(r.content).toBe('原始正文')
    expect(r.degraded).toBe(true)
  })

  it('未知 batchKind（运行时非法值）→ 直接回退 degraded:true 且不调用 callJson', async () => {
    const { deps, calls } = makeDeps({ content: GOOD_AFTER })
    const r = await polishBatchWithLlm(deps, { content: BEFORE }, 'unknown' as never)
    expect(r.degraded).toBe(true)
    expect(r.content).toBe(BEFORE)
    expect(r.reason).toBe('unknown_batch_kind')
    expect(calls).toHaveLength(0)
  })
})
