/**
 * 来源：dsh-novel-suite v0.9.0（MIT，craft/pacing.mjs）的 Studio 适配版；版权与许可见仓库根 NOTICE。
 * craft/pacing.ts —— 网文节拍板校验（只读、确定性、零模型）。
 *
 * 把「卷的节拍」当一张可校验的表：
 *  - 结构：每个节拍必须分到章节（BEAT_NO_CHAPTER）；章必须挂到节拍（CHAPTER_NO_BEAT）；
 *          节拍覆盖的章节从第 1 章起连续（GAP）；末拍之后不能剩无收束章节（NO_FINALE）。
 *  - 曲线：节拍张力（按 purpose/emotionCurve 关键词映射）逐章爬坡 → 峰（NO_PEAK）/
 *          开篇顶格（OPEN_HIGH）/收尾不落（END_NOT_FALL）/连续 3 章不动（FLAT）/
 *          连续多章无爽点兑现（PAYOFF_DROUGHT）。
 *  - 实测：有正文的章用 measureTension（对话占比 0.4 + 冲突词密度 0.35 + 短句比 0.25）
 *          与计划曲线对差（MAE）。
 * 断言与阈值参考 DSH pacing.mjs / AI-Novel-Writing-Assistant 节拍覆盖校验 / plotto-cat Gate 映射。
 */
import type { DatabaseSync } from 'node:sqlite'

export interface PacingCoverage {
  required: number
  continuous: number
  planned: number
  tolerance: number
  min: number
  max: number
}

export interface PacingBeatRow {
  id: number
  title: string
  purpose: string
  emotionCurve: string
  span: { start: number; end: number } | null
  tension: number
  payoff: boolean
  chapters: number
  conflictLevel?: number | null
  rewardLevel?: number | null
  payoffTarget?: string
}

export interface PacingCurvePoint {
  chapter: number
  tension: number
  payoff: boolean
  beats: number[]
}

export interface PacingProblemItem {
  code: string
  level: 'block' | 'warn'
  detail: string
}

export interface PacingRowDiff {
  chapter: number
  planned: number
  actual: number
  delta: number
}

export interface PacingActual {
  rows: PacingRowDiff[]
  mae: number
  worst: PacingRowDiff
  note: string
}

export interface PacingResult {
  ok: true
  novelId: number
  volumeId: number | null
  volumeTitle: string
  acceptance: 'pass' | 'block'
  targetChapters: number
  coverage: PacingCoverage | null
  beats: PacingBeatRow[]
  curve: PacingCurvePoint[]
  peak: number
  avgTension: number
  problems: PacingProblemItem[]
  warnings: Array<{ code: string; detail: string }>
  actual: PacingActual | null
  report: string
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}
function countCjk(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) ?? []).length
}

const T_HIGH = /高潮|决战|爆发|终局|大结局|巅峰|涅槃|逆袭/
const T_MID = /危机|绝境|转折|反转|对撞|揭示|低谷/
const T_EVEN = /冲突|对抗|对决|争执|升级|打脸|交锋|追捕|试炼/
const T_LOW = /铺垫|日常|过渡|蓄势|回忆|伏笔|休整/
const T_PAYOFF = /爽点|打脸|逆袭|升级|获得|揭晓|反转|回收|高潮|胜利|翻盘|突破|碾压/

/** 节拍文本 → 计划张力（0.3–0.9；未命中 0.5）。 */
function tensionFromBeat(text: string): number {
  if (T_HIGH.test(text)) return 0.9
  if (T_MID.test(text)) return 0.8
  if (T_EVEN.test(text)) return 0.7
  if (T_LOW.test(text)) return 0.35
  return 0.5
}
function payoffFromBeat(text: string): boolean {
  return T_PAYOFF.test(text)
}

const CONFLICT_WORDS = ['杀', '恨', '怒', '吼', '骂', '打', '血', '死', '威胁', '质问', '冷笑', '咬牙', '拳', '踹', '滚', '逼', '斥', '嘲', '争', '吵', '战', '攻', '挡', '刺', '劈']

/** 确定性张力代理：对话占比 0.4 + 冲突词密度 0.35 + 短句比 0.25（同 DSH measureTension 口径）。 */
export function measureTension(text: string): number {
  const src = String(text ?? '')
  const chars = Math.max(1, countCjk(src))
  let quoteChars = 0
  const quoteRe = /[“"「『]([^”"」』]{1,400})[”"」』]/g
  let m: RegExpExecArray | null
  while ((m = quoteRe.exec(src)) !== null) quoteChars += countCjk(m[1])
  const sentences = src.split(/[。！？!?…\n]+/).map((s) => s.trim()).filter(Boolean)
  const short = sentences.filter((s) => countCjk(s) > 0 && countCjk(s) <= 12).length
  let conflict = 0
  for (const w of CONFLICT_WORDS) conflict += src.split(w).length - 1
  const d = Math.min(1, quoteChars / chars / 0.5)
  const c = Math.min(1, (conflict / chars) * 100 / 3)
  const s = sentences.length ? Math.min(1, short / sentences.length / 0.6) : 0
  return round3(0.4 * d + 0.35 * c + 0.25 * s)
}

