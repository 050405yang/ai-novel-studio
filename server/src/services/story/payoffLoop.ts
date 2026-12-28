// 战役七（D176）：爽点循环索引 RH（铺垫→释放→反应→衔接→强度递进），确定性抽取、零模型
// 思路参考 oh-story stage3-plot-rhythm 的爽点循环字段（MIT），关键词与强度规则自写。
import type { DatabaseSync } from 'node:sqlite'

export const PAYOFF_LOOP_DEFAULTS = { maxDrought: 3, setupWindow: 4, reactionWindow: 2, minIntensity: 2 }
const PAYOFF_WORDS = ['打脸', '逆袭', '突破', '获得', '揭晓', '反转', '胜利', '翻盘', '碾压', '升级', '奖励', '震撼', '服气', '认输', '求饶', '跪', '惊呼', '敬畏', '爽', '扬眉吐气', '兑现']
const SETUP_WORDS = ['铺垫', '伏笔', '蓄势', '布局', '准备', '受辱', '压制', '困境', '危机', '低估', '挑衅', '隐忍', '代价', '约定', '计划']
const REACT_WORDS = ['震惊', '惊呼', '不敢', '脸色', '跪', '服', '后悔', '愤怒', '敬畏', '议论', '哗然', '呆住', '沉默', '失声', '倒吸']
const LINK_WORDS = ['下一', '新', '然而', '可是', '但', '线索', '目标', '新的', '另一个', '与此同时', '回到']

export interface PayoffChapterInput {
  chapterId: number
  chapterNo: number
  title: string
  content: string
  summary: string
  beatPurpose: string
  outlineText: string
}
export interface PayoffCycle {
  cycleId: string
  setupChapter: number | null
  payoffChapter: number
  reactChapter: number | null
  linkChapter: number | null
  intensity: number
  gaps: string[]
  evidence: { payoff: string[]; setup: string[]; react: string[]; link: string[] }
}
export interface PayoffLoopIssue { code: 'PAYOFF_DROUGHT' | 'BROKEN_CYCLE' | 'NO_REACT' | 'NO_LINK' | 'INTENSITY_REGRESSION' | 'WEAK_PAYOFF'; detail: string; chapters: number[] }
export interface PayoffLoopResult {
  ok: true
  novelId: number
  config: typeof PAYOFF_LOOP_DEFAULTS
  chapters: Array<{ chapterNo: number; payoff: boolean; setup: boolean; react: boolean; payoffHits: string[]; setupHits: string[]; reactHits: string[] }>
  cycles: PayoffCycle[]
  issues: PayoffLoopIssue[]
  summary: { cycleCount: number; payoffChapters: number; maxDrought: number; intensityTrend: 'rising' | 'flat' | 'falling' | 'insufficient' }
}

function hits(text: string, words: string[]): string[] {
  const out: string[] = []
  for (const w of words) if (text.includes(w)) out.push(w)
  return out
}
function quoteAround(text: string, word: string): string {
  const i = text.indexOf(word)
  if (i < 0) return ''
  return text.slice(Math.max(0, i - 16), i + word.length + 24).replace(/\s+/g, ' ').trim()
}

