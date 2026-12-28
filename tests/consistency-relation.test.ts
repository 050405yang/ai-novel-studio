// P2 迁移：DSH relation 人物关系（别名归一/共现/热度/称谓漂移）——确定性、只读、零模型调用
import { describe, expect, it } from 'vitest'
import { analyzeRelation } from '../server/src/services/consistency/relation'

const chapters = [
  {
    number: 1,
    text: '林昭走上青云山。「师兄，等等我。」林昭回头。沈砚笑道：「你走得太慢。」\n\n林昭与沈砚并肩而行。',
  },
  {
    number: 2,
    text: '「林兄，今日一战，可要当心。」林昭抱拳。沈砚点头，与林昭一起迎敌。\n\n两人合力杀出一条路。',
  },
  {
    number: 3,
    text: '沈砚冷笑：「阿昭，你太天真了。」林昭咬牙：「你竟敢背叛宗门！」\n\n沈砚出手，两人决裂。',
  },
  {
    number: 4,
    text: '林昭恨得咬牙。沈砚夺走了灵脉。林昭发誓要报复。',
  },
]

describe('P2 人物关系（relation 移植）', () => {
  it('别名归一：同一人的不同写法归到规范名（林昭 / 林兄 / 阿昭）', () => {
    const r = analyzeRelation({ chapters, characters: ['林昭', '沈砚'] })
    expect(r.ok).toBe(true)
    const lin = r.characters.find((c) => c.name === '林昭')
    expect(lin).toBeTruthy()
    expect(lin?.aliases.length).toBeGreaterThan(0)
  })

  it('共现：林昭与沈砚成为一对，并有共现章数与证据', () => {
    const r = analyzeRelation({ chapters, characters: ['林昭', '沈砚'] })
    const pair = r.pairs.find((p) => (p.a === '林昭' && p.b === '沈砚') || (p.a === '沈砚' && p.b === '林昭'))
    expect(pair).toBeTruthy()
    expect(pair?.chapters).toBeGreaterThan(0)
    expect(typeof pair?.evidence).toBe('string')
  })

  it('称谓漂移：称呼从敬称/亲昵变化给出 shift 与称谓序列', () => {
    const r = analyzeRelation({ chapters, characters: ['林昭', '沈砚'], mode: 'attitude' })
    const att = r.appellations.find((a) => a.name === '林昭')
    expect(att).toBeTruthy()
    expect(Array.isArray(att?.series)).toBe(true)
    expect(typeof att?.shift).toBe('number')
  })

  it('关系温度四维：配对有 peak 四维值与标签', () => {
    const r = analyzeRelation({ chapters, characters: ['林昭', '沈砚'], mode: 'attitude' })
    expect(r.attitudePairs.length).toBeGreaterThan(0)
    const p = r.attitudePairs[0]
    expect(p.peak.trust).toBeGreaterThanOrEqual(0)
    expect(p.peak.hostility).toBeGreaterThanOrEqual(0)
    expect(Array.isArray(p.tags)).toBe(true)
  })

  it('报告文本含「人物共现」与两对人物名', () => {
    const r = analyzeRelation({ chapters, characters: ['林昭', '沈砚'] })
    expect(r.report).toContain('人物共现')
    expect(r.report).toContain('林昭')
  })

  it('同输入同输出；空数据返回 ok:false', () => {
    const a = analyzeRelation({ chapters, characters: ['林昭', '沈砚'] })
    const b = analyzeRelation({ chapters, characters: ['林昭', '沈砚'] })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    const empty = analyzeRelation({ chapters: [], characters: [] })
    expect(empty.ok).toBe(false)
  })
})
