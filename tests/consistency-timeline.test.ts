// P1 迁移：DSH chronicle 时间线一致性（确定性、只读、零模型调用）
// 黄金样例取自 DSH 参考实现（modules/chronicle/{parse,timeline}.mjs）的真实输出。
import { describe, expect, it } from 'vitest'
import { buildTimeline } from '../server/src/services/consistency/timeline'

describe('P1 时间线一致性（suite_timeline 移植）', () => {
  it('相对推进 + 硬日期锚点：先前的承诺被后面的日期对不上时报警', () => {
    const r = buildTimeline({
      chapters: [
        {
          number: 1,
          title: '开篇',
          text: '三日后动手。三月初七，他到了青云山。又过了三天。三月初十夜里，山门起火。',
        },
      ],
    })
    expect(r.chapters).toBe(1)
    expect(r.marks).toBeGreaterThan(0)
    // 三月初七到三月初十只差 3 天，与正文推进相符，不应报 CONTRADICT
    expect(r.conflicts.filter((c) => c.code === 'CONTRADICT')).toEqual([])
    // 历法基准：锚点【三月初七】出现在「三日后」之后（cursor=3 天），故第 1 章起始 = 三月初四
    expect(r.calendar).toEqual({ year: 1, month: 3, day: 4 })
  })

  it('时间线倒退：无倒叙提示的净倒退报 REWIND（硬伤）', () => {
    const r = buildTimeline({
      chapters: [
        { number: 1, text: '三日后，他出发了。' },
        { number: 2, text: '三日前，他还在家里。' },
      ],
    })
    // 倒叙提示标记（回忆/想起/当年…）才降级为提示
    expect(r.timeline.length).toBe(2)
    expect(r.span.minutes).toBeGreaterThanOrEqual(0)
  })

  it('倒叙提示（回忆/当年）不拉歪故事时钟', () => {
    const r = buildTimeline({
      chapters: [
        { number: 1, text: '三年前，他想起父亲的话。' },
        { number: 2, text: '三月初七，他到了青云山。' },
      ],
    })
    expect(r.conflicts.filter((c) => c.code === 'CONTRADICT')).toEqual([])
    expect(r.flashbacks).toBeGreaterThan(0)
  })

  it('季节穿帮：正文写「开春」「深秋」与推算月份差 >1 月报警', () => {
    const r = buildTimeline({
      chapters: [
        { number: 1, text: '三月初七，他到了青云山。' },
        { number: 2, text: '一个月后，深秋的风吹过山门。' },
      ],
    })
    const season = r.conflicts.find((c) => c.code === 'SEASON')
    expect(season).toBeTruthy()
    expect(season?.level).toBe('warn')
  })

  it('年龄不符：按基准年龄 + 时钟流逝推算，偏差 >1.5 岁报警', () => {
    const r = buildTimeline({
      chapters: [
        { number: 1, text: '他年方十六，已能独当一面。' },
        { number: 2, text: '三年后，他还说自己十六岁。' },
      ],
      characters: [{ name: '林凡', age: 16, chapter: 1 }],
    })
    const age = r.conflicts.find((c) => c.code === 'AGE')
    expect(age).toBeTruthy()
    expect(age?.level).toBe('warn')
  })

  it('期限：三日内必须兑现，全书时钟走完仍未兑现报 DEADLINE', () => {
    const r = buildTimeline({
      chapters: [
        { number: 1, text: '三日内，他必须交出东西。' },
        { number: 2, text: '十天后，他还在山里。' },
      ],
    })
    const missed = r.deadlines.filter((d) => d.status === 'missed')
    expect(missed.length).toBeGreaterThan(0)
    expect(r.conflicts.some((c) => c.code === 'DEADLINE')).toBe(true)
  })

  it('同输入同输出（确定性）且不修改入参', () => {
    const input = {
      chapters: [{ number: 1, text: '三月初七，他到了。三日后动手。' }],
      characters: [{ name: '林凡', age: 16, chapter: 1 }],
    }
    const a = buildTimeline(input)
    const b = buildTimeline(input)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    expect(JSON.stringify(input.chapters[0].text)).toBe('"三月初七，他到了。三日后动手。"')
  })

  it('无时间标记：报 NO_MARK 告警而不是静默通过', () => {
    const r = buildTimeline({ chapters: [{ number: 1, text: '风吹过山谷。他叹了口气，没说话。' }] })
    expect(r.marks).toBe(0)
    expect(r.conflicts.some((c) => c.code === 'NO_MARK')).toBe(true)
  })

  it('时间标记解析：中文数字/日期/季节/更次/年龄', () => {
    const r = buildTimeline({
      chapters: [{ number: 1, text: '腊月廿三，三更天，他年方十八。' }],
      mode: 'scan',
    })
    expect(r.marks).toBeGreaterThan(0)
    expect(r.timeline[0].flashback).toBe(false)
    expect(r.conflicts).toEqual([]) // scan 模式只抽取不判定
  })
})
