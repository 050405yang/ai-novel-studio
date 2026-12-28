/**
 * 来源：dsh-novel-suite v0.9.0（MIT，craft/deconstruct.mjs）的 Studio 适配版；版权与许可见仓库根 NOTICE。
 * craft/deconstruct.ts —— 拆书：把参考文本拆成「可迁移的骨架 + 可对标的指纹」（确定性、只读、零模型）。
 *
 * 骨架五门（inciting / arena / midpoint / crucible / finale）来自 plotto-cat 的 CONCEPT-FOR-GENERATOR.md
 * （Save the Cat 十五拍压成五段）；场景切分信号：时间词起句 / 地点词起句且上段以对话收尾 / 分隔符行。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  splitSentences, splitParagraphs, extractQuotes, attributeSpeakers,
  charCount, per100, quantile, mean, stdev, topGrams, round, isSeparatorLine, safeSlice,
} from './text'

const TIME_CUES = [
  '翌日', '次日', '第二天', '第三天', '当天夜里', '当晚', '入夜', '夜深', '天亮',
  '黎明', '清晨', '午后', '傍晚', '黄昏', '片刻后', '半晌', '半个时辰后', '一个时辰后',
  '三日后', '数日后', '几日后', '一个月后', '多年后', '与此同时', '同一时刻', '转眼',
]
const PLACE_CUES = [
  '回到', '走进', '推开', '踏进', '抵达', '来到', '前往', '赶回', '折返', '闯进',
  '站在', '坐在', '门口', '院子里', '走廊', '大厅', '街口', '城外', '山下', '屋里',
]
const CONFLICT_WORDS = [
  '不', '别', '凭什么', '滚', '杀', '打', '抢', '夺', '威胁', '逼', '骂', '冷笑',
  '刀', '血', '死', '恨', '怒', '吼', '吼叫', '断然', '拒绝', '撕', '砸', '拦',
]

function topOpenersOf(texts: string[], { min = 1, limit = 3 }: { min?: number; limit?: number } = {}): Array<{ head: string; count: number }> {
  const counts = new Map<string, number>()
  for (const raw of texts) {
    const head = Array.from(String(raw ?? '').trim()).slice(0, 2).join('')
    if (head.length === 2) counts.set(head, (counts.get(head) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, limit)
    .map(([head, count]) => ({ head, count }))
}

export const GATES = [
  { gate: 1, key: 'inciting', label: '触发', note: '打破日常，主角被迫行动', base: 0.55 },
  { gate: 2, key: 'arena', label: '入局', note: '进入对抗场，规则与人脉登场', base: 0.45 },
  { gate: 3, key: 'midpoint', label: '翻转', note: '中点真相/假胜假败，代价变得具体', base: 0.75 },
  { gate: 4, key: 'crucible', label: '至暗', note: '失去退路，被逼到必须改变', base: 0.9 },
  { gate: 5, key: 'finale', label: '收束', note: '用学到的东西完成选择，留下新常态', base: 0.85 },
] as const

function startsWithAny(text: string, cues: string[]): boolean {
  const head = String(text ?? '').trimStart().slice(0, 14)
  return cues.some((c) => head.startsWith(c))
}

export interface SceneTension {
  tension: number
  dialogueRatio: number
  conflictDensity: number
  shortRatio: number
}

export function measureSceneTension(sceneText: string): SceneTension {
  const chars = Math.max(1, charCount(sceneText))
  const quotes = extractQuotes(sceneText)
  const quoteChars = quotes.reduce((s, q) => s + charCount(q.inner), 0)
  const sentences = splitSentences(sceneText)
  const short = sentences.filter((s) => s.chars > 0 && s.chars <= 12).length
  const conflict = CONFLICT_WORDS.reduce((n, w) => n + (sceneText.split(w).length - 1), 0)
  const d = Math.min(1, quoteChars / chars / 0.5)
  const c = Math.min(1, per100(conflict, chars) / 3)
  const s = sentences.length ? Math.min(1, short / sentences.length / 0.6) : 0
  return {
    tension: round(0.4 * d + 0.35 * c + 0.25 * s),
    dialogueRatio: round(quoteChars / chars),
    conflictDensity: round(per100(conflict, chars), 2),
    shortRatio: round(sentences.length ? short / sentences.length : 0),
  }
}

export interface SceneSegment {
  from: number
  to: number
  text: string
  chars: number
  hard: boolean
}

/** 拆一场戏：给整段正文，返回场景数组（三个确定性信号切分，短场只在软边界合并）。 */
export function segmentScenes(text: unknown, { minSceneChars = 180, maxScenes = 40 } = {}): SceneSegment[] {
  const src = String(text ?? '')
  const paras = splitParagraphs(src)
  if (!paras.length) return []

  const groups: Array<{ paras: typeof paras; hard: boolean }> = []
  let current: typeof paras = []
  let nextHard = true
  const close = (hard: boolean): void => {
    if (current.length) groups.push({ paras: current, hard })
    current = []
  }
  for (const p of paras) {
    if (isSeparatorLine(p.text)) {
      close(nextHard)
      nextHard = true
      continue
    }
    if (current.length > 0) {
      if (startsWithAny(p.text, TIME_CUES)) {
        close(nextHard)
        nextHard = true
      } else {
        const prevEndsWithQuote = /[」』”]\s*$/.test(current[current.length - 1].text.trim())
        if (prevEndsWithQuote && startsWithAny(p.text, PLACE_CUES)) {
          close(nextHard)
          nextHard = false
        }
      }
    }
    current.push(p)
  }
  close(nextHard)

  const merged: SceneSegment[] = []
  for (const g of groups) {
    const body = g.paras.map((p) => p.text).join('\n')
    const chars = charCount(body)
    if (!body.trim()) continue
    const last = merged[merged.length - 1]
    if (last && !g.hard && chars < minSceneChars) {
      last.text += '\n' + body
      last.chars += chars
      last.to = g.paras[g.paras.length - 1].to
    } else {
      merged.push({ from: g.paras[0].from, to: g.paras[g.paras.length - 1].to, text: body, chars, hard: g.hard })
    }
  }
  if (merged.length > maxScenes) {
    const head = merged.slice(0, Math.ceil(maxScenes / 2))
    const tail = merged.slice(-Math.floor(maxScenes / 2))
    return [...head, ...tail]
  }
  return merged
}