export function analyzePayoffLoops(novelId: number, chapters: PayoffChapterInput[], config = PAYOFF_LOOP_DEFAULTS): PayoffLoopResult {
  const rows = [...chapters].sort((a, b) => a.chapterNo - b.chapterNo)
  const byNo = new Map(rows.map((r) => [r.chapterNo, r]))
  const annotated = rows.map((r) => {
    const meta = `${r.title} ${r.summary} ${r.beatPurpose} ${r.outlineText}`
    const all = `${meta} ${r.content}`
    const payoffHits = hits(all, PAYOFF_WORDS)
    const setupHits = hits(all, SETUP_WORDS)
    const reactHits = hits(r.content, REACT_WORDS)
    const payoff = payoffHits.length >= 2 || (payoffHits.length >= 1 && /高潮|爽点|打脸|逆袭|兑现|反转|胜利|翻盘|突破|碾压/.test(meta))
    const setup = !payoff && (setupHits.length >= 1 || (r.chapterNo > 1 && setupHits.length === 0 && false))
    const react = !payoff && reactHits.length >= 1
    return { r, payoffHits, setupHits, reactHits, payoff, setup, react }
  })
  const payoffSet = new Set(annotated.filter((a) => a.payoff).map((a) => a.r.chapterNo))
  const cycles: PayoffCycle[] = []
  const issues: PayoffLoopIssue[] = []
  let cycleNo = 0
  for (const a of annotated) {
    if (!a.payoff) continue
    cycleNo += 1
    const no = a.r.chapterNo
    let setup: number | null = null
    for (let d = 1; d <= config.setupWindow; d++) {
      const prev = byNo.get(no - d)
      if (!prev || payoffSet.has(no - d)) continue
      if (annotated.find((x) => x.r.chapterNo === no - d)?.setup) { setup = no - d; break }
    }
    let react: number | null = null
    for (let d = 1; d <= config.reactionWindow; d++) {
      const next = byNo.get(no + d)
      if (!next) break
      const na = annotated.find((x) => x.r.chapterNo === no + d)
      if (na?.react) { react = no + d; break }
    }
    const linkCandidate = byNo.get((react ?? no) + 1)
    const link = linkCandidate && !payoffSet.has(linkCandidate.chapterNo) ? linkCandidate.chapterNo : null
    const intensity = Math.max(1, Math.min(5, 1 + Math.min(3, a.payoffHits.length) + (/高潮|决战|碾压|翻盘|扬眉吐气/.test(a.r.content + a.r.title) ? 1 : 0)))
    const gaps: string[] = []
    if (setup === null) gaps.push('no_setup')
    if (react === null) gaps.push('no_react')
    if (link === null) gaps.push('no_link')
    if (intensity < config.minIntensity) gaps.push('weak_intensity')
    const evidence = {
      payoff: a.payoffHits.slice(0, 3).map((w) => quoteAround(a.r.content || a.r.summary, w)).filter(Boolean),
      setup: setup !== null ? (annotated.find((x) => x.r.chapterNo === setup)?.setupHits.slice(0, 2).map((w) => quoteAround(byNo.get(setup!)?.content ?? '', w)).filter(Boolean) ?? []) : [],
      react: react !== null ? (annotated.find((x) => x.r.chapterNo === react)?.reactHits.slice(0, 2).map((w) => quoteAround(byNo.get(react!)?.content ?? '', w)).filter(Boolean) ?? []) : [],
      link: link !== null ? hits(byNo.get(link)?.content ?? '', LINK_WORDS).slice(0, 2) : []
    }
    cycles.push({ cycleId: `RH-${String(cycleNo).padStart(3, '0')}`, setupChapter: setup, payoffChapter: no, reactChapter: react, linkChapter: link, intensity, gaps, evidence })
    if (setup === null) issues.push({ code: 'BROKEN_CYCLE', detail: `第 ${no} 章爽点前 ${config.setupWindow} 章内找不到铺垫`, chapters: [no] })
    if (react === null) issues.push({ code: 'NO_REACT', detail: `第 ${no} 章爽点后 ${config.reactionWindow} 章内没有人物反应`, chapters: [no] })
    if (link === null) issues.push({ code: 'NO_LINK', detail: `第 ${no} 章爽点后缺少衔接章（可能是末章）`, chapters: [no] })
    if (intensity < config.minIntensity) issues.push({ code: 'WEAK_PAYOFF', detail: `第 ${no} 章爽点强度仅 ${intensity}（<${config.minIntensity}）`, chapters: [no] })
  }
  for (let i = 1; i < cycles.length; i++) {
    if (cycles[i].intensity < cycles[i - 1].intensity) {
      issues.push({ code: 'INTENSITY_REGRESSION', detail: `爽点强度从第 ${cycles[i - 1].payoffChapter} 章的 ${cycles[i - 1].intensity} 降到第 ${cycles[i].payoffChapter} 章的 ${cycles[i].intensity}`, chapters: [cycles[i - 1].payoffChapter, cycles[i].payoffChapter] })
    }
  }
  let maxDrought = 0
  let run = 0
  let droughtStart: number | null = null
  for (const a of annotated) {
    if (a.payoff) { run = 0; droughtStart = null; continue }
    run += 1
    if (droughtStart === null) droughtStart = a.r.chapterNo
    if (run > maxDrought) maxDrought = run
    if (run === config.maxDrought + 1 && droughtStart !== null) {
      issues.push({ code: 'PAYOFF_DROUGHT', detail: `第 ${droughtStart}–${a.r.chapterNo} 章连续 ${run} 章没有爽点释放`, chapters: Array.from({ length: run }, (_, k) => droughtStart! + k) })
    }
  }
  const trend = cycles.length < 2 ? 'insufficient' : cycles[cycles.length - 1].intensity > cycles[0].intensity ? 'rising' : cycles[cycles.length - 1].intensity < cycles[0].intensity ? 'falling' : 'flat'
  return {
    ok: true, novelId, config,
    chapters: annotated.map((a) => ({ chapterNo: a.r.chapterNo, payoff: a.payoff, setup: a.setup, react: a.react, payoffHits: a.payoffHits, setupHits: a.setupHits, reactHits: a.reactHits })),
    cycles, issues,
    summary: { cycleCount: cycles.length, payoffChapters: payoffSet.size, maxDrought, intensityTrend: trend }
  }
}

export function getPayoffLoop(db: DatabaseSync, novelId: number, config = PAYOFF_LOOP_DEFAULTS): PayoffLoopResult {
  const rows = db.prepare(
    `SELECT c.id, c.title, c.content, c.summary, c.beat_id, COALESCE(v.order_index, 999999) AS vol_ord
     FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
     WHERE c.novel_id = ? ORDER BY vol_ord, c.id`
  ).all(novelId) as Array<{ id: number; title: string; content: string; summary: string; beat_id: number | null }>
  const input: PayoffChapterInput[] = rows.map((r, i) => {
    let beatPurpose = ''
    if (r.beat_id != null) {
      const b = db.prepare('SELECT summary FROM beat WHERE id = ?').get(r.beat_id) as { summary?: string } | undefined
      try { beatPurpose = String((JSON.parse(b?.summary ?? '{}') as { purpose?: string }).purpose ?? '') } catch { beatPurpose = '' }
    }
    const o = db.prepare('SELECT locator_json, units_json FROM chapter_outline WHERE chapter_id = ?').get(r.id) as { locator_json?: string; units_json?: string } | undefined
    return {
      chapterId: r.id, chapterNo: i + 1, title: r.title, content: String(r.content ?? ''), summary: String(r.summary ?? ''),
      beatPurpose, outlineText: `${o?.locator_json ?? ''} ${o?.units_json ?? ''}`
    }
  })
  return analyzePayoffLoops(novelId, input, config)
}
