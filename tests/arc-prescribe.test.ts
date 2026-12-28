// 全书结构处方（panorama 移植）：prescribe 四路 → 带 why/window 的行动建议；novelArc 集成
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { prescribe } from '../server/src/services/consistency/arc/prescribe'
import { analyzeNovelArc } from '../server/src/services/consistency/novelArc'

describe('arc/prescribe（全书结构处方）', () => {
  it('线束：最饿线补章 / 连排切换 / 尾部断档 / 切换率过低', () => {
    const strands: any = {
      ok: true, total: 12, alternation: 0.05,
      starvation: [{ strand: '感情', ratio: 0.1, deficit: 0.2, score: 0.5 }],
      violations: [
        { code: 'STRAND_RUN', strand: '主线', level: 'WARN', detail: '主线第 1–6 章连排', value: 6, bound: 5 },
        { code: 'STRAND_GAP_TAIL', strand: '世界观', level: 'WARN', detail: '断档 16 章', value: 16, bound: 15 },
      ],
    }
    const out = prescribe({ strands, current: 12, horizon: 5 })
    const byCode = new Map(out.map((p) => [p.code, p]))
    expect(byCode.get('ARC_STRAND_FILL')?.level).toBe('WARN')
    expect(byCode.get('ARC_STRAND_FILL')?.action).toContain('感情')
    expect(byCode.get('ARC_STRAND_FILL')?.action).toContain('1 章')
    expect(byCode.get('ARC_STRAND_FILL')?.window).toEqual([13, 17])
    expect(byCode.get('ARC_STRAND_BREAK')?.action).toContain('主线')
    expect(byCode.get('ARC_STRAND_BACK')?.action).toContain('世界观')
    expect(byCode.get('ARC_STRAND_MONOTONE')?.level).toBe('INFO')
  })

  it('张力：无峰 / 该起峰 / 平台需转折 / 下滑；数字依据来自 stats/config', () => {
    const tension: any = {
      ok: true,
      stats: { n: 20, mean: 0.4, sd: 0.1, min: 0.2, max: 0.55, peakChapter: 5, troughChapter: 2 },
      config: { peakFloor: 0.7, peakGapMax: 8, flatSpread: 0.08 },
      lastPeak: 6,
      peakDue: 14,
      flats: [{ from: 3, to: 5, spread: 0.02, mean: 0.3 }],
      violations: [{ code: 'DECLINING', level: 'WARN', detail: '下滑', value: -0.02 }],
    }
    const due = prescribe({ tension: { ...tension, lastPeak: 14, peakDue: 22 }, current: 21 })
    expect(due.map((p) => p.code)).toContain('ARC_PEAK_DUE')
    expect(due.map((p) => p.code)).toContain('ARC_NEEDS_TURN')
    expect(due.map((p) => p.code)).toContain('ARC_DECLINE')

    const none = prescribe({ tension: { ...tension, lastPeak: null, peakDue: null, flats: [], violations: [] }, current: 20 })
    expect(none.map((p) => p.code)).toEqual(['ARC_PEAK_NONE'])
    expect(none[0].why).toContain('0.7')
  })

  it('在场：ABSENT 主角→WARN、非主角→INFO；伏笔：逾期→优先收，紧急→提醒', () => {
    const presence: any = {
      ok: true,
      rows: [{ name: '林昭', lastAt: 4 }, { name: '沈砚', lastAt: 9 }],
      problems: [
        { code: 'ABSENT', level: 'BLOCK', who: '林昭', detail: '', value: 12, bound: 10 },
        { code: 'ABSENT', level: 'WARN', who: '沈砚', detail: '', value: 5, bound: 8 },
      ],
    }
    const threads: any = {
      ok: true,
      top: [
        { id: 'fs-1', tier: '核心', plantedAt: 2, plan: 10, overdueBy: 3, status: '超期', urgency: 2.5 },
        { id: 'fs-2', tier: '支线', plantedAt: 8, plan: 16, overdueBy: 0, status: '紧急', urgency: 2.1 },
      ],
    }
    const out = prescribe({ presence, threads, current: 13 })
    const codes = out.map((p) => p.code)
    expect(codes).toContain('ARC_ABSENT')
    const absent = out.filter((p) => p.code === 'ARC_ABSENT')
    expect(absent.map((p) => p.action).join('|')).toContain('林昭')
    expect(absent[0].action).toContain('林昭')
    // 排序：WARN 在 INFO 前
    const ranks = out.map((p) => (p.level === 'WARN' ? 2 : p.level === 'INFO' ? 1 : 0))
    for (let i = 1; i < ranks.length; i++) expect(ranks[i - 1]).toBeGreaterThanOrEqual(ranks[i])
    expect(codes).toContain('ARC_THREAD_PAY')
    expect(codes).toContain('ARC_THREAD_URGENT')
    expect(out.find((p) => p.code === 'ARC_THREAD_PAY')?.action).toContain('fs-1')
  })

  it('无数据：返回空数组', () => {
    expect(prescribe({ current: 1 })).toEqual([])
  })
})

describe('novelArc 集成：处方与判定', () => {
  it('analyzeNovelArc 输出 prescription / acceptance / counts，报告含「五、处方」', () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '处方测试书').lastInsertRowid)
    const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    ins.run(novelId, volumeId, '第1章', '林昭拔出刀，吼道：「滚！」血溅了一地。沈砚站在一旁。')
    ins.run(novelId, volumeId, '第2章', '风平浪静的一天。林昭走在山路上。')
    ins.run(novelId, volumeId, '第3章', '林昭又遇到了麻烦，对方冷笑：「你也不看看自己。」')

    const arc = analyzeNovelArc(db, novelId, { characters: ['林昭', '沈砚'] })
    expect(Array.isArray(arc.prescription)).toBe(true)
    expect(['BLOCK', 'WARN', 'PASS']).toContain(arc.acceptance)
    expect(arc.counts.BLOCK + arc.counts.WARN + arc.counts.INFO).toBeGreaterThanOrEqual(0)
    expect(arc.report).toContain('五、处方')
    expect(arc.report).toContain('判定：')
    db.close()
  })
})
