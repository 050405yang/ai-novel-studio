// P2 迁移：DSH arc/threads 伏笔经济学（超期/无排期/重复埋点/优先级）
import { describe, expect, it } from 'vitest'
import { analyzeThreads } from '../server/src/services/consistency/foreshadow'

describe('P2 伏笔超期（threads 移植）', () => {
  it('逾期未收：计划章 < 当前章报 OVERDUE，核心级 block', () => {
    const r = analyzeThreads({
      currentChapter: 20,
      threads: [
        { id: '青冥玉佩', setup: '青冥玉佩的来历', chapter: 3, plan: 12, tier: '核心' },
        { id: '街角茶馆', setup: '街角新开的茶馆', chapter: 5, plan: 30, tier: '装饰' },
      ],
    })
    expect(r.ok).toBe(true)
    const overdue = r.problems.filter((p) => p.code === 'OVERDUE')
    expect(overdue.length).toBe(1)
    expect(overdue[0].level).toBe('BLOCK')
    expect(r.rows[0].status).toBe('已超期')
    expect(r.rows[0].overdueBy).toBe(8)
  })

  it('无排期陈旧：埋了超过 staleAfter 章仍无计划报 STALE', () => {
    const r = analyzeThreads({
      currentChapter: 60,
      staleAfter: 40,
      threads: [{ id: '旧约', setup: '山门旧约', chapter: 5, tier: '支线' }],
    })
    expect(r.problems.some((p) => p.code === 'STALE')).toBe(true)
  })

  it('重复埋点：两条未收伏笔描述高度重合报 DUP_THREAD', () => {
    const r = analyzeThreads({
      currentChapter: 10,
      threads: [
        { id: 'a', setup: '青冥玉佩的来历之谜', chapter: 1, plan: 20 },
        { id: 'b', setup: '青冥玉佩的来历之谜!', chapter: 2, plan: 25 },
      ],
    })
    expect(r.problems.some((p) => p.code === 'DUP_THREAD')).toBe(true)
  })

  it('同章埋同章收报 PAYOFF_SAME；紧急度公式 = 已过/跨度 × 分量', () => {
    const r = analyzeThreads({
      currentChapter: 10,
      threads: [
        { id: 'a', setup: '同章收', chapter: 5, plan: 8, payoffChapter: 5, tier: '支线' },
        { id: 'b', setup: '核心线', chapter: 2, plan: 12, tier: '核心' },
      ],
    })
    expect(r.problems.some((p) => p.code === 'PAYOFF_SAME')).toBe(true)
    const b = r.rows.find((x) => x.id === 'b')
    expect(b?.urgency).toBe(2.4) // (10-2)/(12-2) * 3.0
  })

  it('同输入同输出；空输入 ok:false', () => {
    const input = { currentChapter: 5, threads: [{ id: 'x', setup: '某事', chapter: 1, plan: 9 }] }
    expect(JSON.stringify(analyzeThreads(input))).toBe(JSON.stringify(analyzeThreads(input)))
    expect(analyzeThreads({ currentChapter: 0, threads: [] }).ok).toBe(false)
  })

  it('summarizeThreads 报告文本含「伏笔账」与欠账点数', () => {
    const r = analyzeThreads({ currentChapter: 20, threads: [{ id: '玉佩', setup: '青冥玉佩', chapter: 3, plan: 12, tier: '核心' }] })
    expect(r.report).toContain('伏笔账')
    expect(r.report).toContain('欠账点数')
  })
})
