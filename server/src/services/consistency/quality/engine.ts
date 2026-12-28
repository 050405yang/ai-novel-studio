/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/quality/engine.ts —— 写作台自研质检引擎（零依赖、纯本地、不调模型）。
 *
 * 两个入口：
 *   scanNoAi(text)    → 叙述层「机器味」分项打分（0 最像人，100 最像 AI；不是概率，只用于同书前后对比）
 *   checkQuality(text) → 章节体检（字数/段落/句长/对话比/重复/章末钩子；P1/P2 级）
 * 口径：汉字数 hanCount 仅汉字（与 craft/text 的非空白全字符 charCount 不同，报告不混用）；
 * 命中带 offset 与原文 excerpt；只诊断不改写。
 */

import { checkTextWounds, checkInfoDensity } from './wounds'
import { checkPragmatics } from './pragmatics'
import { checkFillerPatterns } from './fillerPatterns'
import { hookTypeForLegacyKind } from '../../../data/hookTypes'
import { CRISIS_PATTERN, DEADLINE_PATTERN } from '../../../data/openingSignals'

export interface NoAiDim {
  key: string
  label: string
  count: number
  density: number
  points: number
  weight: number
  detail: string
}

export interface NoAiResult {
  score: number
  level: string
  dims: NoAiDim[]
  chars: number
  calibration?: { shortChapter: boolean; shortChapterChars: number; note: string }
}

// 战役三（D169）：评分校准——≤300 字短章样本不足，不得给「轻/清」；字数不足由 checkQuality 必报 P1
export const SHORT_CHAPTER_CHARS = 300
export const NOAI_LEVEL_THRESHOLDS = { heavy: 60, medium: 35, light: 15 } as const

export interface QualityIssue {
  level: 'P1' | 'P2'
  code: string
  message: string
  samples?: string[]
}

export interface QualityResult {
  chars: number
  paragraphs: number
  sentences: number
  avgParagraph: number
  avgSentence: number
  sentenceCv: number
  paragraphCv: number
  dialogueRatio: number
  /** 章末钩子归类（十三式 + 问句/突发/留白；kind='none' 视为钩子弱） */
  hookType: HookResult
  issues: QualityIssue[]
}

export interface QualityRules {
  version: number
  noai: {
    weights: Record<string, number>
    thresholds: { sentenceCvFloor: number; paragraphCvFloor: number }
    simileWords: string[]
    jargonWords: string[]
    summaryPatterns: string[]
    emotionLabels: string[]
    clicheFourChar: string[]
    triplePattern: string
    density: Record<string, number>
    fullCount: Record<string, number>
  }
  quality: {
    minChapterChars: number
    maxChapterChars: number
    maxParagraphChars: number
    maxSentenceChars: number
    minDialogueRatio: number
    maxDialogueRatio: number
    hookWindowChars: number
  }
}

