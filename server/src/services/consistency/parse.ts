/**
 * consistency/parse.ts —— 中文时间表达解析器（时间线一致性的地基）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT，© DSH novel suite 作者）
 *   modules/chronicle/parse.mjs 与 modules/craft/text.mjs 的 splitSentences/charCount。
 * 只搬零依赖纯函数，不搬宿主适配层（ctx.*、插件协议）。原文件许可：MIT。
 *
 * 口径与原实现一致（见原文件头注释）：
 *   1. 一律折算成「分钟」整数；历法按 12 月 × 30 日（360 日/年）折算，仅用于内部一致性比对。
 *   2. 相对标记「推进」光标；时段只标注钟点、不推进。
 *   3. 前向标记（「三年前」）记为 back 而非负推进，由上层判定是倒叙还是硬伤。
 */

const TERMINAL = /[。！？!?]+[”"’]*|\.{3,}[”"’]*|(?<!\d)\.(?!\d)[”"’]*|…+[”"’]*|\n/gu
const IS_WS = (c: number): boolean =>
  (c >= 0x09 && c <= 0x0d) || c === 0x20 || c === 0xa0 || c === 0x1680
  || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f
  || c === 0x205f || c === 0x3000 || c === 0xfeff

/** 非空白字符数（按码点，代理对算 1）——与 DSH craft/text.mjs charCount 同口径。 */
export function charCount(text: string): number {
  const s = String(text ?? '')
  let n = 0
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    if (IS_WS(c)) continue
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const c2 = s.charCodeAt(i + 1)
      if (c2 >= 0xdc00 && c2 <= 0xdfff) i += 1
    }
    n += 1
  }
  return n
}

export interface SentenceSpan {
  from: number
  to: number
  text: string
  chars: number
}

/** 句子切分（与 DSH splitSentences 同正则、同语义）。返回 {from,to,text,chars}；空白句丢弃。 */
export function splitSentences(text: string): SentenceSpan[] {
  const src = String(text ?? '')
  const out: SentenceSpan[] = []
  let from = 0
  const push = (a: number, b: number): void => {
    const chunk = src.slice(a, b)
    if (!chunk.trim()) return
    out.push({ from: a, to: b, text: chunk, chars: charCount(chunk) })
  }
  for (const mark of src.matchAll(TERMINAL)) {
    const to = (mark.index ?? 0) + mark[0].length
    push(from, to)
    from = to
  }
  if (from < src.length) push(from, src.length)
  return out
}

export const MIN_HOUR = 60
export const MIN_DAY = 1440
export const MIN_MONTH = 30 * MIN_DAY // 43200
export const MIN_YEAR = 12 * MIN_MONTH // 518400（360 日）
const MIN_QUARTER = 3 * MIN_MONTH

const DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 贰: 2, 两: 2, 三: 3, 叁: 3,
  四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9,
}
const MULTS: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000, 万: 10000, 亿: 1e8 }

/** 中文/阿拉伯数字 → number。认不出返回 null（宁可不认，也不要瞎猜）。 */
export function parseCnNumber(raw: string | null | undefined): number | null {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s)
  if (s === '半') return 0.5
  // 廿/卅 是前缀而不是独立数：廿三 = 23、卅五 = 35。
  if (s.startsWith('廿')) return 20 + (parseCnNumber(s.slice(1)) ?? 0)
  if (s.startsWith('卅')) return 30 + (parseCnNumber(s.slice(1)) ?? 0)
  let total = 0
  let section = 0
  let num = 0
  let seen = false
  for (const ch of s) {
    if (DIGITS[ch] !== undefined) {
      num = DIGITS[ch]
      seen = true
      continue
    }
    const m = MULTS[ch]
    if (m === undefined) continue
    seen = true
    if (m >= 10000) {
      total = (total + section + num) * m
      section = 0
      num = 0
    } else {
      section += (num || 1) * m
      num = 0
    }
  }
  return seen ? total + section + num : null
}

/** 日期段（初七 / 廿三 / 十五 / 七）→ number。「初」是序数前缀，不是数字。 */
export function parseCnDay(raw: string | null | undefined): number | null {
  const s = String(raw ?? '').trim().replace(/^初/, '')
  if (!s) return null
  const n = parseCnNumber(s)
  return n != null && n >= 1 && n <= 31 ? n : null
}

