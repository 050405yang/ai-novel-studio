/**
 * consistency/style/flavor.ts —— 中文「AI 味」的离散命中判据（零模型、零分词）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/style/flavor.mjs。
 * 纪律：离散命中、带原句、单条不定罪；不输出分数、不算 AI 概率。
 */

const TEMPLATES: Array<[string, string]> = [
  ['不是', '而是'], ['不是', '是'], ['并非', '而是'], ['不仅', '而且'], ['不仅', '更'],
  ['不但', '还'], ['既', '又'], ['既', '也'], ['虽然', '但是'], ['虽然', '却'],
  ['尽管', '却'], ['一边', '一边'], ['一面', '一面'], ['与其', '不如'], ['宁可', '也不'],
  ['无论', '都'], ['只要', '就'], ['只有', '才'], ['因为', '所以'], ['由于', '因此'],
  ['即使', '也'], ['之所以', '是因为'],
]
const NEG_TAIL = new Set(['但', '就', '于', '只', '还', '要', '可', '正', '总', '若', '要', '算', '或'])
const TEMPLATE_NAMES: Record<string, string> = {
  '不是|而是': '否定-修正', '不是|是': '否定-修正', '并非|而是': '否定-修正',
  '不仅|而且': '递进', '不仅|更': '递进', '不但|还': '递进', '既|又': '并列', '既|也': '并列',
  '虽然|但是': '转折', '虽然|却': '转折', '尽管|却': '转折',
  '一边|一边': '并置', '一面|一面': '并置', '与其|不如': '取舍', '宁可|也不': '取舍',
  '无论|都': '让步', '只要|就': '条件', '只有|才': '条件', '因为|所以': '因果',
  '由于|因此': '因果', '即使|也': '让步', '之所以|是因为': '因果',
}
const TPL_FIRST = new RegExp([...new Set(TEMPLATES.map(([m1]) => m1))].sort((a, b) => b.length - a.length).join('|'), 'g')
const TPL_SECOND = new Map<string, string[]>()
for (const [m1, m2] of TEMPLATES) {
  const arr = TPL_SECOND.get(m1) ?? []
  if (!arr.includes(m2)) arr.push(m2)
  TPL_SECOND.set(m1, arr)
}