export const DEFAULT_QUALITY_RULES: QualityRules = {
  version: 1,
  noai: {
    weights: {
      simile: 10, triple: 8, parallelClause: 9, jargon: 14, summary: 8, uniformSentence: 10,
      uniformParagraph: 8, adverb: 8, clicheFourChar: 6, repeatPhrase: 8, punctAbuse: 5, emotionLabel: 10,
      duiju: 9, deChain: 7, lift: 8, paraStart: 6, exactNumber: 7, subjectFull: 6
    },
    thresholds: { sentenceCvFloor: 0.42, paragraphCvFloor: 0.38 },
    simileWords: ['像', '仿佛', '如同', '宛如', '好似', '恍若', '犹如', '似一', '像是'],
    jargonWords: [
      '置信度', '阈值', '收敛', '链路', '拓扑', '维度', '参数', '损耗系数', '出图', '依约束', '熵', '算力', '带宽',
      '冗余', '容错', '对齐', '闭环', '赋能', '抓手', '颗粒度', '范式', '耦合', '解耦', '下沉', '打通', '拉通', '归因', '复盘'
    ],
    summaryPatterns: [
      '无一冗余', '没有任何多余', '一切都', '仿佛一切', '这一刻，他明白', '他知道，从今往后', '注定不平凡',
      '命运的齿轮', '新的篇章', '这一切都', '毫无疑问', '总而言之', '综上所述'
    ],
    emotionLabels: [
      '心中五味杂陈', '说不出的滋味', '眼中闪过一丝', '嘴角勾起一抹', '瞳孔骤缩', '倒吸一口凉气', '如遭雷击',
      '后背发凉', '心头一紧', '怒火中烧', '不寒而栗'
    ],
    clicheFourChar: [
      '不由自主', '情不自禁', '无可奈何', '不知所措', '目瞪口呆', '难以置信', '如释重负', '若有所思',
      '意味深长', '不易察觉', '显而易见', '毫无疑问'
    ],
    triplePattern: '([\\u4e00-\\u9fa5]{2,4})、([\\u4e00-\\u9fa5]{2,4})、([\\u4e00-\\u9fa5]{2,4})',
    density: { simile: 2.5, jargon: 0.8, adverb: 12, clicheFourChar: 1.6, duiju: 1.2, deChain: 1.0, exactNumber: 3 },
    fullCount: { triple: 3, parallelClause: 4, summary: 2, emotionLabel: 3, lift: 1, paraStart: 1, subjectFull: 1 }
  },
  quality: {
    minChapterChars: 1800, maxChapterChars: 6000, maxParagraphChars: 260, maxSentenceChars: 60,
    minDialogueRatio: 0.08, maxDialogueRatio: 0.65, hookWindowChars: 220
  }
}

/** 只数汉字（与 craft/text 的 charCount 不同口径）。 */
export function hanCount(text: unknown): number {
  return String(text ?? '').replace(/[^\u4e00-\u9fff]/g, '').length
}

function sentences(text: string): string[] {
  return text.split(/[。！？!?…]+/).map((s) => s.trim()).filter((s) => s.length > 0)
}

function paragraphs(text: string): string[] {
  return text.split(/\n+/).map((s) => s.trim()).filter((s) => s.length > 0)
}

/** 变异系数：标准差 / 均值。越小越「匀」，越匀越像机器排的。 */
function cv(values: number[]): number {
  if (values.length < 2) return 1
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  if (mean === 0) return 1
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
  return Math.sqrt(variance) / mean
}

interface Hit {
  word: string
  offset: number
  excerpt: string
}

function hits(text: string, words: string[]): Hit[] {
  const found: Hit[] = []
  for (const w of words) {
    let from = 0
    for (;;) {
      const at = text.indexOf(w, from)
      if (at < 0) break
      found.push({ word: w, offset: at, excerpt: text.slice(Math.max(0, at - 12), at + w.length + 12) })
      from = at + w.length
      if (found.length > 400) return found
    }
  }
  return found.sort((a, b) => a.offset - b.offset)
}

function ngrams(text: string, n: number): Array<[string, number]> {
  const map = new Map<string, number>()
  const clean = text.replace(/[\s\u3000]+/g, '')
  for (let i = 0; i + n <= clean.length; i++) {
    const g = clean.slice(i, i + n)
    if (!/^[\u4e00-\u9fff]+$/.test(g)) continue
    map.set(g, (map.get(g) ?? 0) + 1)
  }
  return [...map.entries()].filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1])
}

export interface NoAiHit {
  word: string
  offset: number
  excerpt: string
}

