// 战役九（暂存，待集成）：开篇三章方案 LLM 分支核心测试
import { describe, expect, it } from 'vitest'
import {
  buildOpeningPlanMessages,
  CLOSE_HOOK_IDS,
  draftOpeningPlanLlmWithDeps,
  normalizeOpeningPlanLlm,
  OPEN_HOOK_IDS,
  OPENING_PLAN_ERRORS,
  openingPlanStructureError,
  type OpeningPlanDeps,
  type OpeningPlanMessage
} from '../server/src/services/craft/openingPlanLlm'
import type { OpeningPlanData } from '../server/src/services/craft/openingPlan'

const TEMPLATE = '书名：${title}\n题材：${framing}\n套路：${template}：${templateBeats}\n字数：${wordTarget}\n已有章节：${chapters}'
const OPEN_HOOK = OPEN_HOOK_IDS[0]
const CLOSE_HOOK = CLOSE_HOOK_IDS[0]

const templateFixture = { id: 'crisis_cold', name: '冷开场危机', beats: ['危机落到主角身上', '第一次应对暴露代价', '更大对手露头'] as [string, string, string] }

function makeChapter(no: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chapterNo: no,
    title: `第${no}章 规划标题`,
    positioning: `第${no}章定位`,
    mustInclude: [`第${no}章事件`],
    openingHookType: OPEN_HOOK,
    endingHookType: CLOSE_HOOK,
    wordTarget: 2000,
    conflictLevel: 3,
    ...over
  }
}

function validRaw(): Record<string, unknown> {
  return { templateId: 'crisis_cold', chapters: [makeChapter(1), makeChapter(2), makeChapter(3)] }
}

function fallbackPlan(): OpeningPlanData {
  return {
    templateId: 'crisis_cold', templateName: '冷开场危机', generatedAt: '2026-01-01T00:00:00.000Z',
    chapters: [{ chapterNo: 1, chapterId: null, title: '规则稿第1章', positioning: '规则定位', mustInclude: ['规则事件'], openingHookType: OPEN_HOOK, endingHookType: CLOSE_HOOK, wordTarget: 1800, conflictLevel: 3 }]
  }
}

function makeDeps(raw: unknown, fb: () => OpeningPlanData = fallbackPlan): { deps: OpeningPlanDeps; state: { msgs: OpeningPlanMessage[]; ctxs: Array<{ taskType: string; label: string }>; fallbackCalls: number } } {
  const state = { msgs: [] as OpeningPlanMessage[], ctxs: [] as Array<{ taskType: string; label: string }>, fallbackCalls: 0 }
  const deps: OpeningPlanDeps = {
    getTemplate: (taskType) => { expect(taskType).toBe('opening_plan'); return TEMPLATE },
    callJson: async (messages, ctx) => { state.msgs.push(messages); state.ctxs.push(ctx); return raw },
    fallback: () => { state.fallbackCalls += 1; return fb() }
  }
  return { deps, state }
}

const params = { title: '雨夜来客', framing: '都市悬疑', template: templateFixture, wordTarget: 2000, chapters: [{ chapterNo: 1, title: '第1章' }], chapterIds: [11, 12, 13] as Array<number | null> }

