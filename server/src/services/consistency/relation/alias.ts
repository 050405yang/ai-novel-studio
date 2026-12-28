/**
 * consistency/relation/alias.ts —— 中文人名归一（林昭 / 林公子 / 林兄 / 阿昭 / 昭儿 → 同一个人）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/relation/alias.mjs。
 * 硬约束：变体必须唯一归属；光尊称（师兄/姑娘）一律不认——宁可漏认，不可乱认。
 */

const COMPOUND_SURNAMES = new Set([
  '欧阳', '司马', '上官', '诸葛', '夏侯', '慕容', '皇甫', '尉迟', '公孙', '长孙',
  '宇文', '司徒', '司空', '令狐', '东方', '独孤', '南宫', '西门', '轩辕', '端木',
  '百里', '呼延', '赫连', '澹台', '公羊', '淳于', '太史', '申屠', '闻人', '万俟',
  '拓跋', '鲜于', '闾丘', '子车', '颛孙', '漆雕', '壤驷', '公良', '夹谷', '宰父',
])

export const HONORIFICS_TAKE_SURNAME = [
  '公子', '少爷', '少侠', '少将军', '兄台', '兄', '大哥', '二哥', '三哥', '四哥',
  '师兄', '师姐', '师弟', '师妹', '先生', '姑娘', '小姐', '大人', '将军', '前辈',
  '掌门', '长老', '宗主', '城主', '道长', '真人', '道友', '某', '老板', '掌柜',
]
const ADDRESS_ONLY = new Set([
  '师父', '师尊', '师傅', '陛下', '殿下', '千岁', '夫人', '姐姐', '妹妹', '弟弟', '哥哥',
  '师兄', '师姐', '师妹', '师弟', '大人', '公子', '姑娘', '小子', '姑娘家',
])
const FAMILIAR_PREFIX = ['阿', '小']
const FAMILIAR_SUFFIX = ['儿', '子']

export interface NameParts {
  surname: string
  given: string
  compound: boolean
}

/** 拆姓与名。单字名返回 surname=''。 */
export function splitName(name: string): NameParts {
  const s = String(name ?? '').trim()
  if (!s) return { surname: '', given: '', compound: false }
  if (s.length >= 3 && COMPOUND_SURNAMES.has(s.slice(0, 2))) {
    return { surname: s.slice(0, 2), given: s.slice(2), compound: true }
  }
  if (s.length >= 2) return { surname: s[0], given: s.slice(1), compound: false }
  return { surname: '', given: s, compound: false }
}

export interface Variant {
  variant: string
  kind: string
  strong: boolean
}

/** 生成一个规范名的所有变体（strong 可直接合并；weak 需全书唯一）。 */
export function buildVariants(name: string): Variant[] {
  const s = String(name ?? '').trim()
  const out = new Map<string, Variant>()
  const put = (v: string, kind: string, strong: boolean): void => {
    if (!v || v === s) return
    const prev = out.get(v)
    if (prev && prev.strong) return
    if (prev && !strong) return
    out.set(v, { variant: v, kind, strong })
  }
  const { surname, given, compound } = splitName(s)
  if (!surname || !given) return []
  if (HONORIFICS_TAKE_SURNAME.includes(given) || ADDRESS_ONLY.has(given)) return []

  for (const h of HONORIFICS_TAKE_SURNAME) put(surname + h, 'surname+honorific', true)

  const head = given[0]
  const tail = given[given.length - 1]
  for (const p of FAMILIAR_PREFIX) {
    if (given.length === 1) put(p + given, 'familiar-prefix', true)
    else put(p + head, 'familiar-prefix', false)
  }
  put('老' + surname, 'lao+surname', true)
  for (const suf of FAMILIAR_SUFFIX) put(tail + suf, 'familiar-suffix', false)

  if (given.length === 1 && !compound) put(given, 'given-only', false)
  else put(tail, 'given-tail', false)

  return [...out.values()]
}

export interface CharacterCluster {
  name: string
  count: number
  aliases: Array<{ alias: string; count: number }>
  variants: Variant[]
}

export interface ClusterResult {
  characters: CharacterCluster[]
  variantIndex: Map<string, string>
  merged: Map<string, string>
  ambiguous: string[]
}