const BAN_PHRASES = [
  '不禁', '忍不住', '不由得', '不由自主', '心中暗道', '心中一动', '眼中闪过',
  '涌上心头', '在当今', '随着时代的发展', '众所周知', '总而言之', '综上所述',
  '不得不说', '毫无疑问', '值得一提的是', '与此同时', '空气仿佛凝固',
  '仿佛整个世界', '时间仿佛静止', '一种莫名的', '说不出的',
]
const BAN_RE = new RegExp(BAN_PHRASES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')

const EMO_PATTERN =
  /(?:感到|觉得|心中|心里|心底|一股|涌上|涌起|生出|泛起|满心|升起|掠过)(?:了)?(?:涌起|泛起|升起|生出|掠过|翻起)?(?:一阵|一丝|一股|一抹|些许|莫名的|说不出的|强烈的)?(?:愤怒|悲伤|恐惧|喜悦|激动|紧张|失落|欣慰|绝望|兴奋|羞愧|愧疚|温暖|寒意|怒意|杀意|痛苦|不安|烦躁|得意|无奈|委屈|震惊|疑惑|感慨)/g

const DATA_LINE = /^[^：:「」“”"'\n]{1,12}[：:][^：:「」“”"'\n]{1,24}$/
const CLAUSE_SPLIT = /[，；：。！？!?…\n]+/
const SENT_SPLIT_G = /[。！？!?…\n]+/g
const PARA_SPLIT_G = /\n\s*\n|\n/g
const NON_HAN = /[^\u3400-\u4dbf\u4e00-\u9fff]+/g
const NAME_RE_CACHE = new Map<string, RegExp | null>()

function skeletonOf(body: string, nameRe: RegExp | null): string | null {
  if (body.length < 3) return null
  const bucket = body.length <= 8 ? 'S' : body.length <= 16 ? 'M' : body.length <= 28 ? 'L' : 'XL'
  const t = nameRe ? body.replace(nameRe, '') : body
  if (t.length < 2) return null
  return `${bucket}:${t.slice(-3)}`
}

function nameList(characters: unknown): string[] {
  const out: string[] = []
  for (const c of Array.isArray(characters) ? characters : []) {
    const n = typeof c === 'string' ? c : (c as { name?: unknown })?.name
    if (typeof n === 'string' && n.trim().length >= 2) out.push(n.trim())
  }
  return out.sort((a, b) => b.length - a.length)
}

function contextOf(text: string, at: number, len: number, pad = 18): string {
  const from = Math.max(0, at - pad)
  const to = Math.min(text.length, at + len + pad)
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ').trim() + (to < text.length ? '…' : '')
}

function round3(v: number): number { return Math.round(v * 1000) / 1000 }

/** 变异系数：标准差 / 均值（与 quality/engine 同口径；样本不足返回 1＝不判过匀）。 */
function cvOf(values: number[]): number {
  if (values.length < 2) return 1
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  if (mean === 0) return 1
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
  return Math.sqrt(variance) / mean
}

function bigramsOf(text: string): number[] {
  const out: number[] = []
  let prev = -1
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (!((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf))) { prev = -1; continue }
    if (prev >= 0) out.push(prev * 65536 + c)
    prev = c
  }
  return out
}

interface Range { from: number; to: number; text: string }

function splitRanges(text: string, g: RegExp): Range[] {
  const out: Range[] = []
  g.lastIndex = 0
  let from = 0
  let m: RegExpExecArray | null
  while ((m = g.exec(text)) !== null) {
    if (m.index > from) out.push({ from, to: m.index, text: text.slice(from, m.index) })
    from = m.index + m[0].length
  }
  if (from < text.length) out.push({ from, to: text.length, text: text.slice(from) })
  return out
}

function sentenceIndexOf(ranges: Range[], at: number): number {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = ranges[mid]
    if (at < r.from) hi = mid - 1
    else if (at >= r.to) lo = mid + 1
    else return mid
  }
  return -1
}

export interface FlavorHit {
  kind: string
  family: string
  evidence: string
  text: string
  at: number
  chapter: number
  count?: number
  rule?: string
  samples?: string[]
}

export interface FlavorScanResult {
  number: number
  title: string
  chars: number
  stats: { sentences: number; paragraphs: number; midRatio: number; repRatio: number }
  hits: FlavorHit[]
  lowInfoParas: number
}

export interface FlavorOptions {
  characters?: unknown
  deChainMin?: number
  skeletonMin?: number
  runMin?: number
  lowinfoRate?: number
  maxEvidence?: number
}