/** 单位 → 分钟。长单位必须排在短单位前面，否则「分钟」会被「分」抢走。 */
const UNIT_MIN = new Map<string, number>([
  ['分钟', 1], ['小时', MIN_HOUR], ['钟头', MIN_HOUR], ['星期', 7 * MIN_DAY], ['礼拜', 7 * MIN_DAY],
  ['个月', MIN_MONTH], ['时辰', 2 * MIN_HOUR], ['炷香', 30], ['刹那', 0.018], ['弹指', 1.15],
  ['须臾', 3], ['片刻', 15], ['一会儿', 15], ['半晌', 30], ['盏茶', 10], ['春秋', MIN_YEAR],
  ['甲子', 60 * MIN_YEAR], ['刻钟', 15], ['刻', 15], ['更', 2 * MIN_HOUR], ['秒', 1 / 60],
  ['分', 1], ['日', MIN_DAY], ['天', MIN_DAY], ['夜', MIN_DAY], ['晚', MIN_DAY], ['宿', MIN_DAY],
  ['周', 7 * MIN_DAY], ['旬', 10 * MIN_DAY], ['月', MIN_MONTH], ['季', MIN_QUARTER],
  ['年', MIN_YEAR], ['载', MIN_YEAR], ['辈子', 30 * MIN_YEAR],
])
const UNIT_ORDER = [...UNIT_MIN.keys()].sort((a, b) => b.length - a.length)

export function unitToMinutes(unit: string | null | undefined): number | null {
  return UNIT_MIN.get(String(unit ?? '')) ?? null
}

/** 数字源：中文数字串 / 阿拉伯 / 半。不用 lazy 匹配，避免把后一个词的数吞进来。 */
const NUM_SRC = '(?:[零〇一壹二贰两三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万廿卅]+|[0-9]+(?:\\.[0-9]+)?|半)'
const UNIT_SRC = `(?:${UNIT_ORDER.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`
const gap = '(?:\\s*的)?(?:\\s*(?:工夫|功夫|时间))?'

/** 时段 → 当天第几分钟。 */
const PHASES = new Map<string, number>([
  ['凌晨', 3 * MIN_HOUR], ['拂晓', 5 * MIN_HOUR], ['黎明', 5 * MIN_HOUR], ['破晓', 5 * MIN_HOUR],
  ['天亮', 5.5 * MIN_HOUR], ['清晨', 6 * MIN_HOUR], ['早晨', 7 * MIN_HOUR], ['早上', 7 * MIN_HOUR],
  ['上午', 9 * MIN_HOUR], ['晌午', 11 * MIN_HOUR], ['正午', 12 * MIN_HOUR], ['中午', 12 * MIN_HOUR],
  ['午后', 14 * MIN_HOUR], ['下午', 15 * MIN_HOUR], ['傍晚', 18 * MIN_HOUR], ['黄昏', 18 * MIN_HOUR],
  ['日落', 18 * MIN_HOUR], ['薄暮', 18.5 * MIN_HOUR], ['入夜', 20 * MIN_HOUR], ['晚上', 20 * MIN_HOUR],
  ['夜里', 21 * MIN_HOUR], ['深夜', 23 * MIN_HOUR], ['子夜', 0], ['半夜', 0],
])
const PHASE_ORDER = [...PHASES.keys()].sort((a, b) => b.length - a.length)
/** 更次：一更 19 点起、每更两小时。 */
const WATCHES = new Map<string, number>([
  ['一更', 19 * MIN_HOUR], ['初更', 19 * MIN_HOUR], ['二更', 21 * MIN_HOUR],
  ['三更', 23 * MIN_HOUR], ['四更', 1 * MIN_HOUR], ['五更', 3 * MIN_HOUR],
])

/** 季节/节气 → 近似月份。只用于和推算月份比对，容差 ±1 月。 */
const SEASONS = new Map<string, number>([
  ['开春', 2], ['初春', 2], ['早春', 2], ['仲春', 3], ['春分', 3], ['暮春', 4], ['晚春', 4],
  ['立夏', 5], ['初夏', 5], ['仲夏', 6], ['夏至', 6], ['盛夏', 7], ['夏末', 8],
  ['立秋', 8], ['初秋', 8], ['仲秋', 9], ['秋分', 9], ['深秋', 10], ['暮秋', 10], ['晚秋', 10],
  ['立冬', 11], ['初冬', 11], ['冬至', 12], ['隆冬', 12], ['寒冬', 12], ['腊月', 12], ['残冬', 1],
])

