/**
 * consistency/relation/attitude.ts —— 关系温度四维与称谓漂移。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/relation/attitude.mjs。
 * 四维公式与 zaomeng _coerce_metrics 同构：trust/affection/hostility/ambiguity 0–10。
 */
import { buildMatcher, splitName, type Variant } from './alias'
import { sentenceUnits, type NameIndex, type RelationChapter } from './cooccur'

const POSITIVE = [
  '信任', '信你', '放心', '托付', '拜托', '谢', '抱歉', '对不起', '理解', '体谅',
  '护着', '护住', '挡在', '救', '成全', '照顾', '惦记', '挂念', '担心', '心软',
  '并肩', '一起', '同行', '会意', '默契', '依靠', '依赖', '相信', '原谅', '开口解释',
]
const NEGATIVE = [
  '恨', '杀', '宰', '背叛', '出卖', '威胁', '滚', '厌恶', '恶心', '欺', '辱', '逼',
  '骗', '利用', '冷笑', '咬牙', '夺', '抢', '打断', '呵斥', '翻脸', '决裂', '诅咒',
  '仇', '报复', '折磨', '囚', '拷', '血债',
]
const POWER = ['命令', '下令', '吩咐', '跪下', '叩', '拜见', '俯首', '称臣', '请示', '喝斥', '斥退', '听命']
const CONFLICT = ['灭门', '杀父', '弑', '夺妻', '夺位', '争位', '叛出', '逐出', '休妻', '断义', '割袍', '旧账', '血仇']
const AMBIGUOUS = ['也许', '或许', '未必', '再说', '不一定', '看情况', '到时候']

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const countHits = (text: string, words: string[]): number => {
  let n = 0
  for (const w of words) {
    let at = text.indexOf(w)
    while (at !== -1) { n++; at = text.indexOf(w, at + w.length) }
  }
  return n
}

export interface TextScore {
  hits: { pos: number; neg: number; power: number; conflict: number; ambig: number }
  trust: number
  affection: number
  hostility: number
  ambiguity: number
  powerGap: number
  conflicts: string[]
}

export function scoreText(text: string): TextScore {
  const s = String(text ?? '')
  const pos = countHits(s, POSITIVE)
  const neg = countHits(s, NEGATIVE)
  const power = countHits(s, POWER)
  const conflict = countHits(s, CONFLICT)
  const ambig = countHits(s, AMBIGUOUS)
  const trust = clamp(5 + Math.min(2, pos) - Math.min(3, neg) - Math.min(1, conflict), 0, 10)
  const affection = clamp(5 + Math.min(2, pos) - Math.min(2, neg) - Math.min(2, conflict), 0, 10)
  const hostility = clamp(neg * 1.5 + conflict * 2, 0, 10)
  const ambiguity = clamp(ambig * 2, 0, 10)
  return {
    hits: { pos, neg, power, conflict, ambig },
    trust, affection, hostility, ambiguity,
    powerGap: clamp(power, 0, 5),
    conflicts: CONFLICT.filter((w) => s.includes(w)),
  }
}

export function detectConflicts(metrics: { trust: number; affection: number; hostility: number; ambiguity: number }): string[] {
  const tags: string[] = []
  if (metrics.trust >= 8 && metrics.hostility >= 6) tags.push('high_trust_high_hostility')
  if (metrics.affection >= 8 && metrics.hostility >= 6) tags.push('high_affection_high_hostility')
  if (metrics.ambiguity >= 8 && Math.max(metrics.trust, metrics.affection, metrics.hostility) >= 8) {
    tags.push('high_ambiguity_with_extreme_signal')
  }
  return tags
}

export function intimacyOf(kind: string | undefined, isFullName: boolean): number {
  if (isFullName) return 0
  if (kind === 'surname+honorific') return 1
  if (kind === 'lao+surname') return 2
  if (kind === 'familiar-prefix' || kind === 'familiar-suffix' || kind === 'given-only' || kind === 'given-tail') return 3
  return 0
}

export interface AttitudePair {
  a: string
  b: string
  segments: Array<{ trust: number; affection: number; hostility: number; ambiguity: number; windows: number; conflict: number; power: number }>
  peak: { trust: number; affection: number; hostility: number; ambiguity: number; windows: number; conflict: number; power: number; at: number }
  tags: string[]
  evidence: Array<{ chapter: number; seg: number; text: string }>
}

export interface AppellationRow {
  name: string
  given: string
  series: Array<{ chapter: number; full: number; honor: number; fam: number; call: number; score: number | null }>
  early: number
  late: number
  shift: number
  honorific: number
  familiar: number
  full: number
}