/** 单章扫描。返回 { number, title, chars, stats, hits, lowInfoParas }。 */
export function scanChapter(chapter: { number?: unknown; title?: unknown; text?: unknown }, options: FlavorOptions = {}): FlavorScanResult {
  const number = Number(chapter?.number ?? 0)
  const text = String(chapter?.text ?? '')
  const names = nameList(options.characters)
  const opt = {
    deChainMin: options.deChainMin ?? 3,
    skeletonMin: options.skeletonMin ?? 4,
    runMin: options.runMin ?? 3,
    lowinfoRate: options.lowinfoRate ?? 0.12,
    maxEvidence: options.maxEvidence ?? 6,
  }
  const hits: FlavorHit[] = []
  const push = (kind: string, family: string, evidence: string, snippet: string, at: number, extra?: Record<string, unknown>): void => {
    hits.push({ kind, family, evidence, text: snippet, at, chapter: number, ...(extra ?? {}) })
  }

  const clauses = text.split(CLAUSE_SPLIT).filter((s) => s.trim())
  const sentenceRanges = splitRanges(text, SENT_SPLIT_G)

  // 模板句对
  const tplHits = new Map<string, { name: string; count: number; sample: string }>()
  TPL_FIRST.lastIndex = 0
  let mm: RegExpExecArray | null
  while ((mm = TPL_FIRST.exec(text)) !== null) {
    const m1 = mm[0]
    const seconds = TPL_SECOND.get(m1)
    if (!seconds) continue
    const si = sentenceIndexOf(sentenceRanges, mm.index)
    if (si < 0) continue
    const sent = sentenceRanges[si]
    const localAt = mm.index - sent.from
    let matched = false
    for (const m2 of seconds) {
      if (matched) break
      let scan = localAt + m1.length
      for (;;) {
        const at2 = sent.text.indexOf(m2, scan)
        if (at2 < 0) break
        if (m1 === '不是' && m2 === '是' && NEG_TAIL.has(sent.text[at2 - 1] ?? '')) { scan = at2 + m2.length; continue }
        const key = `${m1}|${m2}`
        const bucket = tplHits.get(key) ?? { name: TEMPLATE_NAMES[key] ?? '模板', count: 0, sample: '' }
        bucket.count += 1
        if (!bucket.sample) bucket.sample = sent.text.trim().slice(0, 60)
        tplHits.set(key, bucket)
        matched = true
        break
      }
    }
  }
  for (const [key, v] of tplHits) {
    push('template', 'template', `模板句「${v.name}」×${v.count}`, v.sample, -1, { rule: key, count: v.count })
  }

  // 「的」长链
  const deChains: Array<{ clause: string; n: number }> = []
  for (const clause of clauses) {
    if (clause.indexOf('的') < 0) continue
    const run = clause.split('的').length - 1
    if (run >= opt.deChainMin) deChains.push({ clause: clause.trim().slice(0, 80), n: run })
  }
  if (deChains.length) {
    push('deChain', 'density', `长定语堆叠（一子句 ${deChains[0].n} 个「的」）×${deChains.length}`, deChains[0].clause, -1,
      { count: deChains.length, samples: deChains.slice(0, opt.maxEvidence).map((d) => d.clause) })
  }

  // 情绪直写
  const emo = [...text.matchAll(EMO_PATTERN)]
  if (emo.length) {
    push('emotion', 'template', `情绪直写 ×${emo.length}`, contextOf(text, emo[0].index ?? 0, emo[0][0].length), emo[0].index ?? -1,
      { count: emo.length, samples: emo.slice(0, opt.maxEvidence).map((m) => contextOf(text, m.index ?? 0, m[0].length)) })
  }

  // 套话
  const banHits: Array<{ phrase: string; at: number }> = []
  BAN_RE.lastIndex = 0
  let bm: RegExpExecArray | null
  while ((bm = BAN_RE.exec(text)) !== null) banHits.push({ phrase: bm[0], at: bm.index })
  if (banHits.length) {
    push('ban', 'template', `套话 ×${banHits.length}（${banHits.slice(0, 3).map((b) => b.phrase).join('、')}…）`,
      contextOf(text, banHits[0].at, banHits[0].phrase.length), banHits[0].at,
      { count: banHits.length, samples: banHits.slice(0, opt.maxEvidence).map((b) => contextOf(text, b.at, b.phrase.length)) })
  }

  // 系统数据行
  const lines = text.split('\n')
  let runStart = -1
  const dataRuns: Array<{ from: number; n: number; sample: string }> = []
  for (let i = 0; i <= lines.length; i++) {
    const line = i < lines.length ? lines[i].trim() : ''
    const isData = line.length > 0 && (line.indexOf('：') > 0 || line.indexOf(':') > 0) && DATA_LINE.test(line)
    if (isData && runStart < 0) runStart = i
    if (!isData && runStart >= 0) {
      if (i - runStart >= 2) dataRuns.push({ from: runStart, n: i - runStart, sample: lines[runStart].trim() })
      runStart = -1
    }
  }
  if (dataRuns.length) {
    push('dataline', 'template', `系统数据行 ${dataRuns.length} 段`, dataRuns[0].sample, -1,
      { count: dataRuns.reduce((a, d) => a + d.n, 0), samples: dataRuns.slice(0, opt.maxEvidence).map((d) => d.sample) })
  }

  // 段落句数分布：3-4 句段占比
  const paraRanges = splitRanges(text, PARA_SPLIT_G).filter((r) => r.text.trim())
  const paras = paraRanges.map((r) => r.text.trim())
  const paraSentCount = new Array<number>(paraRanges.length).fill(0)
  for (const sr of sentenceRanges) {
    const pi = sentenceIndexOf(paraRanges, sr.from)
    if (pi >= 0) paraSentCount[pi] += 1
  }
  let midParas = 0
  for (const n of paraSentCount) if (n >= 3 && n <= 4) midParas += 1
  const midRatio = paras.length ? midParas / paras.length : 0

  // 重复骨架 + 排比簇
  const sentences = sentenceRanges.map((r) => r.text).filter((s) => s.trim())
  const nameKey = names.join('\u0001')
  let nameRe = NAME_RE_CACHE.get(nameKey)
  if (nameRe === undefined) {
    nameRe = names.length
      ? new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
      : null
    if (NAME_RE_CACHE.size < 8) NAME_RE_CACHE.set(nameKey, nameRe)
  }
  const signatures: Array<string | null> = []
  const counts = new Map<string, number>()
  for (const s of sentences) {
    const sig = skeletonOf(s.replace(NON_HAN, ''), nameRe)
    signatures.push(sig)
    if (sig) counts.set(sig, (counts.get(sig) ?? 0) + 1)
  }
  const totalSig = signatures.filter(Boolean).length
  const repClusters = [...counts.entries()]
    .filter(([, n]) => n >= opt.skeletonMin)
    .filter(([, n]) => totalSig < 20 || n / totalSig <= 0.25)
    .sort((a, b) => b[1] - a[1])
  const repCount = repClusters.reduce((a, [, n]) => a + n, 0)
  const repRatio = totalSig ? repCount / totalSig : 0
  if (repClusters.length) {
    push('skeleton', 'repeat', `重复骨架 ${repClusters.length} 簇（占句 ${(repRatio * 100).toFixed(1)}%）`,
      `${repClusters[0][0]} ×${repClusters[0][1]}`, -1,
      { count: repClusters.length, repRatio: round3(repRatio), samples: repClusters.slice(0, opt.maxEvidence).map(([sig, n]) => `${sig} ×${n}`) })
  }

  const runsOut: Array<{ at: number; n: number; sig: string; sample: string }> = []
  for (let i = 0; i + opt.runMin <= signatures.length; i++) {
    const sig = signatures[i]
    if (!sig) continue
    let k = 1
    while (i + k < signatures.length && signatures[i + k] === sig) k += 1
    if (k >= opt.runMin) {
      runsOut.push({ at: i, n: k, sig, sample: sentences.slice(i, i + k).join('。').slice(0, 80) })
      i += k - 1
    }
  }
  if (runsOut.length) {
    push('run', 'repeat', `排比簇 ${runsOut.length} 处（最长 ${Math.max(...runsOut.map((r) => r.n))} 句）`,
      runsOut[0].sample, -1,
      { count: runsOut.length, samples: runsOut.slice(0, opt.maxEvidence).map((r) => `${r.n} 句连排：${r.sample}`) })
  }

  // 节奏（rhythm）：「节奏均匀」是 DSH playbook 的族名，此前只有空族名没有命中；
  // 两条判据与 quality/engine 的 uniformSentence / 段落句数分布同口径（线索不是判决）。
  const hanLens = sentences.map((s) => s.replace(NON_HAN, '').length).filter((n) => n > 0)
  const sentenceCv = cvOf(hanLens)
  if (hanLens.length >= 12 && sentenceCv < 0.35) {
    push('uniformSentence', 'rhythm', `句长过匀（${hanLens.length} 句，变异系数 ${sentenceCv.toFixed(2)}）`,
      sentences[0].trim().slice(0, 60), -1,
      { count: 1, samples: sentences.slice(0, opt.maxEvidence).map((s) => s.trim().slice(0, 40)) })
  }
  if (paras.length >= 6 && midRatio >= 0.6) {
    push('midParagraph', 'rhythm', `段落句数整齐（${midParas}/${paras.length} 段为 3–4 句，占 ${(midRatio * 100).toFixed(0)}%）`,
      paras[0].slice(0, 60), -1,
      { count: 1, samples: paras.slice(0, opt.maxEvidence).map((p) => p.slice(0, 40)) })
  }

  // 信息停滞
  const memCounts = new Map<number, number>()
  const memQueue: number[] = []
  let memHead = 0
  const MEM_WINDOW = 400
  const lowInfo: Array<{ para: number; rate: number; sample: string }> = []
  for (let pi = 0; pi < paras.length; pi++) {
    const tokens = bigramsOf(paras[pi])
    if (tokens.length < 5) continue
    let fresh = 0
    for (const t of tokens) if (!memCounts.has(t)) fresh += 1
    const rate = fresh / tokens.length
    for (const t of tokens) {
      memQueue.push(t)
      memCounts.set(t, (memCounts.get(t) ?? 0) + 1)
    }
    while (memQueue.length - memHead > MEM_WINDOW) {
      const out = memQueue[memHead]
      memHead += 1
      const c = (memCounts.get(out) ?? 1) - 1
      if (c <= 0) memCounts.delete(out)
      else memCounts.set(out, c)
    }
    if (memHead > 4096) { memQueue.splice(0, memHead); memHead = 0 }
    if (rate < opt.lowinfoRate) lowInfo.push({ para: pi + 1, rate, sample: paras[pi].slice(0, 60) })
  }
  if (lowInfo.length) {
    push('lowinfo', 'density', `信息停滞 ${lowInfo.length} 段（新词率 <${(opt.lowinfoRate * 100).toFixed(0)}%）`,
      lowInfo[0].sample, -1,
      { count: lowInfo.length, samples: lowInfo.slice(0, opt.maxEvidence).map((l) => `第 ${l.para} 段（新词率 ${(l.rate * 100).toFixed(0)}%）：${l.sample}`) })
  }

  return {
    number,
    title: String(chapter?.title ?? ''),
    chars: text.length,
    stats: { sentences: sentences.length, paragraphs: paras.length, midRatio: round3(midRatio), repRatio: round3(repRatio) },
    hits,
    lowInfoParas: lowInfo.length,
  }
}