interface BeatDbRow {
  id: number
  title: string
  summary: string
  order_index: number
}

interface ChapterDbRow {
  id: number
  title: string
  content: string
  beat_id: number | null
}

function parseBeatSummary(raw: string): { purpose: string; emotionCurve: string; conflictLevel: number | null; rewardLevel: number | null; payoffTarget: string; conflictInvalid: boolean; rewardInvalid: boolean } {
  try {
    const j = JSON.parse(raw || '{}') as { purpose?: unknown; emotionCurve?: unknown; conflictLevel?: unknown; rewardLevel?: unknown; payoffTarget?: unknown }
    const lvl = (v: unknown): { value: number | null; invalid: boolean } => {
      if (v === undefined || v === null || v === '') return { value: null, invalid: false }
      const n = Number(v)
      return Number.isInteger(n) && n >= 1 && n <= 5 ? { value: n, invalid: false } : { value: null, invalid: true }
    }
    const c = lvl(j.conflictLevel)
    const r = lvl(j.rewardLevel)
    return {
      purpose: String(j.purpose ?? ''), emotionCurve: String(j.emotionCurve ?? ''),
      conflictLevel: c.value, rewardLevel: r.value,
      payoffTarget: String(j.payoffTarget ?? '').slice(0, 100), conflictInvalid: c.invalid, rewardInvalid: r.invalid
    }
  } catch {
    return { purpose: '', emotionCurve: '', conflictLevel: null, rewardLevel: null, payoffTarget: '', conflictInvalid: false, rewardInvalid: false }
  }
}

function buildCurve(beats: PacingBeatRow[], target: number): PacingCurvePoint[] {
  const chapters: PacingCurvePoint[] = Array.from({ length: target }, (_, i) => ({
    chapter: i + 1,
    tension: 0.4,
    payoff: false,
    beats: [],
  }))
  const sorted = [...beats].filter((b) => b.span).sort((a, b) => (a.span!.start - b.span!.start))
  for (const b of sorted) {
    const from = Math.max(1, b.span!.start)
    const to = Math.min(target, b.span!.end)
    const start = chapters[Math.max(0, from - 2)]?.tension ?? 0.4
    const len = Math.max(1, to - from + 1)
    for (let c = from; c <= to; c++) {
      const row = chapters[c - 1]
      if (!row) continue
      const progress = len === 1 ? 1 : (c - from) / (len - 1)
      const ramped = start + (b.tension - start) * progress
      row.tension = Math.max(row.tension, round2(ramped))
      row.payoff = row.payoff || b.payoff
      row.beats.push(b.id)
    }
  }
  return chapters
}

