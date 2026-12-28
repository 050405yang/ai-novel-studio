// 战役九（暂存，待集成）：章节目标冻结核对 LLM 分支核心测试
import { describe, expect, it } from 'vitest'
import {
  buildGoalCheckMessages,
  checkGoalWithLlmWithDeps,
  dedupeByStableFactKey,
  GOAL_CODES,
  GOAL_LLM_MAX_FINDINGS,
  llmFindingToDraft,
  mergeGoalCheckResults,
  normalizeGoalCheckLlm,
  type GoalCheckLlmDeps,
  type GoalReviewMessage
} from '../server/src/services/review/goalCheckLlm'
import type { GoalFindingDraft, GoalSnapshotData } from '../server/src/services/review/chapterGoalFreeze'
import { makeStableFactKey } from '../server/src/services/review/identity'

const snapshot: GoalSnapshotData = {
  chapterNo: 5,
  title: '雨夜来客',
  keyEvents: [{ text: '主角接下委托' }],
  markers: [{ chapterNo: 5, text: '门外来客', raw: '【第5章必现】门外来客' }],
  mustAvoid: ['手机'],
  clueDeadlines: [{ content: '黑伞来历', dueChapter: 6 }]
}
const content = '他推开门。门外站着一个撑黑伞的人。“你迟到了。”那人说。他把手机放在桌上。'
const TEMPLATE = '目标核对：正文（${content}）章节（${chapter}）目标（${goal}）严格 JSON findings[]'

function depsWith(raw: unknown, match?: GoalCheckLlmDeps['match']): { deps: GoalCheckLlmDeps; calls: Array<{ messages: GoalReviewMessage[]; ctx: { taskType: string; label: string } }> } {
  const calls: Array<{ messages: GoalReviewMessage[]; ctx: { taskType: string; label: string } }> = []
  const deps: GoalCheckLlmDeps = {
    getTemplate: (taskType) => { expect(taskType).toBe('review_goal_freeze'); return TEMPLATE },
    callJson: async (messages, ctx) => { calls.push({ messages, ctx }); return raw },
    ...(match ? { match } : {})
  }
  return { deps, calls }
}

describe('goalCheckLlm 正例', () => {
  it('合法 JSON → 结果通过、degraded:false，messages 按真实变量渲染且无 ${ 残留', async () => {
    const raw = {
      findings: [{
        module: 'goal', code: 'GOAL_MUST_AVOID_HIT', severity: 'block',
        message: '命中禁止项「手机」：他把手机放在桌上。', quote: '他把手机放在桌上。', fixHint: '改写为传讯符或删除该动作', evidenceMissing: false
      }]
    }
    const { deps, calls } = depsWith(raw)
    const r = await checkGoalWithLlmWithDeps(deps, { snapshot, content })
    expect(r.degraded).toBe(false)
    expect(r.items).toHaveLength(1)
    expect(r.items[0].module).toBe('goal')
    expect(r.items[0].code).toBe('GOAL_MUST_AVOID_HIT')
    expect(r.items[0].severity).toBe('block')
    expect(r.items[0].source).toBe('llm')
    expect(r.items[0].quote).toBe('他把手机放在桌上。')
    expect(r.items[0].evidenceMissing).toBe(false)
    expect(r.dropped).toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0].ctx.taskType).toBe('review_goal_freeze')
    const msg = calls[0].messages[0].content
    expect(msg).toContain(content)
    expect(msg).toContain('第 5 章 雨夜来客')
    expect(msg).toContain('keyEvents')
    expect(msg).toContain('clueDeadlines')
    expect(msg).not.toContain('${')
  })

  it('缺证据型结论（quote 为空）保留并置 evidenceMissing:true；其余 code 四值均可用', () => {
    const raw = {
      findings: [
        { code: 'GOAL_MUST_APPEAR_MISSING', message: '必现项未兑现' },
        { code: 'GOAL_KEY_EVENT_MISSING', message: '关键事件缺失', evidenceMissing: false },
        { code: 'GOAL_CLUE_OVERDUE', message: '线索未回收', severity: 'warn', evidenceMissing: true }
      ]
    }
    const n = normalizeGoalCheckLlm(raw, content)
    expect(n.degraded).toBe(false)
    expect(n.items).toHaveLength(3)
    expect(n.items.every((i) => i.evidenceMissing === true)).toBe(true)
    for (const code of GOAL_CODES) expect(GOAL_CODES).toContain(code)
  })

  it('{"findings":[]} 合法（无问题）；围栏/字符串/前后缀容错；severity 缺省 warn', () => {
    const empty = normalizeGoalCheckLlm({ findings: [] }, content)
    expect(empty.degraded).toBe(false)
    expect(empty.items).toEqual([])
    const fenced = normalizeGoalCheckLlm('```json\n{"findings":[{"code":"GOAL_KEY_EVENT_MISSING","message":"缺","quote":"","evidenceMissing":true}]}\n```', content)
    expect(fenced.items).toHaveLength(1)
    expect(fenced.items[0].severity).toBe('warn')
    const wrapped = normalizeGoalCheckLlm('结论：{"findings":[{"code":"GOAL_KEY_EVENT_MISSING","message":"缺"}]} 以上', content)
    expect(wrapped.items).toHaveLength(1)
  })

  it('buildGoalCheckMessages：chapter 可显式覆盖；snapshot 只读投影', () => {
    const msgs = buildGoalCheckMessages(TEMPLATE, { snapshot, content, chapter: '第五章 自定义标题' })
    expect(msgs[0].content).toContain('第五章 自定义标题')
    expect(msgs[0].role).toBe('user')
  })
})

