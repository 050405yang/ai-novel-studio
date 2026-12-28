import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { analyzeStrands } from '../server/src/services/consistency/arc/strand'
import { buildLadder, type RankEdge } from '../server/src/services/consistency/lore/rank'
import { groupTerms } from '../server/src/services/consistency/lore/term'
import { resolveSkills } from '../server/src/skills/router'

// 这些词在 zh-CN 和 en-US 的顺序相反。期望值独立于测试机的默认语言。
describe('中文写作数据的同分顺序', () => {
  it('同章等级按中文排列，明确的上下级关系和首现章节仍优先', () => {
    const levels = ['筑基境', '金丹期']
    const edge: RankEdge = { higher: '筑基境', lower: '金丹期', chapter: 1, sentence: '筑基境高于金丹期', how: '高于' }
    const terms = (edges: RankEdge[], firstChapter?: Record<string, number>) =>
      buildLadder(levels, edges, { firstChapter }).ladder.map((r) => r.term)
    expect(terms([], { 筑基境: 2, 金丹期: 2 })).toEqual(['金丹期', '筑基境'])
    expect(terms([], { 筑基境: 1, 金丹期: 2 })).toEqual(levels)
    expect(terms([edge])).toEqual(levels)
  })

  it('异写组按总次数优先，次数相同按中文名排列', () => {
    const names = ['筑基境', '筑基期', '金丹境', '金丹期']
    const canonical = (count: number) => groupTerms(names.map((term) => ({
      term, kind: 'rank', count: term === '筑基境' ? count : 1, firstChapter: 1,
    }))).groups.map((g) => g.canonical)
    expect(canonical(1)).toEqual(['金丹境', '筑基境'])
    expect(canonical(2)).toEqual(['筑基境', '金丹境'])
  })

  it('故事线只在缺口得分并列时才按中文名排序', () => {
    const chapters = Array.from({ length: 10 }, (_, i) => ({ chapter: i + 1, strand: '主线' }))
    const order = () => analyzeStrands({ chapters }).starvation.map((row) => row.strand)
    expect(order()).toEqual(['感情', '世界观'])
    chapters[0].strand = '感情'
    expect(order()).toEqual(['世界观', '感情'])
  })

  it('技法限额在同分排序之后生效，明确命中的技法仍优先', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE skill (id INTEGER PRIMARY KEY, name TEXT, tags TEXT, novel_id INTEGER, description TEXT, body_md TEXT)')
      const add = db.prepare("INSERT INTO skill (name,tags,novel_id,description,body_md) VALUES (?,?,0,'','')")
      add.run('章尾钩子十三式', '合成词')
      add.run('章节开头与节奏', '')
      const only = ['章尾钩子十三式', '章节开头与节奏']
      const top = (taskText: string) => resolveSkills(db, { only, taskText, limit: 1 }).map((s) => s.name)
      expect(top('')).toEqual(['章节开头与节奏'])
      expect(top('合成词')).toEqual(['章尾钩子十三式'])
    } finally {
      db.close()
    }
  })
})