/** 把一组被当成名字的字符串聚成人物。 */
export function clusterNames(mentions: Array<{ name: string; count?: number } | string>, opts: { minCount?: number } = {}): ClusterResult {
  const minCount = Number.isFinite(opts.minCount) ? (opts.minCount as number) : 1
  const list = (Array.isArray(mentions) ? mentions : [])
    .map((m) => (typeof m === 'string' ? { name: m, count: 1 } : m))
    .filter((m) => m && m.name)
    .map((m) => ({ name: String(m.name).trim(), count: Number(m.count) || 1 }))
    .filter((m) => m.name && m.count >= minCount)

  list.sort((a, b) => (b.count - a.count) || (a.name < b.name ? -1 : 1))

  const variantTo = new Map<string, Set<string>>()
  const byName = new Map<string, { name: string; count: number; variants: Variant[] }>()
  for (const m of list) {
    const variants = buildVariants(m.name)
    byName.set(m.name, { name: m.name, count: m.count, variants })
    for (const v of variants) {
      if (!variantTo.has(v.variant)) variantTo.set(v.variant, new Set())
      variantTo.get(v.variant)!.add(m.name)
    }
  }

  const givenCharUse = new Map<string, number>()
  for (const m of list) {
    const { given } = splitName(m.name)
    for (const ch of new Set(given.split(''))) {
      givenCharUse.set(ch, (givenCharUse.get(ch) ?? 0) + 1)
    }
  }

  const variantIndex = new Map<string, string>()
  const ambiguous: string[] = []
  for (const m of list) variantIndex.set(m.name, m.name)
  for (const [variant, owners] of variantTo) {
    if (owners.size > 1) { ambiguous.push(variant); continue }
    const [owner] = owners
    const entry = byName.get(owner)
    const meta = entry?.variants.find((v) => v.variant === variant)
    if (!meta) continue
    if (!meta.strong && variant.length === 1 && (givenCharUse.get(variant) ?? 0) > 1) {
      ambiguous.push(variant)
      continue
    }
    variantIndex.set(variant, owner)
  }

  const merged = new Map<string, string>()
  for (const m of list) {
    const owner = variantIndex.get(m.name)
    if (owner && owner !== m.name) merged.set(m.name, owner)
  }
  for (const start of [...merged.keys()]) {
    let cur = merged.get(start)!
    for (let i = 0; i < 8 && merged.has(cur); i++) cur = merged.get(cur)!
    if (cur !== start) merged.set(start, cur)
  }

  const characters = new Map<string, { name: string; count: number; aliases: Array<{ alias: string; count: number }>; variants: Variant[] }>()
  for (const m of list) {
    const canonical = merged.get(m.name) ?? m.name
    if (!characters.has(canonical)) {
      characters.set(canonical, {
        name: canonical,
        count: 0,
        aliases: [],
        variants: byName.get(canonical)?.variants ?? [],
      })
    }
    const c = characters.get(canonical)!
    c.count += m.count
    if (m.name !== canonical) c.aliases.push({ alias: m.name, count: m.count })
  }
  for (const c of characters.values()) c.aliases.sort((a, b) => b.count - a.count)

  return {
    characters: [...characters.values()].sort((a, b) => b.count - a.count),
    variantIndex,
    merged,
    ambiguous: [...new Set(ambiguous)].sort(),
  }
}

/** 可复用的提及匹配器（首字分桶、长名优先占位）。 */
export function buildMatcher(index: Map<string, string>): { find(text: string): Array<{ name: string; at: number; canonical: string }>; size: number } {
  const buckets = new Map<string, string[]>()
  const keys = [...index.keys()].filter(Boolean)
  for (const k of keys) {
    const head = k[0]
    if (!buckets.has(head)) buckets.set(head, [])
    buckets.get(head)!.push(k)
  }
  for (const list of buckets.values()) list.sort((a, b) => b.length - a.length)

  return {
    find(text: string) {
      const src = String(text ?? '')
      const out: Array<{ name: string; at: number; canonical: string }> = []
      const taken = new Uint8Array(src.length)
      for (let i = 0; i < src.length; i++) {
        if (taken[i]) continue
        const list = buckets.get(src[i])
        if (!list) continue
        for (const k of list) {
          if (src.startsWith(k, i)) {
            for (let j = i; j < i + k.length; j++) taken[j] = 1
            out.push({ name: k, at: i, canonical: index.get(k)! })
            break
          }
        }
      }
      return out
    },
    size: keys.length,
  }
}