describe('openingPlanLlm 正例', () => {
  it('合法 3 章方案 → 通过、degraded:false，归一为 OpeningPlanData，messages 无 ${ 残留', async () => {
    const { deps, state } = makeDeps(validRaw())
    const r = await draftOpeningPlanLlmWithDeps(deps, params)
    expect(r.degraded).toBe(false)
    expect(r.plan.templateId).toBe('crisis_cold')
    expect(r.plan.templateName).toBe('冷开场危机')
    expect(r.plan.chapters).toHaveLength(3)
    expect(r.plan.chapters.map((c) => c.chapterNo)).toEqual([1, 2, 3])
    expect(r.plan.chapters.map((c) => c.chapterId)).toEqual([11, 12, 13])
    expect(r.plan.chapters[0].title).toBe('第1章 规划标题')
    expect(r.plan.chapters[0].mustInclude).toEqual(['第1章事件'])
    expect(state.fallbackCalls).toBe(0)
    expect(state.ctxs[0].taskType).toBe('opening_plan')
    const msg = state.msgs[0][0].content
    expect(msg).toContain('雨夜来客')
    expect(msg).toContain('都市悬疑')
    expect(msg).toContain('冷开场危机')
    expect(msg).toContain('危机落到主角身上；第一次应对暴露代价；更大对手露头')
    expect(msg).toContain('2000')
    expect(msg).toContain('第1章 第1章')
    expect(msg).not.toContain('${')
  })

  it('dump 钩子表：OPEN_HOOK_IDS 为章首 6 类，CLOSE_HOOK_IDS 为章尾且不含 none', () => {
    expect(OPEN_HOOK_IDS.length).toBe(6)
    expect(OPEN_HOOK_IDS).toContain('open_conflict')
    expect(CLOSE_HOOK_IDS).toContain('crisis_interrupt')
    expect(CLOSE_HOOK_IDS).not.toContain('none')
    expect(OPEN_HOOK_IDS.every((id) => !CLOSE_HOOK_IDS.includes(id))).toBe(true)
  })

  it('normalizeOpeningPlanLlm：排序按 chapterNo；字符串/围栏/前后缀可解析；缺省 ctx 用 root.templateId', () => {
    const raw = { templateId: 'mystery_hook', chapters: [makeChapter(3), makeChapter(1), makeChapter(2, { chapterNo: 2 })] }
    const n = normalizeOpeningPlanLlm(raw, { template: templateFixture, generatedAt: 'FIXED' })
    expect(n.reason).toBeNull()
    expect(n.plan!.templateId).toBe('crisis_cold')
    expect(n.plan!.generatedAt).toBe('FIXED')
    expect(n.plan!.chapters.map((c) => c.chapterNo)).toEqual([1, 2, 3])
    expect(n.plan!.chapters.map((c) => c.chapterId)).toEqual([null, null, null])
    const fenced = normalizeOpeningPlanLlm('```json\n' + JSON.stringify(validRaw()) + '\n```')
    expect(fenced.plan).not.toBeNull()
    expect(fenced.plan!.templateId).toBe('crisis_cold')
    const wrapped = normalizeOpeningPlanLlm('方案如下：' + JSON.stringify(validRaw()) + ' 完')
    expect(wrapped.plan).not.toBeNull()
  })

  it('buildOpeningPlanMessages：chapters 字符串/数组/缺省三种写法均可，缺章节给默认文案', () => {
    const withStr = buildOpeningPlanMessages(TEMPLATE, { title: 'T', framing: 'F', templateName: 'N', templateBeats: ['b1', 'b2', 'b3'], wordTarget: 2500, chapters: '第一章 初遇' })
    expect(withStr[0].content).toContain('第一章 初遇')
    const noChapters = buildOpeningPlanMessages(TEMPLATE, { title: 'T', framing: 'F', templateName: 'N', templateBeats: ['b1', 'b2', 'b3'], wordTarget: 2500 })
    expect(noChapters[0].content).toContain('暂无章节')
    expect(noChapters[0].content).not.toContain('${')
  })
})

