// 去 AI 味检测维度补齐（对照调研报告 + 内置「章尾钩子十三式」）：
// flavor rhythm 家族、deslop device 家族、scanNoAi 新维度（对举/的字链/章末升华/段首同质）、checkQuality 钩子归类
import { describe, expect, it } from 'vitest'
import { scanChapter } from '../server/src/services/consistency/style/flavor'
import { compileDeslop } from '../server/src/services/consistency/style/deslop'
import { classifyHook, scanNoAi, checkQuality, summarizeQuality } from '../server/src/services/consistency/quality/engine'

describe('flavor rhythm 家族（节奏过匀 / 段落句数整齐）', () => {
  it('句长过匀：12 句以上、变异系数 < 0.35 → 产出 rhythm 命中', () => {
    const text = Array.from({ length: 14 }, () => '他走进屋里坐下').join('。') + '。'
    const res = scanChapter({ number: 1, text })
    expect(res.hits.some((h) => h.family === 'rhythm' && h.kind === 'uniformSentence')).toBe(true)
  })

  it('段落句数整齐：≥6 段且 3–4 句段占 ≥60% → 产出 rhythm 命中；长短交错则无', () => {
    const nums = '一二三四五六七八九十'
    const para = (i: number): string =>
      `第${nums[i] ?? ''}天，他沿着长街慢慢往前走，数着门牌，终于停在尽头那扇斑驳的木门前，抬手敲了三下。风吹过来。门没关。`
    const resTidy = scanChapter({ number: 1, text: Array.from({ length: 6 }, (_, i) => para(i)).join('\n\n') })
    expect(resTidy.hits.some((h) => h.family === 'rhythm' && h.kind === 'midParagraph')).toBe(true)

    const varied = [
      '短句。',
      '他推门进来，看见桌上摆着两副碗筷，愣了一下，又把门轻轻带上，走到窗边坐下，很久没有说话。',
      '风从缝里钻进来。冷。他把手缩回袖子里，盯着那盏忽明忽暗的灯，忽然笑了一声。',
      '「你回来了。」她说。',
      '他没答。',
      '门外传来脚步声，一步，两步，停在他身后。'
    ].join('\n\n')
    const resVaried = scanChapter({ number: 1, text: varied })
    expect(resVaried.hits.some((h) => h.kind === 'midParagraph')).toBe(false)
  })
})

describe('deslop device 家族（跨章收尾复读）', () => {
  it('3 章共用同一收尾句 → device 指令进入清单与 families', () => {
    const bodies = [
      '清晨的雾还没散，林昭蹲在渡口数船，船夫老周递来一张皱巴巴的收据，上面的墨迹被水洇开了。',
      '午后的集市吵得厉害，沈砚把药铺的门板一块块卸下来，铜锁磕在青石阶上，发出沉闷的响声。',
      '入夜后雨声密集，客栈二楼的窗纸被风顶得鼓起又塌下，灯芯爆了一声，掌柜的在楼下拨着算盘。'
    ]
    const chapters = bodies.map((b, i) => ({ number: i + 1, text: `${b}\n\n他终于明白了那个道理。` }))
    const r = compileDeslop({ chapters })
    expect(r.ok).toBe(true)
    expect(r.families.device?.hits ?? 0).toBeGreaterThan(0)
    const deviceIns = r.instructions.filter((x) => x.family === 'device')
    expect(deviceIns.length).toBeGreaterThan(0)
    expect(deviceIns[0].evidence).toContain('章尾复读')
    expect(r.brief).toContain('跨章收尾复读')
  })
})

describe('scanNoAi 新维度（对照调研报告的 AI 味句式）', () => {
  it('对举/否定-修正：「不是…而是…」命中 duiju 维度', () => {
    const r = scanNoAi('不是逃避，而是选择。也不是软弱，是善良。')
    expect(r.dims.find((d) => d.key === 'duiju')?.points ?? 0).toBeGreaterThan(0)
    expect(r.dims.find((d) => d.key === 'duiju')?.count).toBe(2)
  })

  it('「的」字长链：一子句 ≥3 个「的」命中 deChain 维度', () => {
    const r = scanNoAi('他看着那个曾经属于他的被遗忘在角落的落满灰尘的旧箱子。')
    expect(r.dims.find((d) => d.key === 'deChain')?.points ?? 0).toBeGreaterThan(0)
  })

  it('章末升华/总结腔：结尾讲道理命中 lift 维度', () => {
    const r = scanNoAi('雨停之后，他终于明白了生活的真谛。')
    expect(r.dims.find((d) => d.key === 'lift')?.points ?? 0).toBeGreaterThan(0)
    const clean = scanNoAi('雨停之后，他收起伞，推门走了出去。')
    expect(clean.dims.find((d) => d.key === 'lift')?.points ?? 0).toBe(0)
  })

  it('段首同质：≥6 段同一首字起头命中 paraStart 维度', () => {
    const r = scanNoAi('他走进门。\n\n他坐下。\n\n他抬头。\n\n他笑了。\n\n他走了。\n\n他回头。')
    expect(r.dims.find((d) => d.key === 'paraStart')?.points ?? 0).toBeGreaterThan(0)
  })
})

describe('checkQuality 章尾钩子归类（十三式 + 问句/突发/留白）', () => {
  it('classifyHook：揭示/期限/消失/突发/问句/留白/无', () => {
    expect(classifyHook('他翻开信封，最后一封信竟是他自己写的。').kind).toBe('reveal')
    expect(classifyHook('三天后宗门大比，他只剩三天。').kind).toBe('deadline')
    expect(classifyHook('守卫换班时，牢里只剩一副脚镣，人不见了。').kind).toBe('vanish')
    expect(classifyHook('就在这时，门外传来一阵脚步声。').kind).toBe('sudden')
    expect(classifyHook('他握紧了刀：「你怎么会在这里？」').kind).toBe('question')
    expect(classifyHook('他把烟掐了，回屋睡觉。').kind).toBe('blank')
    expect(classifyHook('太短了。').kind).toBe('none')
    expect(classifyHook('').kind).toBe('none')
  })

  it('checkQuality 返回 hookType；钩子弱只在 none 时报；summarizeQuality 带钩子标签', () => {
    const weak = checkQuality('太短了。')
    expect(weak.hookType.kind).toBe('none')
    expect(weak.issues.some((i) => i.code === 'hook-weak')).toBe(true)

    const good = checkQuality('林昭推开门。\n\n门外站着一个不该出现的人。\n\n他握紧了刀：「你怎么会在这里？」')
    expect(good.hookType.kind).not.toBe('none')
    expect(good.issues.some((i) => i.code === 'hook-weak')).toBe(false)
    expect(summarizeQuality({ quality: good, noai: scanNoAi('林昭推开门。') })).toContain('章尾钩子：')
  })
})
