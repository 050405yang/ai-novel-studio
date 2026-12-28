/**
 * consistency/dialogue/voices.ts —— 每个角色的台词指纹与「这两个人的台词能不能互换」。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/dialogue/voices.mjs。
 * 纪律：只跟自己比、不给分、单指标不定罪；测的是「可分性」不是「质量」。
 */
import { charCount, topGrams } from '../relation/craftText'

const PARTICLES = ['啊', '呢', '吧', '么', '呀', '哦', '嘛', '啦', '哈', '嘿', '哼', '唉', '嗯', '咦', '哎']
const ASK = /[？?]/g
const BANG = /[！!]/g
const ELLIPSIS = /(……|\.\.\.)/g

const countRe = (text: string, re: RegExp): number => {
  re.lastIndex = 0
  let n = 0
  while (re.exec(text) !== null) n += 1
  return n
}

export interface SpeakerFingerprint {
  name: string
  lines: number
  chars: number
  avgChars: number
  askRatio: number
  bangRatio: number
  ellipsisRatio: number
  particleShare: Record<string, number>
  particlePer100: number
  catchphrase: Array<{ gram: string; count: number }>
  shortest: string
  longest: string
}

export function fingerprintSpeaker(name: string, lines: string[], opts: { minLines?: number } = {}): SpeakerFingerprint | null {
  const minLines = Number(opts.minLines) || 6
  if (lines.length < minLines) return null
  const all = lines.join('\n')
  const chars = charCount(all)
  if (chars < 40) return null
  const particle: Record<string, number> = {}
  for (const p of PARTICLES) {
    const n = all.split(p).length - 1
    if (n) particle[p] = n
  }
  const total = PARTICLES.reduce((n, p) => n + (particle[p] ?? 0), 0)
  const share: Record<string, number> = {}
  for (const [p, n] of Object.entries(particle)) share[p] = total ? n / total : 0
  return {
    name,
    lines: lines.length,
    chars,
    avgChars: chars / lines.length,
    askRatio: countRe(all, ASK) / lines.length,
    bangRatio: countRe(all, BANG) / lines.length,
    ellipsisRatio: countRe(all, ELLIPSIS) / lines.length,
    particleShare: share,
    particlePer100: total ? (total * 100) / chars : 0,
    catchphrase: topGrams(all, { n: 3, limit: 3, min: Math.max(3, Math.ceil(lines.length / 2)) }),
    shortest: lines.reduce((a, b) => (charCount(b) < charCount(a) ? b : a)),
    longest: lines.reduce((a, b) => (charCount(b) > charCount(a) ? b : a)),
  }
}

function cosineDistance(a: Record<string, number>, b: Record<string, number>): number {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  let dot = 0
  let na = 0
  let nb = 0
  for (const k of keys) {
    const x = a[k] ?? 0
    const y = b[k] ?? 0
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (!na && !nb) return 0
  if (!na || !nb) return 1
  return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb))
}

const norm = (v: number, scale: number): number => Math.min(1, Math.abs(v) / scale)

export interface Separability {
  a: string
  b: string
  distance: number
  swappable: boolean
  parts: { len: number; ask: number; bang: number; ellipsis: number; particle: number }
}

export function separability(a: SpeakerFingerprint, b: SpeakerFingerprint, opts: { swapWarn?: number } = {}): Separability {
  const warn = Number(opts.swapWarn) > 0 ? Number(opts.swapWarn) : 0.16
  const parts = {
    len: norm(Math.log1p(a.avgChars) - Math.log1p(b.avgChars), 0.4),
    ask: norm(a.askRatio - b.askRatio, 0.25),
    bang: norm(a.bangRatio - b.bangRatio, 0.15),
    ellipsis: norm(a.ellipsisRatio - b.ellipsisRatio, 0.2),
    particle: cosineDistance(a.particleShare, b.particleShare),
  }
  const w = { len: 0.3, ask: 0.2, bang: 0.15, ellipsis: 0.1, particle: 0.25 }
  let sum = 0
  for (const k of Object.keys(parts) as Array<keyof typeof parts>) sum += parts[k] * w[k]
  return { a: a.name, b: b.name, distance: sum, swappable: sum < warn, parts }
}

