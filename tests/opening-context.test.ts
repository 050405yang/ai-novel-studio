import { describe, expect, it } from 'vitest'
import { classifyOpeningHookType } from '../server/src/data/hookTypes'
import { countConflictSignals, findGoldenFinger } from '../server/src/data/openingSignals'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import { classifyHook } from '../server/src/services/consistency/quality/engine'
import { firstScreenConflictDensity } from '../server/src/services/review/thresholdVerdict'

describe('开篇和收尾的相邻语境', () => {
  it.each([
    ['她打了他的手机号码。', '他打了我的脸。'],
    ['他打我手机问地址。', '他抢了我的手机。'],
    ['她只打了我一个电话。', '她打了我一巴掌。'],
    ['她握紧刀叉，等着上菜。', '她握紧刀，退到墙边。'],
    ['她把土豆切成一拳大小。', '他一拳砸在桌上。'],
    ['他用杀了菌的牛奶做布丁。', '他杀了村里的猎人。'],
    ['水壶里的水滚开了。', '“滚开！”他挡在门口。'],
    ['他把球打向球门。', '他一棍打向我的肩膀。'],
    ['两人没有发生任何冲突。', '两人发生了冲突。'],
    ['她并没有拒绝。', '她拒绝了邀请。'],
    ['他从未打我。', '他没能阻止别人打我。'],
    ['他俩没有争吵。', '他俩忽然争吵起来。'],
    ['孩子没有流血。', '孩子的手在流血。'],
    ['她没有受到任何威胁。', '她没能逃脱。'],
    ['她没有收到任何威胁。', '她没有逃脱。']
  ])('辨别动作的对象和否定语境 %s / %s', (ordinary, conflict) => {
    expect(countConflictSignals(ordinary)).toBe(0)
    expect(firstScreenConflictDensity(ordinary).signalHits).toBe(0)
    expect(classifyOpeningHookType(ordinary).hookType).not.toBe('open_conflict')
    expect(countConflictSignals(conflict)).toBeGreaterThan(0)
    expect(classifyOpeningHookType(conflict).hookType).toBe('open_conflict')
  })

  it.each([
    ['已经没有任何危险。', '危险已经逼近。'],
    ['危险已经解除。', '危险还没有解除。'],
    ['危机早就过去了。', '危机还没过去。'],
    ['医生刚解除了生命危险。', '她仍有生命危险。'],
    ['他眼里没有丝毫杀意。', '他眼里涌出杀意。'],
    ['这里不存在安全威胁。', '她不是没有危险。'],
    ['他们已经化解了危机。', '他们未能化解危机。']
  ])('章首和章尾共用对已经化解或明确否认的判断 %s / %s', (resolved, active) => {
    expect(countConflictSignals(resolved)).toBe(0)
    expect(classifyHook(resolved).kind).not.toBe('crisis')
    expect(countConflictSignals(active)).toBeGreaterThan(0)
    expect(classifyHook(active).kind).toBe('crisis')
  })

  it('跳过已解除的警报，保留真实危险和行动在原文中的位置', () => {
    expect(classifyHook('警报已经解除。').kind).not.toBe('crisis')
    expect(classifyHook('警报仍在响。').kind).toBe('crisis')
    const content = '危险早已解除。她打了他的手机号码。对方冷笑一声。'
    const chapter = analyzeGoldenThree({ chapters: [{ content }] }).chapters[0]
    expect(chapter.metrics.firstConflictPos.value).toBe(content.indexOf('冷笑'))
    expect(countConflictSignals(content)).toBe(1)
  })

  it.each([
    ['只剩一个月饼。', '只剩一个月。'],
    ['还有一年级的学生。', '离开学还有一年。'],
    ['她还有三天年假。', '离行刑还有三天。']
  ])('数量和时间单位不自动等于期限 %s / %s', (ordinary, countdown) => {
    expect(classifyOpeningHookType(ordinary).hookType).not.toBe('open_deadline')
    expect(classifyHook(ordinary).kind).not.toBe('deadline')
    expect(classifyOpeningHookType(countdown).hookType).toBe('open_deadline')
    expect(classifyHook(countdown).kind).toBe('deadline')
  })
})

describe('能力关键词边界', () => {
  it.each([
    ['她从未拥有过异能。', '她拥有异能。', '异能'],
    ['他没有觉醒过任何异能。', '他觉醒了异能。', '觉醒'],
    ['她还没能觉醒异能。', '她终于觉醒异能。', '觉醒'],
    ['她没能激活系统。', '她激活了系统。', '系统'],
    ['他既无系统也无异能。', '他的异能力是透视。', '异能'],
    ['眼前的差异能够说明问题。', '这项异能能够控制水。', '异能'],
    ['坚持是他的成功法则。', '他练成了整套功法。', '功法'],
    ['她总是看重生意。', '她重生回十年前。', '重生'],
    ['他一向注重生态保护。', '她凭着重生前的记忆找到了路。', '重生'],
    ['您是我的重生父母。', '他重生了，父母还健在。', '重生'],
    ['新装的公司系统已激活。', '公司开会时，逆袭系统已激活。', '系统'],
    ['他又听见了公司的系统提示音。', '他脑海里响起系统提示音。', '系统']
  ])('排除否定和日常搭配，继续检查同段后面的线索 %s', (ordinary, power, keyword) => {
    expect(findGoldenFinger(ordinary)).toBeNull()
    expect(findGoldenFinger(ordinary + power)?.keyword).toBe(keyword)
  })
})
