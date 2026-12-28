import { describe, expect, it } from 'vitest'
import { classifyOpeningHookType } from '../server/src/data/hookTypes'
import { countConflictSignals, findGoldenFinger } from '../server/src/data/openingSignals'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import { classifyHook } from '../server/src/services/consistency/quality/engine'
import { buildFirstScreenCounts, firstScreenConflictDensity } from '../server/src/services/review/thresholdVerdict'

describe('开篇只认有情境的线索', () => {
  it.each([
    '她打算开门迎客，喝了口茶，又拿起水果刀。',
    '他打她电话，又开车追赶公交。',
    '热水滚了。茶几上还有一封信！',
    '班长带队献血，医生刚解除了危险。',
    '“好久不见！你还好吗？”她说。'
  ])('日常句不作冲突处理 %s', (content) => {
    expect(countConflictSignals(content)).toBe(0)
    expect(classifyOpeningHookType(content).hookType).not.toBe('open_conflict')
    const chapter = analyzeGoldenThree({ chapters: [{ content }] }).chapters[0]
    expect(chapter.metrics.firstConflictPos.value).toBeNull()
  })

  it.each(['滚！', '“滚出去！”他一把推开门。', '他握紧刀。', '别抢我的东西！', '他冷笑一声。', '以后别再进这个家门。'])('真对抗仍命中 %s', (content) => {
    expect(countConflictSignals(content)).toBeGreaterThan(0)
    expect(classifyOpeningHookType(content).hookType).toBe('open_conflict')
  })

  it('跳过标点和普通动词，定位原文第一处冲突', () => {
    const content = '她还想喝茶！可对方骂了一句，又一拳砸下。'
    const chapter = analyzeGoldenThree({ chapters: [{ content }] }).chapters[0]
    expect(chapter.metrics.firstConflictPos.value).toBe(content.indexOf('骂'))
    expect(chapter.metrics.firstConflictPos.reason).toContain('骂')
  })

  it('区分旧字符命中和有语境的线索，只在首屏文字够长时提示', () => {
    expect(firstScreenConflictDensity('！' + '好'.repeat(119))).toMatchObject({ hits: 1, lowDensity: false, signalHits: 0, lowSignalDensity: true })
    expect(firstScreenConflictDensity('好'.repeat(119))).toMatchObject({ lowSignalDensity: false })
    expect(firstScreenConflictDensity('好'.repeat(300) + '拒绝')).toMatchObject({ signalHits: 0, lowSignalDensity: true })
    expect(firstScreenConflictDensity('拒绝' + '好'.repeat(300))).toMatchObject({ signalHits: 1, lowSignalDensity: false })
  })

  it('不熟悉的开头不硬套场景，时限需要时间线索', () => {
    expect(classifyOpeningHookType('她抬起了手。')).toMatchObject({ hookType: 'open_unknown', strength: 0 })
    expect(classifyOpeningHookType('账本上还有一行小字。').hookType).toBe('open_unknown')
    expect(classifyOpeningHookType('距离天亮只剩三个小时。').hookType).toBe('open_deadline')
    expect(classifyOpeningHookType('那个盒子到底是谁送来的？').hookType).toBe('open_question')
    expect(classifyHook('其他人都走了。\n只剩最后一把钥匙。').kind).toBe('none')
    expect(classifyHook('距离天亮只剩三个小时。\n她背上了包。').kind).toBe('deadline')
  })

  it('用收尾的未决问题判断，排除普通动作、已答复和背景声音', () => {
    expect(classifyHook('“收的，要看是哪一年的。”').kind).toBe('question')
    expect(classifyHook('那还得看是谁送来的。').kind).toBe('question')
    expect(classifyHook('她要看哪本书，店员就拿哪本。').kind).toBe('none')
    expect(classifyHook('要看是哪一年的。原件上写了，是去年。').kind).toBe('none')
    expect(classifyHook('门口的风铃轻轻碰了一下，又安静下来。').kind).toBe('none')
  })
})

describe('特殊能力需要文本证据', () => {
  it.each([
    '他有做饭天赋，打字是一项技能。', '她穿越人群去签到。', '新装的门禁系统和操作系统已激活。',
    '尊重生命，从我做起。', '她没有系统面板，也未觉醒异能。', '他打开控制面板，调低了功率。'
  ])('日常或否定语境无能力标记 %s', (content) => {
    expect(findGoldenFinger(content)).toBeNull()
  })

  it.each([
    ['她在门口签到。【签到系统已激活】', '系统'],
    ['他忽然觉醒，眼前浮出只有自己能看见的系统面板。', '系统'],
    ['他穿越人群，却在下一秒穿越到了异界。', '穿越'],
    ['她打开控制面板，手背上浮出了上古神器的刻印。', '神器'],
    ['他重生回十年前。', '重生'],
    ['女孩觉醒了武魂。', '觉醒']
  ])('找到第一处有效线索 %s', (content, keyword) => {
    expect(findGoldenFinger(content)?.keyword).toBe(keyword)
    expect(findGoldenFinger(content)?.excerpt).toContain(keyword)
  })

  it('两项偏好独立作用于复核清单，保留原始测量和其他问题', () => {
    const chapters = [{ content: '她把灯关了。' }]
    const normal = analyzeGoldenThree({ chapters })
    const conflictOff = analyzeGoldenThree({ chapters, config: { expectConflict: false } })
    const powerOff = analyzeGoldenThree({ chapters, config: { expectPower: false } })
    const counts = buildFirstScreenCounts(normal)
    expect(normal.chapters[0].metrics.firstConflictPos.pass).toBe(false)
    expect(normal.summary.goldenFingerReveal.pass).toBe(false)
    expect(conflictOff.chapters[0].metrics).toEqual(normal.chapters[0].metrics)
    expect(powerOff.summary.goldenFingerReveal).toEqual(normal.summary.goldenFingerReveal)
    expect(buildFirstScreenCounts(conflictOff)).toEqual({ ...counts, p1: counts.p1 - 1 })
    expect(buildFirstScreenCounts(powerOff)).toEqual({ ...counts, p2: counts.p2 - 1 })
    expect(conflictOff.chapters[0].issues.map((i) => i.metric)).toEqual(normal.chapters[0].issues.map((i) => i.metric).filter((m) => m !== 'firstConflictPos'))
    expect(powerOff.summary.issues.map((i) => i.metric)).toEqual(normal.summary.issues.map((i) => i.metric).filter((m) => m !== 'goldenFingerReveal'))
  })
})
