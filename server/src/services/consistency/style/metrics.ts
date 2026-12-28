/**
 * consistency/style/metrics.ts —— 文风指纹：20 维确定性统计（零模型、零分词、零依赖）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/style/metrics.mjs。
 * 纪律：只做「如实测量」，不做判据、不下结论；判据在 flavor.ts 与 style.ts。
 */
import { charCount, extractQuotes, splitParagraphs } from '../relation/craftText'
import { splitSentences } from '../parse'

const FUNCTION_WORDS = [
  '的', '了', '着', '是', '在', '和', '与', '及', '或', '而', '但', '却', '也', '就', '都', '又', '还', '只', '才',
  '把', '被', '让', '给', '从', '向', '对', '为', '以', '于', '因', '所', '其', '这', '那', '他', '她', '它', '我', '你',
  '们', '一个', '没有', '不是', '只是', '已经', '忽然', '突然', '于是', '因此', '然而', '所以', '但是', '而且', '并且',
]
const ABSTRACT = [
  '一种', '某种', '仿佛', '似乎', '好像', '莫名', '无法', '难以', '说不清', '不知为何',
  '瞬间', '忽然', '突然', '渐渐', '微微', '淡淡', '轻轻', '温柔', '深邃', '复杂',
  '情绪', '感觉', '氛围', '气息', '味道',
]
const EXPLAIN = [
  '因为', '所以', '于是', '因此', '然而', '可是', '事实上', '这意味着', '换句话说',
  '与此同时', '原本', '其实', '毕竟', '显然', '当然', '总之',
]
const CONNECTIVES = [
  '因为', '所以', '因此', '然而', '但是', '可是', '于是', '此外', '同时', '不过',
  '而且', '并且', '总之', '其实', '显然', '当然',
]
const NOMINALIZE = /[\u4e00-\u9fff]{1,4}(?:性|化|感)/g
const PASSIVE = /(?:被|受到|遭到|得以|为[^。！？]{0,10}?所)/g
const MATTR_WINDOW = 50
const TRIGRAM_SAMPLE = 400_000

export const DIMENSIONS: Array<[string, string]> = [
  ['sentenceMean', '平均句长'],
  ['sentenceCv', '句长波动'],
  ['paragraphMean', '平均段长'],
  ['paragraphCv', '段长波动'],
  ['dialogueRatio', '对话占比'],
  ['shortRatio', '短句占比'],
  ['longRatio', '长句占比'],
  ['abstractPer1k', '抽象修饰/千字'],
  ['explanationPer1k', '解释连词/千字'],
  ['functionWordRatio', '虚词占比'],
  ['mattr', '词汇丰富度'],
  ['nominalizationPer1k', '名词化/千字'],
  ['passivePer1k', '被动式/千字'],
  ['connectiveChainRatio', '连词开头句'],
  ['dashPer1k', '破折号/千字'],
  ['ellipsisPer1k', '省略号/千字'],
  ['questionPer1k', '问号/千字'],
  ['exclaimPer1k', '感叹号/千字'],
  ['topOpenerShare', '句首最高频占比'],
  ['topTrigramShare', '三字最高频占比'],
]

export const MIN_HALF: Record<string, number> = {
  sentenceMean: 2.5,
  sentenceCv: 0.08,
  paragraphMean: 8,
  paragraphCv: 0.08,
  dialogueRatio: 0.06,
  shortRatio: 0.05,
  longRatio: 0.04,
  abstractPer1k: 0.8,
  explanationPer1k: 0.8,
  functionWordRatio: 0.02,
  mattr: 0.03,
  nominalizationPer1k: 0.8,
  passivePer1k: 0.5,
  connectiveChainRatio: 0.04,
  dashPer1k: 0.4,
  ellipsisPer1k: 0.4,
  questionPer1k: 0.3,
  exclaimPer1k: 0.2,
  topOpenerShare: 0.04,
  topTrigramShare: 0.02,
}

function compile(words: string[]): RegExp {
  const escaped = [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(escaped.join('|'), 'g')
}
const FUNCTION_RE = compile(FUNCTION_WORDS)
const ABSTRACT_RE = compile(ABSTRACT)
const EXPLAIN_RE = compile(EXPLAIN)
const DE_RE = /的/g

function countMatches(text: string, re: RegExp): number {
  let n = 0
  re.lastIndex = 0
  while (re.exec(text) !== null) n += 1
  return n
}

function mattr(tokens: number[], window = MATTR_WINDOW): number {
  if (!tokens.length) return 0
  if (tokens.length <= window) return new Set(tokens).size / tokens.length
  const counts = new Map<number, number>()
  let distinct = 0
  for (let i = 0; i < window; i++) {
    const t = tokens[i]
    const c = counts.get(t) ?? 0
    if (c === 0) distinct += 1
    counts.set(t, c + 1)
  }
  let total = distinct / window
  let windows = 1
  for (let i = window; i < tokens.length; i++) {
    const out = tokens[i - window]
    const oc = (counts.get(out) ?? 0) - 1
    if (oc === 0) { counts.delete(out); distinct -= 1 } else counts.set(out, oc)
    const inn = tokens[i]
    const ic = counts.get(inn) ?? 0
    if (ic === 0) distinct += 1
    counts.set(inn, ic + 1)
    total += distinct / window
    windows += 1
  }
  return total / windows
}

function isHanCode(c: number): boolean {
  return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)
}