export function scanNoAi(text: unknown, rules: QualityRules = DEFAULT_QUALITY_RULES): NoAiResult & { hitList?: NoAiHit[] } {
  const src = String(text ?? '')
  const cfg = rules.noai
  const chars = hanCount(src) || 1
  const per1k = (n: number): number => (n * 1000) / chars
  const dims: NoAiDim[] = []

  const push = (key: string, label: string, count: number, weight: number, detail: string): void => {
    const density = per1k(count)
    const densityCap = cfg.density?.[key]
    const countCap = cfg.fullCount?.[key]
    const raw = densityCap !== undefined
      ? Math.min(1, density / densityCap)
      : countCap !== undefined
        ? Math.min(1, count / countCap)
        : Math.min(1, density)
    const points = Math.round(raw * weight)
    dims.push({ key, label, count, density: Number(density.toFixed(2)), points, weight, detail: detail ?? '' })
  }

  const similes = hits(src, cfg.simileWords)
  push('simile', '比喻密度', similes.length, cfg.weights.simile, similes.slice(0, 5).map((h) => h.word).join('/'))

  const triples = [...src.matchAll(new RegExp(cfg.triplePattern, 'g'))]
  push('triple', '三连排比（顿号）', triples.length, cfg.weights.triple, triples.slice(0, 3).map((m) => m[0]).join(' | '))

  const samePrefix = [...src.matchAll(/([\u4e00-\u9fa5]{2})[^，。！？\n]{0,12}，\1[^，。！？\n]{0,12}，\1[^，。！？\n]{0,12}/g)]
  const shortTriples = [...src.matchAll(/([^，。！？\n]{1,9})，([^，。！？\n]{1,9})，([^，。！？\n]{1,9})[。！？]/g)].filter((m) => {
    const lens = [m[1].length, m[2].length, m[3].length]
    return Math.max(...lens) - Math.min(...lens) <= 2
  })
  const parallel = samePrefix.length + shortTriples.length
  push(
    'parallelClause',
    '逗号排比',
    parallel,
    cfg.weights.parallelClause ?? 8,
    [...samePrefix.slice(0, 2), ...shortTriples.slice(0, 2)].map((m) => m[0].slice(0, 24)).join(' | ')
  )

  const jargon = hits(src, cfg.jargonWords)
  push('jargon', 'AI/术语黑话', jargon.length, cfg.weights.jargon, jargon.slice(0, 6).map((h) => h.word).join('/'))

  const summary = hits(src, cfg.summaryPatterns)
  push('summary', '上帝视角总结腔', summary.length, cfg.weights.summary, summary.slice(0, 4).map((h) => h.word).join('/'))

  const labels = hits(src, cfg.emotionLabels)
  push('emotionLabel', '情绪套话', labels.length, cfg.weights.emotionLabel, labels.slice(0, 5).map((h) => h.word).join('/'))

  const four = hits(src, cfg.clicheFourChar)
  push('clicheFourChar', '四字套语', four.length, cfg.weights.clicheFourChar, four.slice(0, 5).map((h) => h.word).join('/'))

  // 对举/否定-修正（调研报告点名的「不是…而是…」类 AI 味句式；与 flavor 模板族同一批句式）
  const duiju = [...src.matchAll(/不是[^。！？!?\n]{1,24}?[，,]\s*(?:而是|是(?!不))|并非[^。！？!?\n]{1,24}?[，,]\s*而是/g)]
  push('duiju', '对举/否定-修正句式', duiju.length, cfg.weights.duiju, duiju.slice(0, 3).map((m) => m[0].slice(0, 24)).join(' | '))

  // 「的」字长链（一子句 3 个及以上「的」＝长定语堆叠）
  const deChains: string[] = []
  for (const clause of src.split(/[，。！？!?；;…\n]+/)) {
    if (clause.split('的').length - 1 >= 3) deChains.push(clause.trim().slice(0, 30))
  }
  push('deChain', '「的」字长链', deChains.length, cfg.weights.deChain, deChains.slice(0, 3).join(' | '))

  // 章末升华/总结腔（只看最后 160 字：收尾讲道理是读者最先预判并跳过的套路）
  const liftTail = src.slice(-160)
  const liftHit = hits(liftTail, cfg.summaryPatterns).length > 0 ||
    /终于(明白|懂了|知道)|命运的齿轮|新的篇章|真谛|成长的意义|注定(不|会|要)|原来[^。！？\n]{0,20}(意义|道理)/.test(liftTail)
  push('lift', '章末升华/总结', liftHit ? 1 : 0, cfg.weights.lift,
    liftHit ? `章末出现总结/升华腔：${liftTail.slice(-40).replace(/\s+/g, ' ')}` : '')

  // 段首同质（≥6 段时，同一首字开头占 ≥40% → 段落起手一个模子，常见是「他…」「她…」「我…」）
  const starts = paragraphs(src).map((p) => p.replace(/[^\u4e00-\u9fff]/g, '').slice(0, 1)).filter((s) => s.length === 1)
  const startCount = new Map<string, number>()
  for (const s of starts) startCount.set(s, (startCount.get(s) ?? 0) + 1)
  let topStart = ''
  let topN = 0
  for (const [s, n] of startCount) if (n > topN) { topStart = s; topN = n }
  const paraStartHit = starts.length >= 6 && topN / starts.length >= 0.4 ? 1 : 0
  push('paraStart', '段首同质', paraStartHit, cfg.weights.paraStart,
    paraStartHit ? `${topN}/${starts.length} 段以「${topStart}」起头` : '')

  // 精确数字（细节层：体感时间/数字精确度——「等了 47 分钟」这类过度精确破坏体感）
  const exactNums = [...src.matchAll(/[0-9]+(?:\.[0-9]+)?(?:分钟|秒|小时|天|年|岁|个月|步|米|公里|里|斤|两|文钱|块|品|级|成)/g)]
  push('exactNumber', '精确数字（体感失真）', exactNums.length, cfg.weights.exactNumber ?? 7,
    exactNums.slice(0, 4).map((m) => m[0]).join(' / '))

  // 句首主语齐全（细节层：口语感弱——连续以「他/她/我/你…」开句，像书面语补全主语）
  const sentList = sentences(src)
  const subjectSentences = sentList.filter((s) => /^(他们|她们|我们|你们|他|她|我|你|它)/.test(s))
  const subjectRatio = sentList.length ? subjectSentences.length / sentList.length : 0
  const subjectHit = sentList.length >= 8 && subjectRatio >= 0.7 ? 1 : 0
  push('subjectFull', '句首主语齐全（口语感弱）', subjectHit, cfg.weights.subjectFull ?? 6,
    subjectHit ? `${subjectSentences.length}/${sentList.length} 句以人称主语开头` : '')

  const sents = sentences(src)
  const sentCv = cv(sents.map((s) => s.length))
  const uniformSentence = sentCv < cfg.thresholds.sentenceCvFloor ? 1 : 0
  dims.push({
    key: 'uniformSentence', label: '句长过匀', count: uniformSentence,
    density: Number(sentCv.toFixed(2)), points: uniformSentence * cfg.weights.uniformSentence,
    weight: cfg.weights.uniformSentence,
    detail: `句长变异系数 ${sentCv.toFixed(2)}（<${cfg.thresholds.sentenceCvFloor} 判过匀）`
  })

  const paras = paragraphs(src)
  const paraCv = cv(paras.map((p) => p.length))
  const uniformParagraph = paraCv < cfg.thresholds.paragraphCvFloor ? 1 : 0
  dims.push({
    key: 'uniformParagraph', label: '段落过匀', count: uniformParagraph,
    density: Number(paraCv.toFixed(2)), points: uniformParagraph * cfg.weights.uniformParagraph,
    weight: cfg.weights.uniformParagraph,
    detail: `段落长度变异系数 ${paraCv.toFixed(2)}（<${cfg.thresholds.paragraphCvFloor} 判过匀）`
  })

  const adverbs = (src.match(/[很太十分极更稍微略颇]/g) ?? []).length
  push('adverb', '程度副词偏多', adverbs, cfg.weights.adverb, `每千字 ${per1k(adverbs).toFixed(1)} 个`)

  const repeat = ngrams(src, 8).slice(0, 5)
  dims.push({
    key: 'repeatPhrase', label: '整段复读', count: repeat.length, density: repeat.length,
    points: Math.min(cfg.weights.repeatPhrase, repeat.length * 3), weight: cfg.weights.repeatPhrase,
    detail: repeat.map(([g, c]) => `${g}×${c}`).join(' / ') || '无 8 字以上重复片段'
  })

  const dash = (src.match(/——/g) ?? []).length
  const ellipsis = (src.match(/……/g) ?? []).length
  const abuse = dash + ellipsis > Math.max(4, chars / 300) ? 1 : 0
  dims.push({
    key: 'punctAbuse', label: '破折号/省略号滥用', count: dash + ellipsis,
    density: Number(per1k(dash + ellipsis).toFixed(2)), points: abuse * cfg.weights.punctAbuse,
    weight: cfg.weights.punctAbuse, detail: `破折号 ${dash} 处、省略号 ${ellipsis} 处`
  })

  const score = Math.min(100, dims.reduce((a, d) => a + d.points, 0))
  let level = score >= NOAI_LEVEL_THRESHOLDS.heavy ? '重' : score >= NOAI_LEVEL_THRESHOLDS.medium ? '中' : score >= NOAI_LEVEL_THRESHOLDS.light ? '轻' : '清'
  const shortChapter = hanCount(src) <= SHORT_CHAPTER_CHARS
  if (shortChapter && (level === '轻' || level === '清')) level = '中'
  const calibration = {
    shortChapter,
    shortChapterChars: SHORT_CHAPTER_CHARS,
    note: shortChapter ? '≤300 字短章样本不足，最低按「中」提示并需结合字数不足 P1' : '按分项得分阈值：≥60 重 / ≥35 中 / ≥15 轻 / <15 清'
  }
  return { score, level, dims, chars, calibration, hitList: [...similes, ...jargon, ...labels].slice(0, 20) }
}