export interface BeatGate {
  gate: number
  key: string
  label: string
  note: string
  sceneIndex: number
  pct: number
  tension: number
  baseline: number
  gap: number
}

/** 把场景序列映射到五门（单调不倒序）。 */
export function mapBeats(sceneTensions: number[]): BeatGate[] {
  const n = sceneTensions.length
  if (!n) return []
  const pick = (idx: number, gate: number): { g: (typeof GATES)[number]; sceneIndex: number } => ({
    g: GATES[gate - 1],
    sceneIndex: Math.max(0, Math.min(n - 1, idx)),
  })
  const peak = sceneTensions.reduce((best, t, i) => (t > sceneTensions[best] ? i : best), 0)
  let turn = Math.max(0, Math.floor(peak / 2))
  let bestShift = -1
  for (let i = 1; i <= peak; i++) {
    const shift = Math.abs(sceneTensions[i] - sceneTensions[i - 1])
    if (shift > bestShift) {
      bestShift = shift
      turn = i
    }
  }
  const raw = [
    pick(0, 1),
    pick(Math.max(1, Math.floor(turn / 2)) || 1, 2),
    pick(turn, 3),
    pick(peak, 4),
    pick(n - 1, 5),
  ]
  let cursor = 0
  const beats: BeatGate[] = []
  for (const b of raw) {
    const idx = Math.max(cursor, Math.min(n - 1, b.sceneIndex))
    cursor = idx
    beats.push({
      gate: b.g.gate, key: b.g.key, label: b.g.label, note: b.g.note,
      sceneIndex: idx,
      pct: round(idx / Math.max(1, n - 1)),
      tension: sceneTensions[idx],
      baseline: b.g.base,
      gap: round(sceneTensions[idx] - b.g.base, 2),
    })
  }
  return beats
}

export interface CastRow {
  name: string
  lines: number
  chars: number
  avgChars: number
  maxChars: number
  questionRatio: number
  samples: string[]
  topOpeners: Array<{ head: string; count: number }>
}

function buildCast(
  text: string,
  quotes: ReturnType<typeof extractQuotes>,
  { minLines = 2, limit = 12 } = {}
): { cast: CastRow[]; dialogueLines: number; unresolvedLines: number; resolvedRatio: number } {
  const attributed = attributeSpeakers(text, quotes)
  const byName = new Map<string, typeof attributed>()
  for (const q of attributed) {
    if (!q.speaker) continue
    const list = byName.get(q.speaker) ?? []
    list.push(q)
    byName.set(q.speaker, list)
  }
  const rows: CastRow[] = [...byName.entries()]
    .filter(([, list]) => list.length >= minLines)
    .map(([name, list]) => {
      const lens = list.map((q) => charCount(q.inner))
      return {
        name,
        lines: list.length,
        chars: lens.reduce((a, b) => a + b, 0),
        avgChars: round(mean(lens), 1),
        maxChars: Math.max(...lens),
        questionRatio: round(list.filter((q) => /[？?]/.test(q.inner)).length / list.length),
        samples: list.slice(0, 3).map((q) => Array.from(q.inner.trim()).slice(0, 28).join('')),
        topOpeners: topOpenersOf(list.map((q) => q.inner), { limit: 3 }),
      }
    })
    .sort((a, b) => b.lines - a.lines || (a.name < b.name ? -1 : 1))
  const unresolved = attributed.filter((q) => !q.speaker).length
  return {
    cast: rows.slice(0, limit),
    dialogueLines: attributed.length,
    unresolvedLines: unresolved,
    resolvedRatio: attributed.length ? round(1 - unresolved / attributed.length) : 0,
  }
}