/** 倒叙/回忆标记。 */
const FLASHBACK_RE = /(回忆|想起|记起|回想|当年|那时|那时候|往事|梦中|记忆|上辈子|多年以前|早在)/

/** 期限句里用作「兑现指纹」的动词。命中即取该动词当 key——不做语义匹配，只做复现检测。 */
const VERBS = [
  '动手', '出发', '启程', '动身', '开战', '攻城', '结盟', '交货', '交人', '上任', '赴约',
  '成亲', '迎娶', '出嫁', '闭关', '出关', '突破', '登门', '拜访', '归还', '送达', '送到',
  '回信', '答复', '交出', '赴死', '迁走', '搬走',
]

const reAfter = new RegExp(`(${NUM_SRC})\\s*(?:个)?\\s*(${UNIT_SRC})${gap}\\s*(?:之后|以后|过后|后|过去了?)`, 'g')
const reBefore = new RegExp(`(${NUM_SRC})\\s*(?:个)?\\s*(${UNIT_SRC})${gap}\\s*(?:之前|以前|前)`, 'g')
const reDue = new RegExp(`(${NUM_SRC})\\s*(?:个)?\\s*(${UNIT_SRC})${gap}\\s*(?:之内|以内|内)`, 'g')
const rePass = new RegExp(`(?:又)?(?:过了?|隔了?)\\s*(${NUM_SRC})?\\s*(?:个)?\\s*(${UNIT_SRC})`, 'g')
const reFullDate = new RegExp(`(${NUM_SRC})\\s*年\\s*(${NUM_SRC})\\s*月\\s*(${NUM_SRC})\\s*[日号]`, 'g')
const DAY_SRC = '(初[一二三四五六七八九十]+|廿[一二三四五六七八九]?|三十[一二三四五六七八九]?|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])'
const MON_SRC = `(?:${NUM_SRC}|正|冬|腊)`
const reMonthDay = new RegExp(`(${MON_SRC})\\s*月\\s*(${DAY_SRC})(?![个里天年次人步月])`, 'g')
const reMonthOnly = new RegExp(`(${MON_SRC})\\s*月(?!份)(?!\\s*[一二三四五六七八九十0-9]+\\s*[个里天年次人步])`, 'g')
const MONTH_ALIAS: Record<string, number> = { 正: 1, 冬: 11, 腊: 12 }
const reVague = /(不多时|没多久|没多久后|不久|不久后|稍后|片刻后|一会儿后|过了一会儿|过了半晌)/
const reAge = new RegExp(`(?:年方|年满|年仅|只有|才)?\\s*(${NUM_SRC})\\s*(?:周?岁|岁数)`, 'g')
const rePhase = new RegExp(`(${PHASE_ORDER.join('|')})`, 'g')
const reWatch = new RegExp(`(${[...WATCHES.keys()].join('|')})`, 'g')
const reSeason = new RegExp(`(${[...SEASONS.keys()].join('|')})`, 'g')
const rePeriodic = new RegExp(`(?:每|逐)\\s*(?:天|日|夜|晚|周|月|年)|每隔\\s*(${NUM_SRC})?\\s*(?:个)?\\s*(${UNIT_SRC})`, 'g')

const NEXT_DAY_RE = /(翌日|次日|第二天|转天|来日|隔天|下一天|第二日|第三天一早|翌日一?早|次日一?早)/
const SAME_DAY_RE = /(当天|当日|同日|是夜|当晚|当夜|同一天|就在这(?:一)?天|这一夜|这天夜里)/

export type TimeMark =
  | { kind: 'advance'; index: number; text: string; deltaMin: number; unit: string; value: number; vague?: boolean }
  | { kind: 'back'; index: number; text: string; deltaMin: number; unit: string; value: number }
  | { kind: 'due'; index: number; text: string; deltaMin: number; unit: string; value: number }
  | { kind: 'anchor'; index: number; text: string; date: { year: number | null; month: number; day: number | null }; weak?: boolean }
  | { kind: 'season'; index: number; text: string; month: number }
  | { kind: 'age'; index: number; text: string; age: number }
  | { kind: 'phase'; index: number; text: string; minuteOfDay: number }
  | { kind: 'same'; index: number; text: string; deltaMin: number }
  | { kind: 'periodic'; index: number; text: string }

