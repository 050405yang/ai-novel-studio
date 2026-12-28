// 战役九（暂存，待集成）：跨视角弃书点→优先级共识纯函数测试
import { describe, expect, it } from 'vitest'
import {
  consensusPriority,
  CONSENSUS_P1_MIN,
  CONSENSUS_P2_MIN,
  coverageLabel,
  priorityForPerspectiveCount,
  SINGLE_SOURCE_NOTE
} from '../server/src/services/review/perspectiveConsensus'

describe('perspectiveConsensus 视角计数→P1/P2/P3', () => {
  it('正例：同章 3 视角→P1，2 视角→P2，1 视角→P3', () => {
    const three = consensusPriority([
      { perspective: '追读读者', chapterNo: 1, quote: 'a' },
      { perspective: '新读者', chapterNo: 1, quote: 'b' },
      { perspective: '平台编辑', chapterNo: 1, quote: 'c' }
    ])
    expect(three).toEqual([{ chapterNo: 1, perspectives: ['平台编辑', '新读者', '追读读者'].sort(), priority: 'P1' }])

    const two = consensusPriority([
      { perspective: 'A', chapterNo: 2 },
      { perspective: 'B', chapterNo: 2 }
    ])
    expect(two[0].priority).toBe('P2')
    expect(two[0].perspectives).toEqual(['A', 'B'])

    const one = consensusPriority([{ perspective: 'A', chapterNo: 3 }])
    expect(one[0].priority).toBe('P3')
    expect(one[0].perspectives).toEqual(['A'])
  })

  it('边界：同视角多条只计 1（3 条同视角仍 P3）', () => {
    const items = consensusPriority([
      { perspective: 'A', chapterNo: 1, quote: 'q1' },
      { perspective: 'A', chapterNo: 1, quote: 'q2' },
      { perspective: ' A ', chapterNo: 1, quote: 'q3' }
    ])
    expect(items.length).toBe(1)
    expect(items[0].perspectives).toEqual(['A'])
    expect(items[0].priority).toBe('P3')
  })

  it('边界：不同章独立聚合不互相抬级，输出按章号升序', () => {
    const items = consensusPriority([
      { perspective: 'A', chapterNo: 5 },
      { perspective: 'B', chapterNo: 5 },
      { perspective: 'A', chapterNo: 2 },
      { perspective: 'B', chapterNo: 2 },
      { perspective: 'C', chapterNo: 2 }
    ])
    expect(items.map((i) => i.chapterNo)).toEqual([2, 5])
    expect(items[0].priority).toBe('P1')
    expect(items[1].priority).toBe('P2')
  })

  it('反例/边界：非法章号被忽略，空视角归为 unknown 且只计 1，空输入返回空数组', () => {
    const items = consensusPriority([
      { perspective: '', chapterNo: 1 },
      { perspective: '  ', chapterNo: 1 },
      { perspective: 'A', chapterNo: 0 },
      { perspective: 'A', chapterNo: -2 },
      { perspective: 'A', chapterNo: Number.NaN }
    ])
    expect(items).toEqual([{ chapterNo: 1, perspectives: ['unknown'], priority: 'P3' }])
    expect(consensusPriority([])).toEqual([])
  })

  it('边界：priorityForPerspectiveCount 阈值与可配置上下限', () => {
    expect(priorityForPerspectiveCount(0)).toBe('P3')
    expect(priorityForPerspectiveCount(1)).toBe('P3')
    expect(priorityForPerspectiveCount(CONSENSUS_P2_MIN)).toBe('P2')
    expect(priorityForPerspectiveCount(CONSENSUS_P1_MIN)).toBe('P1')
    expect(priorityForPerspectiveCount(4)).toBe('P1')
    expect(priorityForPerspectiveCount(2, { p1Min: 2 })).toBe('P1')
    expect(priorityForPerspectiveCount(1, { p2Min: 1 })).toBe('P2')
  })

  it('coverageLabel：single_session 含「同源评审」提示，未知级别回退同源表述', () => {
    expect(coverageLabel('single_session')).toBe(SINGLE_SOURCE_NOTE)
    expect(coverageLabel('single_session')).toContain('同源评审')
    expect(coverageLabel('multi_model')).not.toBe(coverageLabel('multi_session'))
    expect(coverageLabel('multi_model')).not.toContain('同源评审')
    expect(coverageLabel('whatever')).toBe(SINGLE_SOURCE_NOTE)
  })
})