export interface StyleFingerprint {
  chars: number
  sentences: number
  paragraphs: number
  sentenceAvg: number
  sentenceP50: number
  sentenceP90: number
  sentenceSd: number
  dialogueRatio: number
  quoteAvgChars: number
  paragraphAvg: number
  punct: Record<string, number>
  fourCharDensity: number
  simileDensity: number
  topOpeners: Array<{ head: string; count: number }>
  topGrams: Array<{ gram: string; count: number }>
}

function styleFingerprint(text: string): StyleFingerprint {
  const src = String(text ?? '')
  const chars = charCount(src)
  const sentences = splitSentences(src).filter((s) => s.chars > 0)
  const paras = splitParagraphs(src)
  const lens = sentences.map((s) => s.chars)
  const quotes = extractQuotes(src)
  const quoteChars = quotes.reduce((s, q) => s + charCount(q.inner), 0)
  const punct = (re: RegExp): number => round(per100((src.match(re) ?? []).length, chars), 2)
  return {
    chars,
    sentences: sentences.length,
    paragraphs: paras.length,
    sentenceAvg: round(mean(lens), 1),
    sentenceP50: round(quantile(lens, 0.5), 1),
    sentenceP90: round(quantile(lens, 0.9), 1),
    sentenceSd: round(stdev(lens), 1),
    dialogueRatio: round(quoteChars / Math.max(1, chars)),
    quoteAvgChars: quotes.length ? round(quoteChars / quotes.length, 1) : 0,
    paragraphAvg: round(chars / Math.max(1, paras.length), 1),
    punct: {
      comma: punct(/[，,]/g), period: punct(/[。]/g), question: punct(/[？?]/g),
      exclaim: punct(/[！!]/g), ellipsis: punct(/[…]{1,}|\.{3,}/g), dash: punct(/[—-]{1,2}/g),
    },
    fourCharDensity: punct(/[\u3400-\u4dbf\u4e00-\u9fff]{4}(?=[，。、；！？])/g),
    simileDensity: punct(/(?:像|如同|仿佛|似的|宛如|犹如)/g),
    topOpeners: topOpenersOf(sentences.map((s) => s.text), { min: 2, limit: 6 }),
    topGrams: topGrams(src, { n: 3, limit: 8, min: 3 }),
  }
}

export interface SceneMeasured {
  index: number
  chars: number
  tension: number
  dialogueRatio: number
  conflictDensity: number
  shortRatio: number
  cast: string[]
  first: string
}

export interface DeconstructResult {
  ok: boolean
  chars: number
  sentences?: number
  paragraphs?: number
  scenes: SceneMeasured[]
  beats: BeatGate[]
  cast: CastRow[]
  castMeta?: { dialogueLines: number; unresolvedLines: number; resolvedRatio: number }
  characters?: DeepCharacter[]
  relationships?: DeepRelationship[]
  style: StyleFingerprint
  avgTension?: number
  notes: string[]
  reason?: string
}

export interface DeepCharacter {
  name: string
  lines: number
  linesShare: number
  mentions: number
  scenes: number[]
  firstScene: number | null
  lastScene: number | null
  avgChars: number
  questionRatio: number
  topOpeners: Array<{ head: string; count: number }>
}

export interface DeepRelationship {
  a: string
  b: string
  coScenes: number
  dialogueSwaps: number
  firstScene: number | null
  lastScene: number | null
  strength: number
}