/** 扫描单句，返回该句所有时间标记（按出现顺序）。 */
export function scanSentence(sentence: string): TimeMark[] {
  const marks: TimeMark[] = []
  const claimed: Array<[number, number]> = []
  const free = (a: number, b: number): boolean => !claimed.some(([x, y]) => a < y && b > x)
  const take = (a: number, b: number): void => { claimed.push([a, b]) }
  const push = (m: TimeMark): void => { marks.push(m) }

  const each = (re: RegExp, fn: (m: RegExpExecArray) => boolean | void): void => {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(sentence))) {
      if (!free(m.index, m.index + m[0].length)) continue
      if (fn(m) === false) continue
      take(m.index, m.index + m[0].length)
    }
  }

  const deltaAt = (m: RegExpExecArray): { n: number; unitMin: number } | null => {
    const n = parseCnNumber(m[1])
    const unitMin = unitToMinutes(m[2])
    return n == null || unitMin == null ? null : { n, unitMin }
  }

  each(reWatch, (m) => { push({ kind: 'phase', index: m.index, text: m[0], minuteOfDay: WATCHES.get(m[0]) ?? 0 }) })

  each(reDue, (m) => {
    const d = deltaAt(m)
    if (!d) return false
    push({ kind: 'due', index: m.index, text: m[0], deltaMin: d.n * d.unitMin, unit: m[2], value: d.n })
  })

  each(reBefore, (m) => {
    const d = deltaAt(m)
    if (!d) return false
    push({ kind: 'back', index: m.index, text: m[0], deltaMin: -d.n * d.unitMin, unit: m[2], value: d.n })
  })

  each(reAfter, (m) => {
    const d = deltaAt(m)
    if (!d) return false
    push({ kind: 'advance', index: m.index, text: m[0], deltaMin: d.n * d.unitMin, unit: m[2], value: d.n })
  })

  each(rePass, (m) => {
    if (sentence[m.index - 1] === '每') return false
    const n = m[1] ? parseCnNumber(m[1]) : 1
    const unitMin = unitToMinutes(m[2])
    if (n == null || unitMin == null) return false
    push({ kind: 'advance', index: m.index, text: m[0], deltaMin: n * unitMin, unit: m[2], value: n })
  })

  const vg = reVague.exec(sentence)
  if (vg && free(vg.index, vg.index + vg[0].length)) {
    take(vg.index, vg.index + vg[0].length)
    push({ kind: 'advance', index: vg.index, text: vg[0], deltaMin: 30, unit: '模糊', value: 0.5, vague: true })
  }

  const nd = NEXT_DAY_RE.exec(sentence)
  if (nd && free(nd.index, nd.index + nd[0].length)) {
    take(nd.index, nd.index + nd[0].length)
    push({ kind: 'advance', index: nd.index, text: nd[0], deltaMin: MIN_DAY, unit: '日', value: 1 })
  }

  const sd = SAME_DAY_RE.exec(sentence)
  if (sd && free(sd.index, sd.index + sd[0].length)) {
    take(sd.index, sd.index + sd[0].length)
    push({ kind: 'same', index: sd.index, text: sd[0], deltaMin: 0 })
  }

  each(reFullDate, (m) => {
    const y = parseCnNumber(m[1])
    const mo = parseCnNumber(m[2])
    const d = parseCnNumber(m[3])
    if (y == null || mo == null || d == null) return false
    push({ kind: 'anchor', index: m.index, text: m[0], date: { year: y, month: mo, day: d } })
  })

  each(reMonthDay, (m) => {
    const mo = MONTH_ALIAS[m[1]] ?? parseCnNumber(m[1])
    const d = parseCnDay(m[2])
    if (mo == null || d == null || mo > 12) return false
    push({ kind: 'anchor', index: m.index, text: m[0], date: { year: null, month: mo, day: d } })
  })

  each(reMonthOnly, (m) => {
    const mo = MONTH_ALIAS[m[1]] ?? parseCnNumber(m[1])
    if (mo == null || mo < 1 || mo > 12) return false
    push({ kind: 'anchor', index: m.index, text: m[0], date: { year: null, month: mo, day: null }, weak: true })
  })

  each(reSeason, (m) => { push({ kind: 'season', index: m.index, text: m[0], month: SEASONS.get(m[0]) ?? 1 }) })

  each(reAge, (m) => {
    const n = parseCnNumber(m[1])
    if (n == null || n <= 0 || n > 200) return false
    push({ kind: 'age', index: m.index, text: m[0], age: n })
  })

  each(rePhase, (m) => { push({ kind: 'phase', index: m.index, text: m[0], minuteOfDay: PHASES.get(m[0]) ?? 0 }) })

  each(rePeriodic, (m) => { push({ kind: 'periodic', index: m.index, text: m[0] }) })

  marks.sort((a, b) => a.index - b.index)
  return marks
}

