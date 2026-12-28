// 战役七（D176）：钩子类型表（章尾 9 含无钩子 / 章首 6）+ classifyHook 兼容扩展
import { describe, expect, it } from 'vitest'
import { HOOK_TYPES, listHookTypes, hookTypeForLegacyKind, classifyOpeningHookType } from '../server/src/data/hookTypes'
import { classifyHook, HOOK_KIND_LABELS } from '../server/src/services/consistency/quality/engine'

describe('钩子类型表', () => {
  it('章尾 ≥6 类、章首 4–6 类，每类有 id/name/side/strength/rule/description，强度 1–3', () => {
    const close = listHookTypes('close')
    const open = listHookTypes('open')
    expect(close.length).toBeGreaterThanOrEqual(6)
    expect(open.length).toBeGreaterThanOrEqual(4)
    expect(open.length).toBeLessThanOrEqual(6)
    for (const t of HOOK_TYPES) {
      expect(t.id).toBeTruthy()
      expect(t.name).toBeTruthy()
      expect([1, 2, 3]).toContain(t.strength)
      expect(t.rule).toBeTruthy()
      expect(t.description).toBeTruthy()
      if (t.side === 'open') expect(t.pattern).toBeTruthy()
      else expect(Array.isArray(t.legacyKinds)).toBe(true)
    }
    const ids = HOOK_TYPES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('classifyHook 兼容原 kind/label/excerpt，并新增 hookType/strength/side', () => {
    const crisis = classifyHook('门外突然传来急促的警报声，危险已经逼近。')
    expect(crisis.kind).toBe('crisis')
    expect(crisis.label).toBe(HOOK_KIND_LABELS.crisis)
    expect(crisis.hookType).toBe('crisis_interrupt')
    expect(crisis.strength).toBe(3)
    expect(crisis.side).toBe('close')
    expect(crisis.excerpt.length).toBeGreaterThan(0)
    const none = classifyHook('')
    expect(none.kind).toBe('none')
    expect(none.hookType).toBe('none')
    const reveal = classifyHook('他摘下帽子，原来真正的身份一直藏在面具后面。')
    expect(reveal.hookType).toBe('reveal_reversal')
    expect(hookTypeForLegacyKind('dilemma').id).toBe('choice_pressure')
    expect(hookTypeForLegacyKind('not-a-kind').id).toBe('none')
  })

  it('章首类型判定：冲突/异常/时限/悬念/人物/场景', () => {
    expect(classifyOpeningHookType('“滚出去！”他一把推开门。').hookType).toBe('open_conflict')
    expect(classifyOpeningHookType('他今天总觉得哪里不对劲。').hookType).toBe('open_anomaly')
    expect(classifyOpeningHookType('距离期限只剩三天。').hookType).toBe('open_deadline')
    expect(classifyOpeningHookType('那个盒子到底是谁送来的？').hookType).toBe('open_question')
    expect(classifyOpeningHookType('我叫林默，是一名旧物修复师。').hookType).toBe('open_character')
    const scene = classifyOpeningHookType('雨落下来，街灯亮起。')
    expect(scene.side).toBe('open')
    expect(scene.strength).toBeGreaterThanOrEqual(1)
  })
})