export function deconstructText(text: unknown, options: { minSceneChars?: number; maxScenes?: number; minLines?: number; limit?: number } = {}): DeconstructResult {
  const src = String(text ?? '')
  const chars = charCount(src)
  if (chars < 200) {
    return { ok: false, chars, reason: '样本太短（<200 字），拆不出结构', scenes: [], beats: [], cast: [], style: styleFingerprint(src), notes: [] }
  }
  const scenes = segmentScenes(src, options)
  const measured: SceneMeasured[] = scenes.map((s, i) => {
    const t = measureSceneTension(s.text)
    const q = extractQuotes(s.text)
    const speakers = [...new Set(attributeSpeakers(s.text, q).map((x) => x.speaker).filter(Boolean))] as string[]
    return {
      index: i + 1,
      chars: s.chars,
      ...t,
      cast: speakers,
      first: Array.from(s.text.replace(/\s+/gu, '')).slice(0, 18).join(''),
    }
  })
  const beats = mapBeats(measured.map((m) => m.tension))
  const cast = buildCast(src, extractQuotes(src), options)
  const style = styleFingerprint(src)
  const names = cast.cast.map((c) => c.name)
  const linesTotal = cast.cast.reduce((a, c) => a + c.lines, 0) || 1
  const characters: DeepCharacter[] = cast.cast.map((c) => {
    const scenesHit: number[] = []
    for (let i = 0; i < scenes.length; i++) if (scenes[i].text.includes(c.name)) scenesHit.push(i + 1)
    return {
      name: c.name,
      lines: c.lines,
      linesShare: round(c.lines / linesTotal),
      mentions: src.split(c.name).length - 1,
      scenes: scenesHit,
      firstScene: scenesHit[0] ?? null,
      lastScene: scenesHit[scenesHit.length - 1] ?? null,
      avgChars: c.avgChars,
      questionRatio: c.questionRatio,
      topOpeners: c.topOpeners,
    }
  })
  const relMap = new Map<string, DeepRelationship>()
  for (let si = 0; si < scenes.length; si++) {
    const sceneText = scenes[si].text
    const present = names.filter((n) => sceneText.includes(n))
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const [a, b] = present[i] < present[j] ? [present[i], present[j]] : [present[j], present[i]]
        const key = `${a}\u001f${b}`
        const cur = relMap.get(key) ?? { a, b, coScenes: 0, dialogueSwaps: 0, firstScene: null, lastScene: null, strength: 0 }
        cur.coScenes += 1
        cur.firstScene = cur.firstScene ?? si + 1
        cur.lastScene = si + 1
        relMap.set(key, cur)
      }
    }
    let prevSpeaker: string | null = null
    for (const u of attributeSpeakers(sceneText, extractQuotes(sceneText))) {
      if (u.speaker && prevSpeaker && u.speaker !== prevSpeaker) {
        const [a, b] = prevSpeaker < u.speaker ? [prevSpeaker, u.speaker] : [u.speaker, prevSpeaker]
        const key = `${a}\u001f${b}`
        const cur = relMap.get(key) ?? { a, b, coScenes: 0, dialogueSwaps: 0, firstScene: null, lastScene: null, strength: 0 }
        cur.dialogueSwaps += 1
        cur.firstScene = cur.firstScene ?? si + 1
        cur.lastScene = si + 1
        relMap.set(key, cur)
      }
      prevSpeaker = u.speaker ?? prevSpeaker
    }
  }
  const relationships: DeepRelationship[] = [...relMap.values()]
    .map((r) => ({ ...r, strength: round(r.coScenes + r.dialogueSwaps * 0.5, 2) }))
    .sort((x, y) => y.strength - x.strength || (x.a < y.a ? -1 : 1))
    .slice(0, 30)
  const notes: string[] = []
  if (measured.length < 5) notes.push(`只切出 ${measured.length} 场：场景少于 5 时五门会挤在同一场，骨架可信度低`)
  if (cast.resolvedRatio < 0.6) notes.push(`对话归属率 ${(cast.resolvedRatio * 100).toFixed(0)}%：大量「无名台词」，台词指纹只覆盖有名部分`)
  const avgTension = round(mean(measured.map((m) => m.tension)))
  if (avgTension < 0.3) notes.push(`平均张力 ${avgTension}：偏松，考虑看是不是对话太少或缺冲突词`)
  return {
    ok: true,
    chars,
    sentences: style.sentences,
    paragraphs: style.paragraphs,
    scenes: measured,
    beats,
    cast: cast.cast,
    castMeta: { dialogueLines: cast.dialogueLines, unresolvedLines: cast.unresolvedLines, resolvedRatio: cast.resolvedRatio },
    characters,
    relationships,
    style,
    avgTension,
    notes,
  }
}