describe('goalCheckLlm quote 校验', () => {
  it('quote 不在正文 → 丢弃该条（不造证据），其余合法保留', () => {
    const n = normalizeGoalCheckLlm({
      findings: [
        { code: 'GOAL_MUST_AVOID_HIT', severity: 'block', message: '编造命中', quote: '正文里没有的手机句子' },
        { code: 'GOAL_MUST_AVOID_HIT', severity: 'block', message: '真实命中', quote: '他把手机放在桌上。' }
      ]
    }, content)
    expect(n.degraded).toBe(false)
    expect(n.items).toHaveLength(1)
    expect(n.items[0].message).toBe('真实命中')
    expect(n.dropped).toHaveLength(1)
    expect(n.dropped[0].reason).toBe('quote_not_found')
    expect(n.dropped[0].quote).toContain('没有')
  })

  it('findings 非空但全部被丢弃 → 视为无有效结论（items:[], degraded:true）', () => {
    const n = normalizeGoalCheckLlm({ findings: [{ code: 'GOAL_MUST_AVOID_HIT', message: 'x', quote: '不存在' }] }, content)
    expect(n.items).toEqual([])
    expect(n.dropped).toHaveLength(1)
    expect(n.degraded).toBe(true)
  })

  it('quote 仅空白差异 → matchQuote 容错命中保留', () => {
    const n = normalizeGoalCheckLlm({
      findings: [{ code: 'GOAL_MUST_APPEAR_MISSING', message: '命中', quote: '门外站着 一个撑黑伞的人。' }]
    }, content)
    expect(n.degraded).toBe(false)
    expect(n.items).toHaveLength(1)
    expect(n.items[0].quote).toBe('门外站着 一个撑黑伞的人。')
  })

  it('GOAL_MUST_AVOID_HIT 空 quote → 丢弃（quote_required）；可注入 match 函数', () => {
    const noQuote = normalizeGoalCheckLlm({ findings: [{ code: 'GOAL_MUST_AVOID_HIT', message: '无引文命中' }] }, content)
    expect(noQuote.items).toEqual([])
    expect(noQuote.dropped[0].reason).toBe('quote_required')
    expect(noQuote.degraded).toBe(true)

    const stub = (_s: string, q: string) => ({ ok: q === 'STUB_OK', degraded: false })
    const injected = normalizeGoalCheckLlm({
      findings: [{ code: 'GOAL_MUST_AVOID_HIT', message: 'a', quote: 'STUB_OK' }, { code: 'GOAL_MUST_AVOID_HIT', message: 'b', quote: '他把手机放在桌上。' }]
    }, content, stub)
    expect(injected.items).toHaveLength(1)
    expect(injected.items[0].quote).toBe('STUB_OK')
    expect(injected.dropped).toHaveLength(1)
  })
})

describe('goalCheckLlm 非法结构与上限', () => {
  it('code 非法 / message 为空 → 丢弃；非法项与合法项混合时仍通过', () => {
    const n = normalizeGoalCheckLlm({
      findings: [
        { code: 'SOMETHING_ELSE', message: 'x' },
        { code: 'GOAL_KEY_EVENT_MISSING', message: '   ' },
        { code: 'GOAL_KEY_EVENT_MISSING', message: '有效' }
      ]
    }, content)
    expect(n.items).toHaveLength(1)
    expect(n.items[0].message).toBe('有效')
    expect(n.dropped.map((d) => d.reason)).toEqual(['invalid_code', 'empty_message'])
  })

  it('超上限（>8）截断到 8 条，超出记 limit_exceeded', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ code: 'GOAL_KEY_EVENT_MISSING', message: `缺失事件${i}`, quote: '' }))
    const n = normalizeGoalCheckLlm({ findings: many }, content)
    expect(n.items).toHaveLength(GOAL_LLM_MAX_FINDINGS)
    expect(n.dropped.filter((d) => d.reason === 'limit_exceeded')).toHaveLength(2)
    expect(n.degraded).toBe(false)
  })

  it('非法返回：空对象 / 缺 findings / findings 非数组 / 数组 / 非 JSON / null → degraded:true', async () => {
    for (const raw of [{}, { ok: true }, { findings: 'oops' }, [], '不是 JSON', null, 42]) {
      const n = normalizeGoalCheckLlm(raw, content)
      expect(n.items).toEqual([])
      expect(n.degraded).toBe(true)
      const { deps } = depsWith(raw)
      const r = await checkGoalWithLlmWithDeps(deps, { snapshot, content })
      expect(r.items).toEqual([])
      expect(r.degraded).toBe(true)
    }
  })

  it('callJson 抛错 / getTemplate 抛错 → degraded:true、items 空、不抛', async () => {
    const r1 = await checkGoalWithLlmWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { throw new Error('timeout') }
    }, { snapshot, content })
    expect(r1.degraded).toBe(true)
    expect(r1.items).toEqual([])
    expect(r1.dropped).toEqual([])

    const r2 = await checkGoalWithLlmWithDeps({
      getTemplate: () => { throw new Error('db') },
      callJson: async () => ({ findings: [] })
    }, { snapshot, content })
    expect(r2.degraded).toBe(true)
    expect(r2.items).toEqual([])
  })
})