const TIME_HINT = /[\d零〇一壹二贰两三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万廿卅半年月日天时辰刻分秒周旬季载宿夜晩晚翌次当同每隔过内前后初正冬腊春夏秋开仲暮早中上下午傍黄深凌黎破清晌晨昏盖会]/

export interface TimeSentence {
  sentence: string
  from: number
  marks: TimeMark[]
  flashback: boolean
  verbs: string[]
}

/** 句子级抽取：返回 [{sentence, from, marks, flashback, verbs}]。 */
export function extractTimeMarks(text: string): TimeSentence[] {
  const sentences = splitSentences(String(text ?? ''))
  const out: TimeSentence[] = []
  for (const s of sentences) {
    const body = s?.text
    if (!body || !body.trim()) continue
    if (!TIME_HINT.test(body)) continue
    const marks = scanSentence(body)
    if (!marks.length) continue
    out.push({
      sentence: body.trim().slice(0, 120),
      from: s.from,
      marks,
      flashback: FLASHBACK_RE.test(body),
      verbs: VERBS.filter((v) => body.includes(v)),
    })
  }
  return out
}

/** 分钟数 → 人话。用于报告，不参与判定。 */
export function formatSpan(minutes: number): string {
  const m = Math.round(Number(minutes) || 0)
  if (Math.abs(m) < 1) return '同一时刻'
  const sign = m < 0 ? '早 ' : ''
  let v = Math.abs(m)
  const parts: string[] = []
  const push = (n: number, label: string): void => { if (n) parts.push(`${n} ${label}`) }
  push(Math.floor(v / MIN_YEAR), '年'); v %= MIN_YEAR
  push(Math.floor(v / MIN_MONTH), '月'); v %= MIN_MONTH
  push(Math.floor(v / MIN_DAY), '天'); v %= MIN_DAY
  push(Math.floor(v / MIN_HOUR), '小时'); v %= MIN_HOUR
  if (!parts.length && v) parts.push(`${Math.round(v)} 分钟`)
  return sign + (parts.join(' ') || '0 分钟')
}

export interface CalendarDate { year: number; month: number; day: number }

/** 分钟偏移 → 虚拟历法日期（360 日/年）。base 为第 0 分钟对应的日期。 */
export function dateAt(cursorMin: number, base: CalendarDate = { year: 1, month: 1, day: 1 }): CalendarDate {
  const baseDays = ((base.year - 1) * 360) + ((base.month - 1) * 30) + (base.day - 1)
  const total = baseDays + Math.floor((Number(cursorMin) || 0) / MIN_DAY)
  const year = Math.floor(total / 360) + 1
  const rest = ((total % 360) + 360) % 360
  return { year, month: Math.floor(rest / 30) + 1, day: (rest % 30) + 1 }
}

/** 日期 → 绝对天数（同 base 口径），便于求差。year 缺失时按 1 年处理（与 DSH 原实现 `(d.year - 1)` 同义的调用前提：仅在有 year 时调用）。 */
export function dateToDays(d: { year?: number | null; month: number; day?: number | null }): number {
  return (((d.year ?? 1) - 1) * 360) + ((d.month - 1) * 30) + ((d.day ?? 15) - 1)
}

/** 月份环差（12 月制）。1 月与 12 月只差 1，不是 11。 */
export function monthGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 12
  return Math.min(d, 12 - d)
}