function tokensOf(text: string): number[] {
  const out: number[] = []
  const src = String(text ?? '')
  let prev = -1
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i)
    if (!isHanCode(c)) { prev = -1; continue }
    if (prev >= 0) out.push(prev * 65536 + c)
    prev = c
  }
  return out
}

function trigramShare(text: string): { share: number; samples: number } {
  const counts = new Map<number, number>()
  let samples = 0
  const src = String(text ?? '')
  const step = Math.max(1, Math.ceil((src.length - 2) / TRIGRAM_SAMPLE))
  for (let i = 0; i + 3 <= src.length; i += 1) {
    if (step > 1 && i % step !== 0) continue
    const a = src.charCodeAt(i)
    const b = src.charCodeAt(i + 1)
    const c = src.charCodeAt(i + 2)
    if (!isHanCode(a) || !isHanCode(b) || !isHanCode(c)) continue
    const key = ((a - 0x4e00) * 20992 + (b - 0x4e00)) * 20992 + (c - 0x4e00)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    samples += 1
  }
  let best = 0
  for (const v of counts.values()) if (v > best) best = v
  return { share: samples ? best / samples : 0, samples }
}

function openerShare(sentences: Array<{ text: string }>): { share: number; top: string } {
  if (!sentences.length) return { share: 0, top: '' }
  const counts = new Map<string, number>()
  for (const s of sentences) {
    const head = s.text.slice(0, 2)
    if (head.length < 2) continue
    counts.set(head, (counts.get(head) ?? 0) + 1)
  }
  let best = 0
  let top = ''
  for (const [k, v] of counts) if (v > best) { best = v; top = k }
  return { share: counts.size ? best / sentences.length : 0, top }
}

function stdevOf(values: number[], meanValue: number): number {
  if (values.length < 2) return 0
  let acc = 0
  for (const v of values) acc += (v - meanValue) ** 2
  return Math.sqrt(acc / values.length)
}

const round = (v: number, d = 3): number => (Number.isFinite(v) ? Number(v.toFixed(d)) : v)

export type FingerprintValues = Record<string, number>

export interface FingerprintRaw {
  chars: number
  nSent: number
  nPara: number
  sentSum: number
  paraSum: number
  sentCv: number
  paraCv: number
  shortCount: number
  longCount: number
  quoteChars: number
  deHits: number
  functionHits: number
  abstractHits: number
  explainHits: number
  nominalization: number
  passive: number
  connectiveOpeners: number
  nSentences: number
  dash: number
  ellipsis: number
  question: number
  exclaim: number
  topTrigramShare: number
  topOpenerShare: number
  mattr: number
  tokens: number
}

export interface FingerprintResult {
  chars: number
  sentences: number
  paragraphs: number
  values: FingerprintValues
  raw: FingerprintRaw
}