/** 报告文本（前 ~40 行）。 */
export function summarizeDeconstruction(d: DeconstructResult): string {
  if (!d.ok) return `拆书失败：${d.reason ?? '未知原因'}（${d.chars} 字）`
  const lines: string[] = [
    `拆书：${d.chars} 字 / ${d.paragraphs ?? 0} 段 / ${d.sentences ?? 0} 句 → ${d.scenes.length} 场，平均张力 ${d.avgTension ?? 0}`,
    '',
    '场景曲线：',
    ...d.scenes.map((s) => `  ${String(s.index).padStart(2)}. 张力${s.tension.toFixed(2)} 对话${(s.dialogueRatio * 100).toFixed(0)}% 冲突${s.conflictDensity} 字${s.chars} ｜${s.first}`),
    '',
    '五门骨架（可作为新书的节拍板）：',
    ...d.beats.map((b) => `  门${b.gate} ${b.label} @第${b.sceneIndex + 1}场（${(b.pct * 100).toFixed(0)}%）张力${b.tension.toFixed(2)}（基线${b.baseline}，${b.gap >= 0 ? '+' : ''}${b.gap}）— ${b.note}`),
    '',
    `台词指纹（归属率 ${((d.castMeta?.resolvedRatio ?? 0) * 100).toFixed(0)}%，未归属 ${d.castMeta?.unresolvedLines ?? 0} 句）：`,
    ...d.cast.map((c) => `  ${c.name}：${c.lines} 句 / 均 ${c.avgChars} 字 / 最长 ${c.maxChars}${c.topOpeners.length ? ` / 口头禅「${c.topOpeners.map((o) => o.head).join('、')}」` : ''}`),
    '',
    `文风：句均 ${d.style.sentenceAvg} 字（p50 ${d.style.sentenceP50} / p90 ${d.style.sentenceP90} / σ${d.style.sentenceSd}）｜对话占 ${(d.style.dialogueRatio * 100).toFixed(1)}%（均 ${d.style.quoteAvgChars} 字）｜段均 ${d.style.paragraphAvg} 字`,
    `标点密度（每百字）：逗 ${d.style.punct.comma} 句 ${d.style.punct.period} 问 ${d.style.punct.question} 叹 ${d.style.punct.exclaim} 省略 ${d.style.punct.ellipsis} 破折 ${d.style.punct.dash}｜四字格 ${d.style.fourCharDensity}｜比喻 ${d.style.simileDensity}`,
  ]
  if (d.style.topOpeners.length) lines.push(`高频句首：${d.style.topOpeners.map((o) => `「${o.head}」×${o.count}`).join(' ')}`)
  if (d.characters?.length) lines.push(...d.characters.slice(0, 8).map((c) => `  人物档案 ${c.name}：台词 ${c.lines}（${(c.linesShare * 100).toFixed(0)}%）提及 ${c.mentions} 场次 ${c.scenes.join('/') || '—'}`))
  if (d.relationships?.length) lines.push(...d.relationships.slice(0, 8).map((r) => `  关系 ${r.a}×${r.b}：共场 ${r.coScenes} / 轮换 ${r.dialogueSwaps} / 强度 ${r.strength}`))

  if (d.style.topGrams.length) lines.push(`复读 3-gram：${d.style.topGrams.map((g) => `「${g.gram}」×${g.count}`).join(' ')}`)
  for (const n of d.notes) lines.push(`注：${n}`)
  return lines.join('\n')
}

/** Studio 入口：从数据库读某章或全书正文做确定性拆书（只读）。 */
export function deconstructNovel(
  db: DatabaseSync,
  novelId: number,
  options: { chapter?: number; minSceneChars?: number; maxScenes?: number } = {}
): DeconstructResult & { novelId: number; chapter: number | null; report: string } {
  let rows: Array<{ title: string; content: string }> = []
  try {
    rows = db
      .prepare(
        `SELECT c.title AS title, c.content AS content FROM chapter c
         LEFT JOIN volume v ON v.id = c.volume_id
         WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 0), c.id`
      )
      .all(novelId) as unknown as Array<{ title: string; content: string }>
  } catch {
    rows = []
  }
  let text: string
  let chapter: number | null = null
  if (options.chapter !== undefined) {
    const idx = options.chapter - 1
    if (idx < 0 || idx >= rows.length) {
      const r: DeconstructResult = { ok: false, chars: 0, reason: `第 ${options.chapter} 章不存在`, scenes: [], beats: [], cast: [], style: styleFingerprint(''), notes: [] }
      return { ...r, novelId, chapter: options.chapter, report: summarizeDeconstruction(r) }
    }
    chapter = options.chapter
    text = rows[idx].content ?? ''
  } else {
    text = rows.map((r, i) => `# ${r.title || `第${i + 1}章`}\n${r.content ?? ''}`).join('\n\n')
  }
  const result = deconstructText(text, options)
  return { ...result, novelId, chapter, report: summarizeDeconstruction(result) }
}

export { safeSlice }