const SURNAMES = new Set((
  '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴鬱胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍卻璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公'
).split(''))
for (const ch of '从能那干应和于与为由及同向在是有就才只又也都还便即则若如似将把被让给对跟朝往到至比像成作当后定通满明时方支无常万千一二三四五六七八九十别相单查区乐') {
  SURNAMES.delete(ch)
}
const NOT_GIVEN_TAIL = new Set((
  '间面边子上下里外前后中内天地年月日时分刻处所头尾旁侧家府城国军队门堂派宗'
  + '生死了的是在有'
  + '说道问答喊叫笑看走站坐望想听拿放转抬推拉打喝吃睡来去回出进开关起落点挥抱握摘递接应吼骂叹哼'
  + '声影火刀剑枪马车船屋房窗桌椅床灯'
  + '这那哪些么样个着呢吧啊哦嘛而已'
  + '西'
).split(''))
const NOT_GIVEN_MIDDLE = new Set('的了是在有和与就也都又把给被向往从对跟朝比像成作当'.split(''))
const REALM_STOP = new Set((
  '练气 炼气 筑基 开光 融合 心动 金丹 结丹 元婴 化神 出窍 分神 炼虚 合体 洞虚 灵寂 '
  + '问鼎 婴变 合道 大乘 渡劫 飞升 散仙 真仙 天仙 金仙'
).split(/\s+/))

const isCjkCode = (c: number): boolean => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)
const cjkAt = (t: string, i: number): boolean => (i >= 0 && i < t.length && isCjkCode(t.charCodeAt(i)))

/** 从正文里抽「像人名」的候选（姓氏表 + 出现次数）。 */
export function extractNameCandidates(texts: string[], opts: { minCount?: number; maxCount?: number } = {}): Array<{ name: string; count: number }> {
  const minCount = Math.max(2, Number(opts.minCount) || 4)
  const maxCount = Math.max(minCount + 1, Number(opts.maxCount) || 4000)
  const counts = new Map<string, number>()

  for (const raw of Array.isArray(texts) ? texts : []) {
    const text = String(raw ?? '')
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      const compound = text.length > i + 1 && COMPOUND_SURNAMES.has(text[i] + text[i + 1])
      if (!compound && !SURNAMES.has(ch)) continue
      const base = compound ? 2 : 1
      if (!cjkAt(text, i + base)) continue
      for (const givenLen of [1, 2]) {
        const len = base + givenLen
        if (!cjkAt(text, i + len - 1) || (givenLen === 2 && !cjkAt(text, i + base))) break
        const cand = text.slice(i, i + len)
        const givenPart = cand.slice(base)
        if (HONORIFICS_TAKE_SURNAME.includes(cand) || ADDRESS_ONLY.has(cand)) continue
        const isHonor = HONORIFICS_TAKE_SURNAME.includes(givenPart) || ADDRESS_ONLY.has(givenPart)
        if (!isHonor && NOT_GIVEN_TAIL.has(cand[len - 1])) continue
        if (len === 3 && base === 1 && NOT_GIVEN_MIDDLE.has(cand[1])) continue
        if (REALM_STOP.has(cand)) continue
        counts.set(cand, (counts.get(cand) ?? 0) + 1)
      }
    }
  }
  const isHonorName = (name: string): boolean => {
    const c = splitName(name)
    return Boolean(c.surname) && (HONORIFICS_TAKE_SURNAME.includes(c.given) || ADDRESS_ONLY.has(c.given))
  }
  const rows = [...counts.entries()]
    .filter(([name, n]) => (n >= minCount || (n >= 1 && isHonorName(name))) && n <= maxCount)
    .map(([name, count]) => ({ name, count }))

  const byName = new Map(rows.map((r) => [r.name, r.count]))
  const honorFirst = new Set(HONORIFICS_TAKE_SURNAME.map((h) => h[0]))
  return rows
    .filter((r) => {
      if (r.name.length > 2) {
        const shortCount = byName.get(r.name.slice(0, 2)) ?? 0
        if (shortCount >= r.count * 2 && shortCount >= minCount) return false
      }
      if (r.name.length >= 2 && honorFirst.has(r.name[r.name.length - 1])) {
        const longer = rows.find((o) => o.name.length > r.name.length
          && o.name.startsWith(r.name) && o.count >= r.count * 0.5)
        if (longer) return false
      }
      return true
    })
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
}
