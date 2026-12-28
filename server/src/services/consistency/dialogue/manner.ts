/**
 * consistency/dialogue/manner.ts —— 对白病理（逐章离散命中）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/dialogue/manner.mjs。
 * 七类：EXPOSITION 说明式对白 / MONOLOGUE 独白倾泻 / RUN 独角戏 / FLAT 台词过短 /
 * TAG_MONOTONY 说话动词单调 / UNRESOLVED 说话人分不清 / BANG 感叹号过密。
 * 纪律：离散命中、带原句、单条不定罪；UNRESOLVED 报的是可归属率不是准确率。
 */
import type { AttribQuotation, DialogueStats, DialogueUnit, DialogueTurn, Utterance } from './turns'

const AS_YOU_KNOW =
  /(你也知道|你知道的|正如你所知|正如我所说|我早说过|我早就说过|我说过的|你忘了吗|你忘了|你又不是不知道|众所周知|你也清楚|你很清楚|不用我说你也)/
const DEFINE = /(所谓[^，。！？]{1,10}[，,]?\s*(?:就是|便是|指的是|意思是))/

const VERBS = [
  '冷笑道', '低声道', '轻声道', '沉声道', '厉声道', '淡淡地说',
  '说道', '问道', '答道', '喊道', '叫道', '嚷道', '笑道', '叹道', '应道', '喝道', '吼道',
  '开口', '插话', '接话',
  '说', '道', '问', '答', '喊', '叫', '嚷', '吼', '骂', '哼', '叹', '笑', '喝',
].sort((a, b) => b.length - a.length)
const VERB_RE = new RegExp(VERBS.join('|'), 'g')
const VERB_NORM: Record<string, string> = {
  冷笑道: '笑', 低声道: '说', 轻声道: '说', 沉声道: '说', 厉声道: '说', 淡淡地说: '说',
  说道: '说', 问道: '问', 答道: '答', 喊道: '喊', 叫道: '叫', 嚷道: '嚷', 笑道: '笑',
  叹道: '叹', 应道: '答', 喝道: '喝', 吼道: '吼', 开口: '说', 插话: '说', 接话: '说',
}
const BANG = /[！!]/g