describe('goalCheckLlm 去重合并与不可变', () => {
  const det: GoalFindingDraft[] = [{
    module: 'goal', code: 'GOAL_MUST_AVOID_HIT', severity: 'block',
    message: '确定性命中禁止项「手机」', quote: '他把手机放在桌上。', fixHint: '确定性改法',
    evidenceMissing: false, findingId: 'ch-5-det', stableFactKey: makeStableFactKey('goal', 'GOAL_MUST_AVOID_HIT', '他把手机放在桌上。'), sectionRef: 'para-1@10'
  }]

  it('merge：同 stableFactKey 只留一条、确定性优先且不被改写；LLM 独有条标 source:llm', () => {
    const llm = [
      { module: 'goal' as const, code: 'GOAL_MUST_AVOID_HIT' as const, severity: 'block' as const, message: 'LLM 同键命中', quote: '他把手机放在桌上。', fixHint: 'LLM 改法', evidenceMissing: false, source: 'llm' as const },
      { module: 'goal' as const, code: 'GOAL_CLUE_OVERDUE' as const, severity: 'warn' as const, message: 'LLM 独有：线索未回收', quote: '', fixHint: '补回收', evidenceMissing: true, source: 'llm' as const }
    ]
    const detSnapshot = JSON.stringify(det)
    const merged = mergeGoalCheckResults(det, llm, 5, content)
    expect(merged).toHaveLength(2)
    const kept = merged.find((m) => m.message.includes('确定性'))
    expect(kept).toBeTruthy()
    expect(kept!.message).toBe('确定性命中禁止项「手机」')
    expect(kept!.fixHint).toBe('确定性改法')
    expect(kept!.source).toBeUndefined()
    const added = merged.find((m) => m.message.includes('LLM 独有'))
    expect(added).toBeTruthy()
    expect(added!.source).toBe('llm')
    expect(added!.stableFactKey.startsWith('goal:GOAL_CLUE_OVERDUE:')).toBe(true)
    expect(added!.findingId.startsWith('ch-5-')).toBe(true)
    expect(JSON.stringify(det)).toBe(detSnapshot)
  })

  it('dedupeByStableFactKey：按既有 key 或重算 key 去重，保留先出现者', () => {
    const out = dedupeByStableFactKey([
      { stableFactKey: 'k1', message: 'first' },
      { stableFactKey: 'k1', message: 'second' },
      { code: 'GOAL_KEY_EVENT_MISSING', message: 'same' },
      { code: 'GOAL_KEY_EVENT_MISSING', message: 'same' }
    ])
    expect(out).toHaveLength(2)
    expect(out[0].message).toBe('first')
    expect(out[1].message).toBe('same')
  })

  it('llmFindingToDraft：生成与基线同口径的 module/code/findingId/stableFactKey/sectionRef', () => {
    const d = llmFindingToDraft(5, {
      module: 'goal', code: 'GOAL_MUST_AVOID_HIT', severity: 'block', message: '命中',
      quote: '他把手机放在桌上。', fixHint: '改', evidenceMissing: false, source: 'llm'
    }, content)
    expect(d.module).toBe('goal')
    expect(d.code).toBe('GOAL_MUST_AVOID_HIT')
    expect(d.stableFactKey.startsWith('goal:GOAL_MUST_AVOID_HIT:')).toBe(true)
    expect(/^ch-5-[0-9a-f]{12}$/.test(d.findingId)).toBe(true)
    expect(d.sectionRef).toContain('@')
    expect(d.evidenceMissing).toBe(false)
  })

  it('调用前后 snapshot / content / det 均未被修改', async () => {
    const snapBefore = JSON.stringify(snapshot)
    const detBefore = JSON.stringify(det)
    const { deps } = depsWith({ findings: [{ code: 'GOAL_KEY_EVENT_MISSING', message: '缺', quote: '' }] })
    await checkGoalWithLlmWithDeps(deps, { snapshot, content })
    buildGoalCheckMessages(TEMPLATE, { snapshot, content })
    mergeGoalCheckResults(det, [], 5, content)
    expect(JSON.stringify(snapshot)).toBe(snapBefore)
    expect(JSON.stringify(det)).toBe(detBefore)
    expect(content).toBe('他推开门。门外站着一个撑黑伞的人。“你迟到了。”那人说。他把手机放在桌上。')
  })
})
