// 战役八（D177）：上下文同层参考段可解释排序（recency / frequency / hookBonus + 确定性 tiebreak）
import { describe, expect, it } from 'vitest'
import { rankContextSegments, scoreContextSegment, RANK_BASIS } from '../server/src/services/context/rank'
import { buildContextManifest } from '../server/src/services/context/manifest'

describe('上下文可解释排序', () => {
  it('score 分项齐全：priority/recency/frequency/hookBonus，结果确定可复现', () => {
    const seg = { key: 'kb', text: '这里有伏笔与悬念', priority: 40, recency: 2, frequency: 2 }
    const s = scoreContextSegment(seg)
    expect(s.parts.priority).toBe(40)
    expect(s.parts.recency).toBe(3)
    expect(s.parts.frequency).toBe(1)
    expect(s.parts.hookBonus).toBe(2)
    expect(s.score).toBe(406)
    expect(RANK_BASIS).toEqual(['priority', 'recency', 'frequency', 'hookBonus'])
  })
  it('同层排序：hookBonus 让含钩子词段靠前；同分按 priority 再按 key 确定性 tiebreak', () => {
    const items = [
      { key: 'b', text: '普通参考资料', priority: 40, recency: 2, frequency: 1 },
      { key: 'a', text: '这里有钩子线索', priority: 40, recency: 2, frequency: 1 },
      { key: 'c', text: '普通参考资料', priority: 40, recency: 2, frequency: 1 }
    ]
    const r1 = rankContextSegments(items)
    const r2 = rankContextSegments(items)
    expect(r1.map((x) => x.key)).toEqual(['a', 'b', 'c'])
    expect(r1.map((x) => x.key)).toEqual(r2.map((x) => x.key))
    expect(r1[0].score).toBeGreaterThan(r1[1].score)
    expect(r1[1].score).toBe(r1[2].score)
  })
  it('manifest 记录排序得分（仅参与排序的段带 rank）', () => {
    const ranking = [{ key: 'kb', score: 406, parts: { priority: 40, recency: 3, frequency: 1, hookBonus: 2 } }]
    const manifest = buildContextManifest('【知识库检索（按相关性）】\n- 资料\n【本章任务单】\n目标', ranking)
    const kb = manifest.find((s) => s.key === 'kb')!
    expect(kb.rank?.score).toBe(406)
    expect(manifest.find((s) => s.key === 'task')?.rank).toBeUndefined()
  })
})