export interface AttitudeResult {
  pairs: AttitudePair[]
  appellations: AppellationRow[]
  segments: number
  firstChapter: number
  lastChapter: number
  report: string
}

export function analyzeAttitude(input: {
  chapters?: RelationChapter[]
  index?: NameIndex
  pairs?: Array<{ a: string; b: string }>
  variantMeta?: Map<string, { kind: string; strong: boolean }>
  segments?: number
} = {}): AttitudeResult {
  const chapters = Array.isArray(input.chapters) ? input.chapters : []
  const index = input.index instanceof Map ? input.index : new Map<string, string>()
  const variantMeta = input.variantMeta instanceof Map ? input.variantMeta : new Map<string, { kind: string; strong: boolean }>()
  const segments = Math.max(2, Math.min(12, Number(input.segments) || 5))
  if (!index.size) return { pairs: [], appellations: [], segments, firstChapter: 0, lastChapter: 0, report: '（没有人名索引，无法统计关系温度）' }

  const matcher = buildMatcher(index)
  const wanted = new Set(
    (Array.isArray(input.pairs) ? input.pairs : [])
      .map((p) => [p.a, p.b].sort().join('|')),
  )

  const chapterNos = chapters.map((c, i) => Number(c?.number ?? c?.no ?? i + 1) || i + 1)
  const first = chapterNos[0] ?? 1
  const last = chapterNos[chapterNos.length - 1] ?? first
  const span = Math.max(1, last - first + 1)
  const segOf = (no: number): number => clamp(Math.floor(((no - first) / span) * segments), 0, segments - 1)

  const acc = new Map<string, {
    a: string; b: string
    segments: Array<{ pos: number; neg: number; conflict: number; power: number; ambig: number; windows: number }>
    evidence: Array<{ chapter: number; seg: number; text: string }>
  }>()
  const appellation = new Map<string, Map<number, { full: number; honor: number; fam: number }>>()

  for (let ci = 0; ci < chapters.length; ci++) {
    const ch = chapters[ci]
    const text = String(ch?.text ?? ch?.body ?? ch?.content ?? '')
    if (!text) continue
    const no = chapterNos[ci]

    const sents = sentenceUnits(text)

    for (const s of sents) {
      for (const m of matcher.find(s)) {
        if (!appellation.has(m.canonical)) appellation.set(m.canonical, new Map())
        const byCh = appellation.get(m.canonical)!
        if (!byCh.has(no)) byCh.set(no, { full: 0, honor: 0, fam: 0 })
        const rec = byCh.get(no)!
        const meta = variantMeta.get(m.name)
        const level = intimacyOf(meta?.kind, m.name === m.canonical)
        if (level === 0) rec.full++
        else if (level >= 3) rec.fam++
        else rec.honor++
      }
    }

    if (!wanted.size) continue
    for (let i = 0; i < sents.length; i++) {
      const window = sents.slice(i, i + 2).join('')
      const names = new Set<string>()
      for (const m of matcher.find(window)) names.add(m.canonical)
      if (names.size < 2) continue
      const arr = [...names].sort()
      for (let x = 0; x < arr.length; x++) {
        for (let y = x + 1; y < arr.length; y++) {
          const key = `${arr[x]}|${arr[y]}`
          if (!wanted.has(key)) continue
          if (!acc.has(key)) {
            acc.set(key, {
              a: arr[x], b: arr[y],
              segments: Array.from({ length: segments }, () => ({ pos: 0, neg: 0, conflict: 0, power: 0, ambig: 0, windows: 0 })),
              evidence: [],
            })
          }
          const entry = acc.get(key)!
          const bucket = entry.segments[segOf(no)]
          const sc = scoreText(window)
          bucket.pos += sc.hits.pos
          bucket.neg += sc.hits.neg
          bucket.power += sc.hits.power
          bucket.conflict += sc.hits.conflict
          bucket.ambig += sc.hits.ambig
          bucket.windows++
          if (entry.evidence.length < 4 && (sc.hits.neg || sc.hits.pos)) {
            entry.evidence.push({ chapter: no, seg: segOf(no), text: window.slice(0, 50) })
          }
        }
      }
    }
  }

  const pairRows: AttitudePair[] = [...acc.values()].map((p) => {
    const segs = p.segments.map((s) => {
      const trust = clamp(5 + Math.min(2, s.pos) - Math.min(3, s.neg) - Math.min(1, s.conflict), 0, 10)
      const affection = clamp(5 + Math.min(2, s.pos) - Math.min(2, s.neg) - Math.min(2, s.conflict), 0, 10)
      const hostility = clamp(s.neg * 1.5 + s.conflict * 2, 0, 10)
      const ambiguity = clamp(s.ambig * 2, 0, 10)
      return { trust, affection, hostility, ambiguity, windows: s.windows, conflict: s.conflict, power: s.power }
    })
    const signal = (s: { trust: number; affection: number; hostility: number; ambiguity: number }): number =>
      s.hostility + Math.abs(s.affection - 5) + Math.abs(s.trust - 5) + Math.abs(s.ambiguity - 3)
    const overall: AttitudePair['peak'] = segs.reduce<AttitudePair['peak']>(
      (best, s, i) => (signal(s) > signal(best) ? { ...s, at: i } : best),
      { ...segs[0], at: 0 },
    )
    const tags = detectConflicts(overall)
    const atPeak = p.evidence.filter((e) => e.seg === overall.at)
    return { a: p.a, b: p.b, segments: segs, peak: overall, tags, evidence: [...atPeak, ...p.evidence].slice(0, 3) }
  }).sort((x, y) => y.peak.windows - x.peak.windows)

  const appRows: AppellationRow[] = [...appellation.entries()].map(([name, byCh]) => {
    const chs = [...byCh.entries()].sort((x, y) => x[0] - y[0])
    const { given } = splitName(name)
    const all = chs.map(([chapter, r]) => {
      const call = r.honor + r.fam
      const score = call ? (r.honor * 1 + r.fam * 3) / call : null
      return { chapter, ...r, call, score: score == null ? null : Number(score.toFixed(2)) }
    })
    const series = all.filter((r) => r.call > 0)
    const fullTotal = all.reduce((a, r) => a + r.full, 0)
    const half = Math.max(1, Math.floor(series.length / 2))
    const avg = (rows: Array<typeof series[number]>): number =>
      (rows.length ? rows.reduce((a, r) => a + (r.score ?? 0), 0) / rows.length : 0)
    const early = avg(series.slice(0, half))
    const late = avg(series.slice(-half))
    return {
      name, given,
      series,
      early: Number(early.toFixed(2)),
      late: Number(late.toFixed(2)),
      shift: Number((late - early).toFixed(2)),
      honorific: series.reduce((a, r) => a + r.honor, 0),
      familiar: series.reduce((a, r) => a + r.fam, 0),
      full: fullTotal,
    }
  }).filter((r) => r.series.length >= 2).sort((x, y) => Math.abs(y.shift) - Math.abs(x.shift))

  const out: AttitudeResult = { pairs: pairRows, appellations: appRows, segments, firstChapter: first, lastChapter: last, report: '' }
  out.report = summarizeAttitude(out)
  return out
}