export type HookKind =
  | 'reveal' | 'identity' | 'vanish' | 'clue' | 'crisis' | 'deadline' | 'threat' | 'dilemma'
  | 'unfinished' | 'subtext' | 'image' | 'echo' | 'question' | 'sudden' | 'blank' | 'none'

export interface HookResult {
  kind: HookKind
  label: string
  /** 命中的原文窗口（尾部 ≤60 字） */
  excerpt: string
  /** 战役七（D176）：钩子类型表归类 + 强度（1-3） */
  hookType: string
  strength: number
  side: 'close'
}

export const HOOK_KIND_LABELS: Record<HookKind, string> = {
  reveal: '突然揭示', identity: '身份反转', vanish: '离奇消失', clue: '神秘物品/线索', crisis: '紧急危机',
  deadline: '时间限制', threat: '承诺/威胁', dilemma: '两难选择', unfinished: '未完成动作', subtext: '言外之意',
  image: '意象钩子', echo: '回声钩子', question: '悬念提问', sudden: '突发/转折', blank: '留白钩子', none: '无钩子'
}

/** 十三式 + 问句/突发/留白（对齐内置技能「章尾钩子十三式」；启发式归类，只做线索）。 */
const HOOK_RULES: Array<{ kind: HookKind; label: string; re: RegExp }> = [
  { kind: 'reveal', label: '突然揭示', re: /竟(然)?是|原来(?!的|那|这|一|就|还|在)|真相|揭晓/ },
  { kind: 'identity', label: '身份反转', re: /摘下[^。！？!?]{0,6}面具|真面目|我才是|真正的身份/ },
  { kind: 'vanish', label: '离奇消失', re: /(?<!看|听)不见了|凭空消失|无影无踪|突然消失/ },
  { kind: 'clue', label: '神秘物品/线索', re: /不该出现|凭空多出|不知何时多了|手里多了|(?:陌生|来历不明|生了锈|带血)[^。！？!?]{0,6}(?:戒指|照片|钥匙|信封)/ },
  { kind: 'crisis', label: '紧急危机', re: CRISIS_PATTERN },
  { kind: 'deadline', label: '时间限制', re: DEADLINE_PATTERN },
  { kind: 'threat', label: '承诺/威胁', re: /你欠|下辈子|不会放过|你(?:给我)?等着|再有下次|发誓|诅咒/ },
  { kind: 'dilemma', label: '两难选择', re: /(选|救|要)[^。！？\n]{0,8}还是|要么/ },
  { kind: 'unfinished', label: '未完成动作', re: /——|话(还)?没说完|话音未落|正要|刚要/ },
  { kind: 'subtext', label: '言外之意', re: /笑着(说|道)|平静地?(说|道)|淡淡地?(说|道)|仿佛在说/ },
  { kind: 'image', label: '意象钩子', re: /(?:灯|雨|雪|月|影|风|火|烟)[^。！？!?，,\n]{0,8}(?:又|仍|再次)(?:亮|灭|落|升|响|燃|浮现)|又亮了一夜/ },
  { kind: 'echo', label: '回声钩子', re: /(那句|那个|那声)[^。！？\n]{0,10}(又|再次|重新)/ },
]
// “要看是谁送来的。”也把答案留到下一章。限制在收尾分句，排除“她要看哪本书”等普通动作。
const HOOK_QUESTION = /[？?][！!？?…。”」』"'\s]*$|(?:^|[，,。！？：“「『\s])(?:那|这)?(?:还)?(?:要看|得看)是(?:谁|哪|什么|怎么)[^，,。！？!?\n]{0,16}[。…」』”"'\s]*$/
const HOOK_SUDDEN = /突然|忽然|猛地|骤然|就在这时|就在此时|(?:响起|传来)[^。！？!?]{0,12}(?:声|警讯|消息)|(?:电话|铃声|门铃|脚步声)(?:竟|却|又)?响(?:了|起)|却(?:听见|看见|发现|有人|传来|多了)/
const HOOK_BLANK_ACTION = /^[^。！？\n]{1,16}[。！？!?]?$/

/** 章尾钩子归类（输入为章末窗口文本；先把空白压成单空格便于归类）。 */
export function classifyHook(text: unknown, windowChars = 220): HookResult {
  const tail = String(text ?? '').slice(-windowChars).replace(/\s+/g, ' ').trim()
  const excerpt = tail.slice(-60)
  const withType = (kind: HookKind, label: string): HookResult => {
    const t = hookTypeForLegacyKind(kind)
    return { kind, label, excerpt, hookType: t.id, strength: t.strength, side: 'close' }
  }
  if (!tail) return withType('none', '无钩子')
  for (const r of HOOK_RULES) {
    if (r.re.test(tail)) return withType(r.kind, r.label)
  }
  if (HOOK_QUESTION.test(tail)) return withType('question', '悬念提问')
  const lastSent = tail.replace(/[。！？!?…”」』"'\s]+$/, '').split(/[。！？!?…]+/).pop()?.trim() ?? ''
  if (HOOK_SUDDEN.test(lastSent)) return withType('sudden', '突发/转折')
  if (lastSent && HOOK_BLANK_ACTION.test(lastSent) && /推开|关上|转身|掐了|放下|收起|捏紧|拿起|(?<!别|要|未|不)开门|回头/.test(lastSent)) {
    return withType('blank', '留白钩子')
  }
  return withType('none', '无钩子')
}

export function checkQuality(text: unknown, rules: QualityRules = DEFAULT_QUALITY_RULES): QualityResult {
  const src = String(text ?? '')
  const cfg = rules.quality
  const chars = hanCount(src)
  const paras = paragraphs(src)
  const sents = sentences(src)
  const issues: QualityIssue[] = []

  const dialogueChars = [...src.matchAll(/[“"「]([^”"」]*)[”"」]/g)].reduce((a, m) => a + hanCount(m[1]), 0)
  const dialogueRatio = chars ? dialogueChars / chars : 0

  if (chars < cfg.minChapterChars) issues.push({ level: 'P1', code: 'chars-low', message: `汉字 ${chars}，低于 ${cfg.minChapterChars}` })
  if (chars > cfg.maxChapterChars) issues.push({ level: 'P1', code: 'chars-high', message: `汉字 ${chars}，高于 ${cfg.maxChapterChars}（先确认是否超了本章字数目标）` })
  if (dialogueRatio < cfg.minDialogueRatio) issues.push({ level: 'P2', code: 'dialogue-low', message: `对话占比 ${(dialogueRatio * 100).toFixed(1)}%，低于 ${(cfg.minDialogueRatio * 100).toFixed(0)}%，可能通篇叙述` })
  if (dialogueRatio > cfg.maxDialogueRatio) issues.push({ level: 'P2', code: 'dialogue-high', message: `对话占比 ${(dialogueRatio * 100).toFixed(1)}%，高于 ${(cfg.maxDialogueRatio * 100).toFixed(0)}%，场景可能空心` })

  const longParas = paras.filter((p) => p.length > cfg.maxParagraphChars)
  if (longParas.length) issues.push({ level: 'P2', code: 'para-long', message: `${longParas.length} 段超过 ${cfg.maxParagraphChars} 字`, samples: longParas.slice(0, 3).map((p) => p.slice(0, 30)) })

  const longSents = sents.filter((s) => s.length > cfg.maxSentenceChars)
  if (longSents.length) issues.push({ level: 'P2', code: 'sentence-long', message: `${longSents.length} 句超过 ${cfg.maxSentenceChars} 字`, samples: longSents.slice(0, 3).map((s) => s.slice(0, 40)) })

  const repeat = ngrams(src, 8).slice(0, 3)
  if (repeat.length) issues.push({ level: 'P1', code: 'repeat', message: `${repeat.length} 处 8 字以上片段重复 ≥3 次`, samples: repeat.map(([g, c]) => `${g}×${c}`) })

  // 文字硬伤（半角标点/引号不成对/省略号/破折号/空格/重复字/连续叹问）＋ 注水与信息密度（低信息段/套式词）
  issues.push(...checkTextWounds(src), ...checkInfoDensity(src), ...checkPragmatics(src), ...checkFillerPatterns(src))
  // 与黄金三章共用同一原文窗口。短段章尾不再只检查最后三段。
  const hookType = classifyHook(src, cfg.hookWindowChars)
  if (hookType.excerpt && hookType.kind === 'none') {
    issues.push({ level: 'P2', code: 'hook-weak', message: `章末 ${cfg.hookWindowChars} 字内未识别到常见钩子，请复核收束意图`, samples: [hookType.excerpt] })
  }

  return {
    chars,
    paragraphs: paras.length,
    sentences: sents.length,
    avgParagraph: paras.length ? Math.round(chars / paras.length) : 0,
    avgSentence: sents.length ? Number((chars / sents.length).toFixed(1)) : 0,
    sentenceCv: Number(cv(sents.map((s) => s.length)).toFixed(2)),
    paragraphCv: Number(cv(paras.map((p) => p.length)).toFixed(2)),
    dialogueRatio: Number(dialogueRatio.toFixed(3)),
    hookType,
    issues
  }
}

export function analyzeQuality(text: unknown, rules: QualityRules = DEFAULT_QUALITY_RULES): { quality: QualityResult; noai: NoAiResult } {
  return { quality: checkQuality(text, rules), noai: scanNoAi(text, rules) }
}

export function summarizeQuality(result: { quality: QualityResult; noai: NoAiResult }): string {
  const { quality: q, noai } = result
  const lines: string[] = []
  lines.push(`字数 ${q.chars}｜段 ${q.paragraphs}｜句 ${q.sentences}｜均段 ${q.avgParagraph} 字｜对话 ${(q.dialogueRatio * 100).toFixed(1)}%`)
  if (q.hookType) lines.push(`章尾钩子：${q.hookType.label}（${q.hookType.kind}）`)
  lines.push(`AI 味 ${noai.score} 分（${noai.level}）`)
  for (const d of noai.dims) if (d.points > 0) lines.push(`  · ${d.label}：${d.points} 分（${d.detail}）`)
  for (const i of q.issues) lines.push(`  [${i.level}] ${i.message}`)
  return lines.join('\n')
}