export interface VoiceOutlier {
  name: string
  kind: 'long' | 'short'
  chars: number
  text: string
}

export interface VoicesResult {
  speakers: SpeakerFingerprint[]
  pairs: Separability[]
  outliers: VoiceOutlier[]
  minLines: number
}

export function analyzeVoices(utterances: Array<{ speaker: string | null; inner: string }>, opts: { minLines?: number; swapWarn?: number } = {}): VoicesResult {
  const minLines = Number(opts.minLines) || 6
  const group = new Map<string, string[]>()
  for (const u of utterances) {
    if (!u.speaker || u.speaker === '群体') continue
    const arr = group.get(u.speaker) ?? []
    arr.push(u.inner)
    group.set(u.speaker, arr)
  }
  const speakers: SpeakerFingerprint[] = []
  for (const [name, lines] of group) {
    const fp = fingerprintSpeaker(name, lines, { minLines })
    if (fp) speakers.push(fp)
  }
  speakers.sort((a, b) => b.chars - a.chars)

  const pairs: Separability[] = []
  for (let i = 0; i < speakers.length; i += 1) {
    for (let j = i + 1; j < speakers.length; j += 1) {
      pairs.push(separability(speakers[i], speakers[j], opts))
    }
  }
  pairs.sort((a, b) => a.distance - b.distance)

  const outliers: VoiceOutlier[] = []
  for (const s of speakers) {
    const longest = charCount(s.longest)
    if (longest >= 120) outliers.push({ name: s.name, kind: 'long', chars: longest, text: s.longest })
    if (s.avgChars < 8) outliers.push({ name: s.name, kind: 'short', chars: Math.round(s.avgChars), text: s.shortest })
  }
  return { speakers, pairs, outliers, minLines }
}

export function summarizeVoices(r: VoicesResult): string {
  const rows: string[] = [`台词指纹（${r.speakers.length} 个够样本的角色，每人 ≥${r.minLines} 条）`]
  if (!r.speakers.length) {
    rows.push('  · 没有一个角色攒够台词样本，跳过指纹')
  } else {
    rows.push('  角色        条数  均长  问句率  感叹率  省略号  语气词/百字  口头禅')
    for (const s of r.speakers.slice(0, 12)) {
      rows.push(
        `  ${pad(s.name, 10)}${String(s.lines).padStart(4)}  ${s.avgChars.toFixed(1).padStart(4)}  `
        + `${(s.askRatio * 100).toFixed(0).padStart(5)}%  ${(s.bangRatio * 100).toFixed(0).padStart(5)}%  `
        + `${(s.ellipsisRatio * 100).toFixed(0).padStart(5)}%  ${s.particlePer100.toFixed(1).padStart(10)}  `
        + (s.catchphrase.map((c) => `「${c.gram}」×${c.count}`).join(' ') || '—'),
      )
    }
  }
  const swap = r.pairs.filter((p) => p.swappable)
  if (swap.length) {
    rows.push('', '台词分不开的角色对（遮住「某某说」读者认不出是谁）：')
    for (const p of swap.slice(0, 6)) {
      rows.push(`  · ${p.a} ↔ ${p.b}\u3000可分性 ${(p.distance * 100).toFixed(0)}/100（越低越像）`)
    }
    rows.push('  这是「可分性」不是「质量分」：改法是给其中一人固定的说话习惯（句长、助词、口头禅），不是删台词。')
  } else if (r.pairs.length) {
    rows.push('', '角色之间台词分得开，没有可分性告警。')
  }
  if (r.outliers.length) {
    rows.push('', '台词长度异常：')
    for (const o of r.outliers.slice(0, 6)) {
      const tail = o.text.length > 60 ? `${o.text.slice(0, 60)}…` : o.text
      rows.push(`  · ${o.name} ${o.kind === 'long' ? `单条 ${o.chars} 字` : `平均 ${o.chars} 字`}：「${tail}」`)
    }
  }
  return rows.join('\n')
}

function pad(s: string, n: number): string {
  const len = [...s].length
  return s + ' '.repeat(Math.max(0, n - len))
}