describe('openingPlanLlm 结构错误与降级回退', () => {
  it('章数≠3（2 章 / 4 章）→ 降级回退 fallback + reason chapter_count_not_3', async () => {
    for (const chapters of [
      [makeChapter(1), makeChapter(2)],
      [makeChapter(1), makeChapter(2), makeChapter(3), makeChapter(4)]
    ]) {
      const raw = { chapters }
      expect(openingPlanStructureError(raw)).toBe(OPENING_PLAN_ERRORS.chapterCount)
      const { deps, state } = makeDeps(raw)
      const r = await draftOpeningPlanLlmWithDeps(deps, params)
      expect(r.degraded).toBe(true)
      expect(r.reason).toBe('chapter_count_not_3')
      expect(r.plan).toEqual(fallbackPlan())
      expect(state.fallbackCalls).toBe(1)
    }
  })

  it('hookType 非法：opening 用了章尾 id / ending 用了 none 或章首 id → 降级', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ openingHookType: CLOSE_HOOK }, 'invalid_opening_hook_type'],
      [{ endingHookType: 'none' }, 'invalid_ending_hook_type'],
      [{ endingHookType: OPEN_HOOK }, 'invalid_ending_hook_type'],
      [{ openingHookType: 'no_such_hook' }, 'invalid_opening_hook_type']
    ]
    for (const [over, reason] of cases) {
      const raw = { chapters: [makeChapter(1, over), makeChapter(2), makeChapter(3)] }
      expect(openingPlanStructureError(raw)).toBe(reason)
      const { deps } = makeDeps(raw)
      const r = await draftOpeningPlanLlmWithDeps(deps, params)
      expect(r.degraded).toBe(true)
      expect(r.reason).toBe(reason)
      expect(r.plan).toEqual(fallbackPlan())
    }
  })

  it('缺必填字段：空 title / 空 positioning / mustInclude 空 / wordTarget 越界 / conflictLevel 越界 / chapterNo 重复 → 降级', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ title: '   ' }, 'missing_title'],
      [{ positioning: '' }, 'missing_positioning'],
      [{ mustInclude: [] }, 'must_include_empty'],
      [{ wordTarget: 0 }, 'invalid_word_target'],
      [{ wordTarget: 999999 }, 'invalid_word_target'],
      [{ conflictLevel: 6 }, 'invalid_conflict_level'],
      [{ conflictLevel: 0 }, 'invalid_conflict_level'],
      [{ chapterNo: 9 }, 'invalid_chapter_no']
    ]
    for (const [over, reason] of cases) {
      const raw = { chapters: [makeChapter(1, over), makeChapter(2), makeChapter(3)] }
      expect(openingPlanStructureError(raw)).toBe(reason)
      const n = normalizeOpeningPlanLlm(raw)
      expect(n.plan).toBeNull()
      expect(n.reason).toBe(reason)
    }
    const dup = { chapters: [makeChapter(1), makeChapter(1), makeChapter(3)] }
    expect(openingPlanStructureError(dup)).toBe('invalid_chapter_no')
  })

  it('非法 JSON / 空对象 / 数组 / 缺少 chapters → 回退 fallback + degraded:true', async () => {
    const raws: unknown[] = ['不是 JSON', '', {}, [], { chapters: 'oops' }, null, 42]
    for (const raw of raws) {
      const { deps, state } = makeDeps(raw)
      const r = await draftOpeningPlanLlmWithDeps(deps, params)
      expect(r.degraded).toBe(true)
      expect(r.plan).toEqual(fallbackPlan())
      expect(state.fallbackCalls).toBe(1)
      expect(r.reason).toBeTruthy()
    }
    expect(normalizeOpeningPlanLlm('不是 JSON').reason).toBe('parse_failed')
    expect(normalizeOpeningPlanLlm({}).reason).toBe('chapters_not_array')
    expect(normalizeOpeningPlanLlm({ chapters: 'oops' }).reason).toBe('chapters_not_array')
  })

  it('callJson 抛错 / getTemplate 抛错 → 回退 fallback + degraded:true + llm_error，不抛', async () => {
    const fb = fallbackPlan()
    const r1 = await draftOpeningPlanLlmWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { throw new Error('timeout') },
      fallback: () => fb
    }, params)
    expect(r1.degraded).toBe(true)
    expect(r1.reason).toBe('llm_error')
    expect(r1.plan).toBe(fb)

    const r2 = await draftOpeningPlanLlmWithDeps({
      getTemplate: () => { throw new Error('db') },
      callJson: async () => validRaw(),
      fallback: () => fb
    }, params)
    expect(r2.degraded).toBe(true)
    expect(r2.reason).toBe('llm_error')
    expect(r2.plan).toBe(fb)
  })

  it('fallback 被调用且返回值原样透传（同一引用）', async () => {
    const fb = fallbackPlan()
    const { deps, state } = makeDeps('bad', () => fb)
    const r = await draftOpeningPlanLlmWithDeps(deps, params)
    expect(state.fallbackCalls).toBe(1)
    expect(r.plan).toBe(fb)
    expect(r.degraded).toBe(true)
  })

  it('params.template 缺失 → 直接回退 fallback + degraded:true，不调 callJson', async () => {
    let called = false
    const fb = fallbackPlan()
    const r = await draftOpeningPlanLlmWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { called = true; return validRaw() },
      fallback: () => fb
    }, { ...params, template: undefined as never })
    expect(called).toBe(false)
    expect(r.degraded).toBe(true)
    expect(r.plan).toBe(fb)
  })
})

describe('openingPlanLlm 不可变', () => {
  it('调用前后 params / template / 返回 raw 对象深比较一致', async () => {
    const raw = validRaw()
    const rawBefore = JSON.stringify(raw)
    const paramsBefore = JSON.stringify(params)
    const { deps } = makeDeps(raw)
    await draftOpeningPlanLlmWithDeps(deps, params)
    expect(JSON.stringify(raw)).toBe(rawBefore)
    expect(JSON.stringify(params)).toBe(paramsBefore)
    expect(templateFixture.beats).toEqual(['危机落到主角身上', '第一次应对暴露代价', '更大对手露头'])
  })
})
