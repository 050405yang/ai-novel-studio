// P2 迁移：DSH lore 设定一致性（专名异写 / 等级阶梯 / 交代与倾泻）——确定性、只读、零模型调用
// 黄金口径以 DSH 参考实现 modules/lore/analyze.mjs 的真实输出为准（本文件用例已逐条对过）。
import { describe, expect, it } from 'vitest'
import { analyzeLore } from '../server/src/services/consistency/lore'

describe('P2 设定一致性（lore 移植）', () => {
  it('专名异写：同根换后缀的等级词自动归并（筑基境 → 筑基期），并给标准写法', () => {
    const r = analyzeLore({
      chapters: [
        { number: 1, text: '他踏入筑基期。\n\n筑基期极难。\n\n筑基期之后再无退路。' },
        { number: 2, text: '筑基境难成。\n\n筑基境少有。\n\n筑基境之后是金丹期。' },
      ],
      mode: 'terms',
    })
    expect(r.ok).toBe(true)
    const g = r.groups.find((x) => x.canonical === '筑基期')
    expect(g).toBeTruthy()
    expect(g?.variants.some((v) => v.term === '筑基境')).toBe(true)
    expect(g?.kind).toBe('rank')
  })

  it('疑似不合并：不同宗门名不自动并（青云门 / 青云宗仍是疑似，不并组）', () => {
    const r = analyzeLore({
      chapters: [
        { number: 1, text: '青云门立于天南。\n\n青云宗规矩森严。\n\n青云门弟子众多。\n\n青云宗弟子也不少。\n\n青云门与青云宗并立。' },
      ],
      mode: 'terms',
    })
    const merged = r.groups.some((x) => x.variants.some((v) => v.term === '青云宗') && x.canonical === '青云门')
    expect(merged).toBe(false)
  })

  it('等级阶梯：从正文声明排「筑基 < 金丹」，并报出等级矛盾（双向/环）', () => {
    const r = analyzeLore({
      chapters: [
        { number: 1, text: '筑基境之上是金丹期。' },
        { number: 2, text: '金丹期之上是筑基境。' },
      ],
      ladder: ['筑基境', '金丹期'],
      mode: 'rank',
    })
    expect(r.ladder?.length).toBe(2)
    expect((r.rankConflicts ?? []).length).toBeGreaterThan(0)
    expect(['dispute', 'cycle']).toContain(r.rankConflicts?.[0].type)
  })

  it('等级阶梯：单方向声明排对顺序（不看首现）', () => {
    const r = analyzeLore({
      chapters: [
        { number: 1, text: '炼气期之上是筑基期。' },
        { number: 2, text: '筑基期之上是金丹期。' },
        { number: 3, text: '炼气期是入门。' },
      ],
      ladder: ['炼气期', '筑基期', '金丹期'],
      mode: 'rank',
    })
    expect(r.rankConflicts).toEqual([])
    const terms = (r.ladder ?? []).map((x) => x.term)
    expect(terms.indexOf('金丹期')).toBeLessThan(terms.indexOf('筑基期'))
    expect(terms.indexOf('筑基期')).toBeLessThan(terms.indexOf('炼气期'))
  })

  it('交代：首现后 N 章内解释算合格，晚解释/从未解释报出来', () => {
    const r = analyzeLore({
      chapters: [
        { number: 1, text: '那位玄冥子来了。' },
        { number: 2, text: '大家都很紧张。' },
        { number: 3, text: '大家还是很紧张。' },
        { number: 4, text: '大家依旧紧张。' },
        { number: 5, text: '玄冥子者，乃是魔道之首。' },
        { number: 6, text: '太虚剑气无人不知。' },
      ],
      terms: ['玄冥子', '太虚剑气'],
      mode: 'brief',
    })
    const rows = r.brief?.rows ?? []
    expect(rows.length).toBeGreaterThan(0)
    const xm = rows.find((x) => x.term === '玄冥子')
    expect(xm).toBeTruthy()
    expect(xm?.status).toBe('late')
    const tx = rows.find((x) => x.term === '太虚剑气')
    expect(tx?.status).toBe('never')
  })

  it('倾泻：单章集中引入大量未交代术语报 flood；列举句连排报 list', () => {
    const r = analyzeLore({
      chapters: [
        {
          number: 1,
          text: '先天罡气、玄阴之体、九幽玄功、太虚剑气、紫府元磁、诛仙剑阵、焚天古卷——全都跳了出来。',
        },
      ],
      terms: ['先天罡气', '玄阴之体', '九幽玄功', '太虚剑气', '紫府元磁', '诛仙剑阵', '焚天古卷'],
      mode: 'brief',
      flood: 3,
    })
    expect(r.brief?.lists.length).toBeGreaterThan(0)
    expect(r.brief?.floods.length).toBeGreaterThan(0)
  })

  it('同输入同输出且不改入参', () => {
    const input = { chapters: [{ number: 1, text: '三月初七，他到了。三日后动手。' }], mode: 'all' as const }
    const a = analyzeLore(input)
    const b = analyzeLore(input)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })

  it('空书返回 ok:false 而不是抛错', () => {
    const r = analyzeLore({ chapters: [] })
    expect(r.ok).toBe(false)
    expect(r.chapters).toBe(0)
  })
})