export const FAMILIES: Record<string, string> = {
  template: '模板腔（句式套子/情绪直写/套话）',
  density: '密度（定语链/信息停滞）',
  repeat: '重复（骨架/排比）',
  rhythm: '节奏（句长与段长分布）',
  device: '装置（跨章收尾复读）',
}

export interface FamilySummaryRow {
  count: number
  hits: number
  chapters: number
  items: string[]
}

export function familySummary(chapters: Array<{ number?: number; hits?: FlavorHit[] }>): Record<string, FamilySummaryRow> {
  const out: Record<string, FamilySummaryRow> = {}
  for (const key of Object.keys(FAMILIES)) out[key] = { count: 0, hits: 0, chapters: 0, items: [] }
  for (const ch of Array.isArray(chapters) ? chapters : []) {
    const touched = new Set<string>()
    for (const hit of ch?.hits ?? []) {
      const fam = out[hit.family] ?? (out[hit.family] = { count: 0, hits: 0, chapters: 0, items: [] })
      fam.count += 1
      fam.hits += Number(hit.count ?? 1)
      touched.add(hit.family)
      if (fam.items.length < 8) fam.items.push(`第${ch.number}章 ${hit.evidence}`)
    }
    for (const f of touched) out[f].chapters += 1
  }
  return out
}