export function summarizeAttitude(r: AttitudeResult): string {
  const lines: string[] = []
  lines.push(`关系温度与称谓（${r.firstChapter}–${r.lastChapter} 章 / ${r.pairs.length} 对 / ${r.appellations.length} 人有称呼序列）`)

  if (r.pairs.length) {
    lines.push('配对语气（四维，峰值段；口径 = 两人同窗时的整体语气，不区分针对谁）：')
    for (const p of r.pairs.slice(0, 6)) {
      const k = p.peak
      const tagNote = p.tags.length ? `\u3000⚠ ${p.tags.join(',')}` : ''
      lines.push(`  ${p.a} × ${p.b}\u3000信任 ${k.trust} / 亲近 ${k.affection} / 敌意 ${k.hostility} / 模糊 ${k.ambiguity}${tagNote}`)
      if (p.evidence[0]) lines.push(`      证据：第 ${p.evidence[0].chapter} 章「${p.evidence[0].text}」`)
    }
  }

  if (r.appellations.length) {
    const moved = r.appellations.filter((a) => Math.abs(a.shift) >= 0.5)
    lines.push(moved.length ? '称谓漂移（称呼变了 = 关系变了，这是正文里最硬的证据）：' : '称谓：没有明显漂移')
    for (const a of moved.slice(0, 6)) {
      const dir = a.shift > 0 ? '趋于亲近' : '趋于疏远'
      lines.push(`  ${a.name}\u3000${a.early} → ${a.late}（${dir}）\u3000全名 ${a.full} / 敬称 ${a.honorific} / 亲昵 ${a.familiar}`)
    }
  }

  if (!r.pairs.length && !r.appellations.length) {
    lines.push('没有足够的关系信号：检查人物名单是否覆盖正文里的称呼写法')
  }
  return lines.join('\n')
}

/** 供调用方构造 variantMeta 的辅助（与 clusterNames 输出配合）。 */
export function collectVariantMeta(cluster: { characters: Array<{ variants: Variant[] }> }): Map<string, { kind: string; strong: boolean }> {
  const out = new Map<string, { kind: string; strong: boolean }>()
  for (const c of cluster.characters) for (const v of c.variants) out.set(v.variant, { kind: v.kind, strong: v.strong })
  return out
}