const LEVEL_ORDER: Record<string, number> = { high: 3, watch: 2, note: 1 }
const clip = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n)}…` : s)

function collect<T>(items: T[], cap: number, map: (it: T) => { text: string }): Array<{ text: string }> {
  const out: Array<{ text: string }> = []
  for (const it of items) {
    if (out.length >= cap) break
    out.push(map(it))
  }
  return out
}

export interface MannerHit {
  kind: string
  label: string
  level: 'high' | 'watch' | 'note'
  count: number
  detail: string
  evidence: Array<{ text: string }>
}

/** 单章对白体检。返回 [{kind, label, level, count, detail, evidence}] 按严重度排。 */
export function scanDialogue(
  d: { units: DialogueUnit[]; quotes: AttribQuotation[]; utterances: Utterance[]; turns: DialogueTurn[]; stats: DialogueStats },
  opts: { maxQuoteChars?: number; runLines?: number; flatAvg?: number; maxEvidence?: number } = {}
): MannerHit[] {
  const maxQuoteChars = Number(opts.maxQuoteChars) > 0 ? Number(opts.maxQuoteChars) : 200
  const runLines = Number(opts.runLines) > 0 ? Number(opts.runLines) : 4
  const flatAvg = Number(opts.flatAvg) > 0 ? Number(opts.flatAvg) : 8
  const cap = Number(opts.maxEvidence) > 0 ? Number(opts.maxEvidence) : 3
  const hits: MannerHit[] = []
  const { units, quotes, utterances, turns, stats } = d

  // 说明式对白
  const expo = quotes.filter((q) => AS_YOU_KNOW.test(q.inner))
  const defs = quotes.filter((q) => DEFINE.test(q.inner))
  const expoAll = [...new Set([...expo, ...defs])]
  if (expoAll.length) {
    hits.push({
      kind: 'EXPOSITION',
      label: '说明式对白',
      level: expoAll.length >= 3 ? 'watch' : 'note',
      count: expoAll.length,
      detail: `有 ${expoAll.length} 句台词在互相告知双方都该知道的事（「你也知道」「正如我所说」「所谓…就是」）。设定该由冲突带出来，不该由角色口述。`,
      evidence: collect(expoAll, cap, (q) => ({ text: clip(q.inner, 50) })),
    })
  }

  // 独白倾泻
  const longOnes = utterances.filter((u) => u.chars >= maxQuoteChars)
  const longest = utterances.reduce<Utterance | null>((a, b) => (b.chars > (a?.chars ?? 0) ? b : a), null)
  const share = longest && stats.dialogueChars ? longest.chars / stats.dialogueChars : 0
  if (longest && (longOnes.length || (longest.chars >= 60 && share > 0.35))) {
    hits.push({
      kind: 'MONOLOGUE',
      label: '独白倾泻',
      level: longOnes.length >= 2 || share > 0.5 ? 'watch' : 'note',
      count: Math.max(longOnes.length, 1),
      detail: `最长一条台词 ${longest.chars} 字，占本章台词 ${(share * 100).toFixed(0)}%${longOnes.length ? `；超过 ${maxQuoteChars} 字的有 ${longOnes.length} 条` : ''}。断开来写，中间插对方的反应。`,
      evidence: collect(longOnes.length ? longOnes : [longest], cap, (u) => ({ text: clip(u.inner, 60) })),
    })
  }

  // 独角戏
  const runs = turns.filter((t) => t.speaker && t.lines >= runLines)
  if (runs.length) {
    hits.push({
      kind: 'RUN',
      label: '独角戏',
      level: runs.some((t) => t.lines >= runLines * 2) ? 'watch' : 'note',
      count: runs.length,
      detail: `有 ${runs.length} 段一个人连着说 ≥${runLines} 句没人接（最长 ${Math.max(...runs.map((t) => t.lines))} 句）。`,
      evidence: collect(runs, cap, (t) => ({ text: clip(t.texts[0] ?? '', 50) })),
    })
  }

  // 台词干瘪
  if (stats.utterances >= 20 && stats.avgUtteranceChars < flatAvg) {
    hits.push({
      kind: 'FLAT',
      label: '台词过短',
      level: 'note',
      count: stats.utterances,
      detail: `${stats.utterances} 条台词平均只有 ${stats.avgUtteranceChars.toFixed(1)} 字（阈值 ${flatAvg}）。对话承担不了信息与冲突，只剩应答。`,
      evidence: [],
    })
  }

  // 说话动词单调
  const verbs = new Map<string, number>()
  for (const u of units) {
    if (u.kind !== 'narration') continue
    VERB_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = VERB_RE.exec(u.text)) !== null) {
      const key = VERB_NORM[m[0]] ?? m[0]
      verbs.set(key, (verbs.get(key) ?? 0) + 1)
    }
  }
  const verbTotal = [...verbs.values()].reduce((a, b) => a + b, 0)
  const sayShare = verbTotal ? (verbs.get('说') ?? 0) / verbTotal : 0
  if (verbTotal >= 20 && sayShare >= 0.85) {
    hits.push({
      kind: 'TAG_MONOTONY',
      label: '说话动词单调',
      level: sayShare >= 0.95 ? 'watch' : 'note',
      count: verbs.get('说') ?? 0,
      detail: `${verbTotal} 处说话标签里「说/道」占 ${(sayShare * 100).toFixed(0)}%。换成动作代替标签（「他把碗一推」），比加副词有用。`,
      evidence: [],
    })
  }

  // 可归属率低
  if (stats.quotes >= 10 && stats.resolvedRatio < 0.65) {
    hits.push({
      kind: 'UNRESOLVED',
      label: '说话人分不清',
      level: stats.resolvedRatio < 0.5 ? 'watch' : 'note',
      count: stats.unresolved,
      detail: `${stats.quotes} 条引语里只有 ${stats.resolved} 条能确定说话人（${(stats.resolvedRatio * 100).toFixed(0)}%），${stats.unresolved} 条找不到标签也没有可借的上下文。读者会读不清谁在说话。`,
      evidence: collect(quotes.filter((q) => !q.speaker), cap, (q) => ({ text: clip(q.inner, 50) })),
    })
  }

  // 感叹号轰炸
  let bangs = 0
  for (const u of quotes) {
    BANG.lastIndex = 0
    while (BANG.exec(u.inner) !== null) bangs += 1
  }
  const per100 = stats.dialogueChars ? (bangs * 100) / stats.dialogueChars : 0
  if (bangs >= 10 && per100 >= 6) {
    hits.push({
      kind: 'BANG',
      label: '感叹号过密',
      level: per100 >= 10 ? 'watch' : 'note',
      count: bangs,
      detail: `台词里 ${bangs} 个感叹号，每百字 ${per100.toFixed(1)} 个。情绪靠标点顶，读者会疲劳，也留不出重音的余地。`,
      evidence: [],
    })
  }

  hits.sort((a, b) => (LEVEL_ORDER[b.level] ?? 0) - (LEVEL_ORDER[a.level] ?? 0) || b.count - a.count)
  return hits
}

/** 单章命中的一行摘要。 */
export function formatHit(hit: MannerHit): string {
  const mark = hit.level === 'high' ? '高' : hit.level === 'watch' ? '注' : '记'
  const ev = hit.evidence?.length ? `\u3000例：「${hit.evidence[0].text}」` : ''
  return `[${mark}] ${hit.label} —— ${hit.detail}${ev}`
}