export function planPacingForVolume(
  db: DatabaseSync,
  novelId: number,
  volumeId?: number
): PacingResult | null {
  // 选卷：指定 volumeId 或第一本有章/有节拍的卷
  let vol: { id: number; title: string } | undefined
  if (volumeId !== undefined) {
    vol = db.prepare('SELECT id, title FROM volume WHERE id = ? AND novel_id = ?').get(volumeId, novelId) as
      | { id: number; title: string }
      | undefined
    if (!vol) return null
  } else {
    vol = db
      .prepare('SELECT id, title FROM volume WHERE novel_id = ? ORDER BY order_index, id LIMIT 1')
      .get(novelId) as { id: number; title: string } | undefined
    if (!vol) {
      return {
        ok: true,
        novelId,
        volumeId: null,
        volumeTitle: '',
        acceptance: 'block',
        targetChapters: 0,
        coverage: null,
        beats: [],
        curve: [],
        peak: 0,
        avgTension: 0,
        problems: [{ code: 'NO_VOLUME', level: 'block', detail: '本书还没有卷——先做卷规划再校验节拍板' }],
        warnings: [],
        actual: null,
        report: '节拍板校验：本书还没有卷（NO_VOLUME）',
      }
    }
  }

  const beatRows = db
    .prepare('SELECT id, title, summary, order_index FROM beat WHERE volume_id = ? ORDER BY order_index, id')
    .all(vol.id) as unknown as BeatDbRow[]
  const chapterRows = db
    .prepare('SELECT id, title, content, beat_id FROM chapter WHERE novel_id = ? AND volume_id = ? ORDER BY id')
    .all(novelId, vol.id) as unknown as ChapterDbRow[]
  const target = Math.max(0, chapterRows.length)

  const problems: PacingProblemItem[] = []
  const warnings: Array<{ code: string; detail: string }> = []

  if (beatRows.length === 0) {
    problems.push({ code: 'NO_BEATS', level: 'block', detail: `第「${vol.title || vol.id}」卷没有节拍——先在卷规划里生成节拍板` })
  }

  // 章号（卷内 1 起）/ 每拍 span
  const chapNoByBeat = new Map<number, number[]>()
  chapterRows.forEach((c, i) => {
    if (c.beat_id != null) {
      const arr = chapNoByBeat.get(Number(c.beat_id)) ?? []
      arr.push(i + 1)
      chapNoByBeat.set(Number(c.beat_id), arr)
    }
  })

  const beats: PacingBeatRow[] = beatRows.map((b) => {
    const { purpose, emotionCurve, conflictLevel, rewardLevel, payoffTarget, conflictInvalid, rewardInvalid } = parseBeatSummary(b.summary)
    if (conflictInvalid) warnings.push({ code: 'BEAT_FIELD_INVALID', detail: `节拍「${b.title || '#' + b.id}」conflictLevel 必须为 1–5 整数，已忽略` })
    if (rewardInvalid) warnings.push({ code: 'BEAT_FIELD_INVALID', detail: `节拍「${b.title || '#' + b.id}」rewardLevel 必须为 1–5 整数，已忽略` })
    const text = `${b.title} ${purpose} ${emotionCurve}`
    const nums = chapNoByBeat.get(b.id) ?? []
    const span = nums.length > 0 ? { start: Math.min(...nums), end: Math.max(...nums) } : null
    const baseTension = tensionFromBeat(text)
    const tension = conflictLevel !== null ? Math.max(baseTension, round2(0.35 + conflictLevel * 0.1)) : baseTension
    const payoff = rewardLevel !== null ? (rewardLevel >= 3 || payoffFromBeat(text)) : payoffFromBeat(text)
    return {
      id: b.id,
      title: b.title,
      purpose,
      emotionCurve,
      span,
      tension,
      payoff,
      chapters: nums.length,
      conflictLevel,
      rewardLevel,
      payoffTarget
    }
  })

  const parsed = beats.filter((b) => b.span)
  for (const b of beats) {
    if (b.chapters === 0) {
      problems.push({ code: 'BEAT_NO_CHAPTER', level: 'block', detail: `节拍「${b.title || '#' + b.id}」没有任何章节` })
    }
  }
  const noBeatChapters = chapterRows.map((c, i) => ({ i: i + 1, beat_id: c.beat_id })).filter((x) => x.beat_id == null)
  if (noBeatChapters.length > 0) {
    problems.push({
      code: 'CHAPTER_NO_BEAT',
      level: 'warn',
      detail: `第 ${noBeatChapters.map((x) => x.i).slice(0, 8).join('/')} 章没有挂到节拍${noBeatChapters.length > 8 ? ` 等 ${noBeatChapters.length} 章` : ''}`,
    })
  }

  // 连续覆盖：从第 1 章起，章节都挂到节拍才连续（遇到第一个无节拍章就停）
  let continuous = 0
  for (let i = 0; i < chapterRows.length; i++) {
    if (chapterRows[i].beat_id == null) break
    continuous = i + 1
  }
  const required = parsed.length ? Math.max(...parsed.map((b) => b.span!.end)) : 0
  const planned = parsed.reduce((s, b) => s + (b.span!.end - b.span!.start + 1), 0)
  const tolerance = Math.max(2, Math.ceil(target * 0.08))
  const min = Math.max(1, target - tolerance)
  const max = target + tolerance
  const coverage: PacingCoverage | null = target > 0 ? { required, continuous, planned, tolerance, min, max } : null

  if (target > 0 && parsed.length > 0) {
    if (continuous < target) {
      problems.push({ code: 'GAP', level: 'block', detail: `节拍板从第 1 章起只连续覆盖到第 ${continuous} 章，第 ${continuous + 1} 章起断档` })
    }
    const lastBeat = Math.max(...parsed.map((b) => b.span!.end))
    if (lastBeat < target) {
      warnings.push({ code: 'NO_FINALE', detail: `最后一拍只到第 ${lastBeat} 章，第 ${lastBeat + 1}–${target} 章没有收束安排` })
    }
    if (required < min || required > max) {
      problems.push({ code: 'SPAN_MISMATCH', level: 'warn', detail: `节拍覆盖到第 ${required} 章，卷内 ${target} 章（容许 ${min}–${max}）` })
    }
  }

  const curve = buildCurve(parsed, target)
  const tensions = curve.map((c) => c.tension)
  const peak = tensions.length ? Math.max(...tensions) : 0
  const avgTension = tensions.length ? round2(tensions.reduce((a, b) => a + b, 0) / tensions.length) : 0

  if (parsed.length && peak < 0.7) {
    problems.push({ code: 'NO_PEAK', level: 'block', detail: `全卷最高张力只有 ${peak.toFixed(2)}，缺一个 0.7 以上的高潮节拍` })
  }
  if (tensions.length >= 4 && tensions[0] > 0.8) {
    warnings.push({ code: 'OPEN_HIGH', detail: `第 1 章张力 ${tensions[0].toFixed(2)} 顶格，开场没有日常可打破` })
  }
  if (tensions.length >= 2 && tensions[tensions.length - 1] >= peak * 0.95 && peak > 0) {
    warnings.push({ code: 'END_NOT_FALL', detail: `收尾张力 ${tensions[tensions.length - 1].toFixed(2)} 没有回落（高潮=${peak.toFixed(2)}），读者没有喘息` })
  }
  for (let i = 0; i + 2 < tensions.length; i++) {
    if (Math.abs(tensions[i] - tensions[i + 1]) <= 0.05 && Math.abs(tensions[i + 1] - tensions[i + 2]) <= 0.05) {
      warnings.push({ code: 'FLAT', detail: `第 ${i + 1}–${i + 3} 章张力几乎不动（${tensions[i].toFixed(2)}–${tensions[i + 2].toFixed(2)}）` })
      i += 2
    }
  }
  const maxPayoffGap = 3
  let run = 0
  for (let i = 0; i < curve.length; i++) {
    if (curve[i].payoff) run = 0
    else {
      run += 1
      if (run === maxPayoffGap + 1) {
        warnings.push({ code: 'PAYOFF_DROUGHT', detail: `第 ${i - run + 2}–${i + 1} 章连续 ${run} 章没有爽点兑现` })
      }
    }
  }

  // 实测对差（仅取有正文的章）
  const rowsDiff: PacingRowDiff[] = []
  chapterRows.forEach((c, i) => {
    if (!c.content || !c.content.trim()) return
    const actual = measureTension(c.content)
    const plannedT = curve[i]?.tension ?? 0.4
    rowsDiff.push({ chapter: i + 1, planned: plannedT, actual: round3(actual), delta: round3(actual - plannedT) })
  })
  let actual: PacingActual | null = null
  if (rowsDiff.length > 0) {
    const mae = round3(rowsDiff.reduce((s, r) => s + Math.abs(r.delta), 0) / rowsDiff.length)
    const worst = rowsDiff.reduce((w, r) => (Math.abs(r.delta) > Math.abs(w.delta) ? r : w), rowsDiff[0])
    actual = { rows: rowsDiff, mae, worst, note: mae <= 0.12 ? '曲线贴合' : mae <= 0.25 ? '局部偏离' : '曲线明显走样' }
  }

  const acceptance: 'pass' | 'block' = problems.some((p) => p.level === 'block') ? 'block' : 'pass'

  const lines: string[] = [
    `节拍板校验：${acceptance === 'pass' ? '通过' : `拦截 ${problems.filter((p) => p.level === 'block').length} 个问题`}｜卷「${vol.title || vol.id}」｜${target} 章｜均张力 ${avgTension} 峰值 ${peak}`,
  ]
  if (coverage) {
    lines.push(`跨度：连续覆盖到第 ${coverage.continuous} 章，节拍合计 ${coverage.planned} 章（容许 ${coverage.min}–${coverage.max}）`)
  }
  for (const p of problems) lines.push(`  [${p.level}] ${p.detail}`)
  for (const w of warnings) lines.push(`  ! ${w.detail}`)
  if (curve.length) {
    lines.push('张力曲线：')
    lines.push('  ' + curve.map((c) => `${String(c.chapter).padStart(2)}:${c.tension.toFixed(2)}${c.payoff ? '★' : ''}`).join(' '))
    lines.push('  （★ = 该章有爽点兑现）')
  }
  if (actual) {
    lines.push(`实测对差：MAE ${actual.mae}（${actual.note}）；最偏第 ${actual.worst.chapter} 章 计划${actual.worst.planned} 实测${actual.worst.actual}`)
  }

  return {
    ok: true,
    novelId,
    volumeId: vol.id,
    volumeTitle: vol.title,
    acceptance,
    targetChapters: target,
    coverage,
    beats,
    curve,
    peak,
    avgTension,
    problems,
    warnings,
    actual,
    report: lines.join('\n'),
  }
}