/** 单文本指纹。返回 { chars, sentences, paragraphs, values, raw }。 */
export function fingerprint(text: string): FingerprintResult {
  const body = String(text ?? '')
  const chars = Math.max(1, charCount(body))
  const sentences = splitSentences(body)
  const paragraphs = splitParagraphs(body)
  const quotes = extractQuotes(body)

  const sentLens: number[] = []
  for (const s of sentences) if (s.chars > 0) sentLens.push(s.chars)
  const paraLens: number[] = []
  for (const p of paragraphs) if (p.chars > 0) paraLens.push(p.chars)

  const sentSum = sentLens.reduce((a, v) => a + v, 0)
  const paraSum = paraLens.reduce((a, v) => a + v, 0)
  const sentMean = sentLens.length ? sentSum / sentLens.length : 0
  const paraMean = paraLens.length ? paraSum / paraLens.length : 0
  const sentCv = sentMean ? stdevOf(sentLens, sentMean) / sentMean : 0
  const paraCv = paraMean ? stdevOf(paraLens, paraMean) / paraMean : 0
  const shortCount = sentLens.filter((v) => v <= 8).length
  const longCount = sentLens.filter((v) => v >= 40).length

  let quoteChars = 0
  for (const q of quotes) quoteChars += charCount(q.inner)

  let connectiveOpeners = 0
  for (const s of sentences) {
    const head = s.text.replace(/^[\s「」『』“”"'‘’]*/u, '')
    for (const c of CONNECTIVES) if (head.startsWith(c)) { connectiveOpeners += 1; break }
  }

  const tokens = tokensOf(body)
  const dash = (body.match(/——|—/g) ?? []).length
  const ellipsis = (body.match(/…{2,}|\.{3,}/g) ?? []).length
  const question = (body.match(/[？?]/g) ?? []).length
  const exclaim = (body.match(/[！!]/g) ?? []).length

  const deHits = countMatches(body, DE_RE)
  const functionHits = countMatches(body, FUNCTION_RE)
  const abstractHits = countMatches(body, ABSTRACT_RE)
  const explainHits = countMatches(body, EXPLAIN_RE)
  const nominalization = (body.match(NOMINALIZE) ?? []).length
  const passive = (body.match(PASSIVE) ?? []).length

  const tri = trigramShare(body)
  const open = openerShare(sentences)

  const per1k = (n: number): number => round((n * 1000) / chars, 2)
  const values: FingerprintValues = {
    sentenceMean: round(sentMean, 2),
    sentenceCv: round(sentCv, 3),
    paragraphMean: round(paraMean, 2),
    paragraphCv: round(paraCv, 3),
    dialogueRatio: round(quoteChars / chars, 3),
    shortRatio: round(sentLens.length ? shortCount / sentLens.length : 0, 3),
    longRatio: round(sentLens.length ? longCount / sentLens.length : 0, 3),
    abstractPer1k: per1k(abstractHits),
    explanationPer1k: per1k(explainHits),
    functionWordRatio: round(functionHits / chars, 3),
    mattr: round(mattr(tokens), 3),
    nominalizationPer1k: per1k(nominalization),
    passivePer1k: per1k(passive),
    connectiveChainRatio: round(sentences.length ? connectiveOpeners / sentences.length : 0, 3),
    dashPer1k: per1k(dash),
    ellipsisPer1k: per1k(ellipsis),
    questionPer1k: per1k(question),
    exclaimPer1k: per1k(exclaim),
    topOpenerShare: round(open.share, 3),
    topTrigramShare: round(tri.share, 4),
  }

  return {
    chars,
    sentences: sentences.length,
    paragraphs: paragraphs.length,
    values,
    raw: {
      chars,
      nSent: sentLens.length,
      nPara: paraLens.length,
      sentSum, paraSum, sentCv, paraCv,
      shortCount, longCount,
      quoteChars, deHits,
      functionHits, abstractHits, explainHits, nominalization, passive,
      connectiveOpeners, nSentences: sentences.length,
      dash, ellipsis, question, exclaim,
      topTrigramShare: tri.share, topOpenerShare: open.share,
      mattr: values.mattr, tokens: tokens.length,
    },
  }
}

export interface MergedFingerprint {
  chars: number
  sentences: number
  paragraphs: number
  values: FingerprintValues
}

/** 多章聚合：把 raw 相加后重算比率。 */
export function mergeFingerprints(list: FingerprintResult[]): MergedFingerprint | null {
  const items = (Array.isArray(list) ? list : []).filter((x) => x?.raw)
  if (!items.length) return null
  const sum = (k: keyof FingerprintRaw): number => items.reduce((a, x) => a + (x.raw[k] ?? 0), 0)
  const chars = Math.max(1, sum('chars'))
  const nSent = sum('nSent')
  const nPara = sum('nPara')
  const sentMean = nSent ? sum('sentSum') / nSent : 0
  const paraMean = nPara ? sum('paraSum') / nPara : 0
  const wMean = (k: keyof FingerprintRaw, weightKey: keyof FingerprintRaw): number => {
    const w = sum(weightKey)
    if (!w) return 0
    return items.reduce((a, x) => a + (x.raw[k] ?? 0) * (x.raw[weightKey] ?? 0), 0) / w
  }
  const per1k = (n: number): number => round((n * 1000) / chars, 2)
  const values: FingerprintValues = {
    sentenceMean: round(sentMean, 2),
    sentenceCv: round(wMean('sentCv', 'nSent'), 3),
    paragraphMean: round(paraMean, 2),
    paragraphCv: round(wMean('paraCv', 'nPara'), 3),
    dialogueRatio: round(sum('quoteChars') / chars, 3),
    shortRatio: round(nSent ? sum('shortCount') / nSent : 0, 3),
    longRatio: round(nSent ? sum('longCount') / nSent : 0, 3),
    abstractPer1k: per1k(sum('abstractHits')),
    explanationPer1k: per1k(sum('explainHits')),
    functionWordRatio: round(sum('functionHits') / chars, 3),
    mattr: round(wMean('mattr', 'tokens'), 3),
    nominalizationPer1k: per1k(sum('nominalization')),
    passivePer1k: per1k(sum('passive')),
    connectiveChainRatio: round(sum('connectiveOpeners') / Math.max(1, sum('nSentences')), 3),
    dashPer1k: per1k(sum('dash')),
    ellipsisPer1k: per1k(sum('ellipsis')),
    questionPer1k: per1k(sum('question')),
    exclaimPer1k: per1k(sum('exclaim')),
    topOpenerShare: round(wMean('topOpenerShare', 'chars'), 3),
    topTrigramShare: round(wMean('topTrigramShare', 'chars'), 4),
  }
  return { chars, sentences: nSent, paragraphs: nPara, values }
}
