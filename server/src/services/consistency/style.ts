/**
 * consistency/style.ts —— 文风域组合层：基线校准 → 偏离 → 合取升级 → 报告。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/style/analyze.mjs。
 * 两条铁律：跟自己比不跟群体比；合取判据（≥2 族同时越界才升级），单指标永不定罪。
 * 不输出分数、不排 AI 概率。
 */
import { DIMENSIONS, MIN_HALF, fingerprint, mergeFingerprints, type FingerprintResult, type FingerprintValues, type MergedFingerprint } from './style/metrics'
import { FAMILIES, familySummary, scanChapter, type FlavorHit, type FlavorOptions, type FlavorScanResult } from './style/flavor'
import { crossChapterDevices, type DevicesResult } from './style/devices'

/** 与 craft/text.mjs 同口径的 round（非有限数归 0）。 */
function round(v: number, d = 3): number {
  const p = 10 ** d
  return Math.round((Number(v) || 0) * p) / p
}

/** 与 craft/text.mjs 同口径的 quantile（线性插值）。 */
function quantile(values: number[], q: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

const DIM_FAMILY: Record<string, string> = {
  sentenceMean: 'rhythm', sentenceCv: 'rhythm', paragraphMean: 'rhythm', paragraphCv: 'rhythm',
  dialogueRatio: 'rhythm', shortRatio: 'rhythm', longRatio: 'rhythm',
  abstractPer1k: 'density', explanationPer1k: 'density', functionWordRatio: 'density',
  nominalizationPer1k: 'density', passivePer1k: 'density', connectiveChainRatio: 'density',
  dashPer1k: 'density', ellipsisPer1k: 'density',
  questionPer1k: 'lexicon', exclaimPer1k: 'lexicon',
  mattr: 'lexicon', topOpenerShare: 'lexicon', topTrigramShare: 'lexicon',
}
const DIM_LABEL = new Map<string, string>(DIMENSIONS)

function bandFor(key: string, series: number[]): [number, number] | null {
  const values = series.filter((v) => Number.isFinite(v))
  if (!values.length) return null
  const center = values.reduce((a, v) => a + v, 0) / values.length
  const half = Math.max(
    (quantile(values, 0.9) - quantile(values, 0.1)) / 2,
    Math.abs(center) * 0.15,
    MIN_HALF[key] ?? 0.01,
  )
  return [round(Math.max(0, center - half), 4), round(center + half, 4)]
}

export interface Baseline {
  values: FingerprintValues
  bands: Record<string, { band: [number, number]; n: number }>
  samples: number
  provisional: boolean
}

/** 从多章指纹建基线（样本 <3 章时区间放宽 1.5 倍并标 provisional）。 */
export function buildBaseline(fingerprints: FingerprintResult[]): Baseline | null {
  const list = (Array.isArray(fingerprints) ? fingerprints : []).filter((x) => x?.values)
  if (!list.length) return null
  const keys = Object.keys(list[0].values)
  const values: FingerprintValues = {}
  const bands: Record<string, { band: [number, number]; n: number }> = {}
  for (const key of keys) {
    const series = list.map((x) => Number(x.values[key])).filter((v) => Number.isFinite(v))
    if (!series.length) continue
    const center = round(series.reduce((a, v) => a + v, 0) / series.length, 4)
    let band = bandFor(key, series)
    if (!band) continue
    if (series.length < 3) {
      const widen = (v: number, c: number): number => round(c + (v - c) * 1.5, 4)
      band = [round(Math.max(0, widen(band[0], center)), 4), widen(band[1], center)]
    }
    values[key] = center
    bands[key] = { band, n: series.length }
  }
  return { values, bands, samples: list.length, provisional: list.length < 3 }
}

export interface ComparedDimension {
  key: string
  label: string
  value: number | null
  baseline?: number
  band: [number, number] | null
  status: 'close' | 'deviate' | 'unknown'
  direction: 'below' | 'above' | 'in' | null
  family?: string
  distance?: number
}

export interface Compared {
  dimensions: ComparedDimension[]
  summary: { close: number; deviate: number; unknown: number }
}

/** 逐维比对。只判 close / deviate，不判好坏。 */
export function compare(current: MergedFingerprint | null, baseline: Baseline | null): Compared {
  const dims: ComparedDimension[] = []
  const summary = { close: 0, deviate: 0, unknown: 0 }
  for (const [key] of DIMENSIONS) {
    const value = Number(current?.values?.[key])
    const band = baseline?.bands?.[key]?.band
    if (!Number.isFinite(value) || !Array.isArray(band)) {
      dims.push({ key, label: DIM_LABEL.get(key) ?? key, value: Number.isFinite(value) ? value : null, band: null, status: 'unknown', direction: null })
      summary.unknown += 1
      continue
    }
    const [low, high] = band
    const direction = value < low ? 'below' : value > high ? 'above' : 'in'
    const status = direction === 'in' ? 'close' : 'deviate'
    summary[status] += 1
    dims.push({
      key,
      label: DIM_LABEL.get(key) ?? key,
      value,
      baseline: baseline!.values?.[key] ?? round((low + high) / 2, 4),
      band,
      status,
      direction,
      family: DIM_FAMILY[key] ?? 'density',
      distance: direction === 'in' ? 0 : round((direction === 'below' ? low - value : value - high) / ((high - low) / 2 || 1), 2),
    })
  }
  return { dimensions: dims, summary }
}

export interface FamilyVerdict {
  family: string
  label: string
  signals: string[]
  verdict: 'over' | 'note'
}

export interface ConjunctResult {
  families: FamilyVerdict[]
  over: FamilyVerdict[]
  level: string
}

/** 合取升级：族内 ≥2 条信号才认为该族越界。 */
export function conjunct(
  dimensions: ComparedDimension[],
  families: Record<string, { count?: number; hits?: number; chapters?: number; items?: string[] }>,
  extras: { midRatioDeviated?: boolean; midRatio?: number; deviceFlagged?: number } = {}
): ConjunctResult {
  const byFamily: Record<string, FamilyVerdict> = {}
  const touch = (fam: string): FamilyVerdict =>
    (byFamily[fam] ?? (byFamily[fam] = { family: fam, label: FAMILIES[fam] ?? fam, signals: [], verdict: 'in' as unknown as 'over' | 'note' }))

  for (const d of dimensions) {
    if (d.status !== 'deviate') continue
    const fam = touch(d.family ?? 'density')
    fam.signals.push(`${d.label} ${d.value}（区间 ${d.band![0]}–${d.band![1]}，${d.direction === 'above' ? '偏高' : '偏低'} ${d.distance} 个半宽）`)
  }
  for (const [key, v] of Object.entries(families ?? {})) {
    if (!v?.count) continue
    const fam = touch(key)
    fam.signals.push(`${v.hits ?? v.count} 处命中（分布在 ${v.chapters ?? v.count} 章）：${(v.items ?? []).slice(0, 3).join('；')}`)
  }
  if (extras.midRatioDeviated) {
    touch('rhythm').signals.push(`3-4 句段占比偏离常态（${extras.midRatio}）`)
  }
  if (extras.deviceFlagged) {
    touch('device').signals.push(`${extras.deviceFlagged} 个收尾片段在 ≥5 章里重复出现`)
  }

  const out: FamilyVerdict[] = []
  for (const fam of Object.values(byFamily)) {
    fam.verdict = fam.signals.length >= 2 ? 'over' : 'note'
    out.push(fam)
  }
  const over = out.filter((f) => f.verdict === 'over')
  const level = over.length >= 3 ? 'high' : over.length === 2 ? 'watch' : over.length === 1 ? 'note'
    : out.length ? 'single' : 'clean'
  return { families: out.sort((a, b) => Number(b.verdict === 'over') - Number(a.verdict === 'over')), over, level }
}

const LEVEL_TEXT: Record<string, string> = {
  high: '有多处互不相关的信号同时偏离你这部书的常态——建议整章回看，重点看下面列出的证据句。',
  watch: '有两族信号同时偏离常态，值得读一遍命中的句子再决定改不改。',
  note: '只有一族信号偏离，多半是这一章本来就该这样写（打斗/抒情章节的节奏必然不同段）。',
  single: '只有一条孤立的信号，没有成族——按合取判据，这不足以说明问题，但证据仍然列出来给你自己看。',
  clean: '没有测到任何偏离信号。这不是「好」的证明，只说明没测到异常。',
}

export interface StyleChapterInput {
  number?: number
  title?: string
  text?: string
}

export interface StyleArgs {
  chapters?: StyleChapterInput[]
  characters?: Array<string | { name?: string }>
  baseline?: Baseline
  mode?: string
  syncChapters?: number
  minSync?: number
  midRatioTolerance?: number
  maxReport?: number
  deviceWarn?: number
  deviceFlag?: number
  deChainMin?: number
  skeletonMin?: number
  runMin?: number
  lowinfoRate?: number
}

export interface StyleResult {
  ok: boolean
  level: string
  verdict?: ConjunctResult
  fingerprint?: MergedFingerprint
  baseline?: Baseline
  compared?: Compared
  chapters?: Array<{ number: number; title: string; stats: FlavorScanResult['stats']; hits: FlavorHit[] }>
  devices?: DevicesResult
  report: string
  json?: unknown
}

/** 主入口。 */
export function analyzeStyle(args: StyleArgs = {}): StyleResult {
  const chapters = (Array.isArray(args.chapters) ? args.chapters : [])
    .filter((c) => c && typeof c.text === 'string')
    .map((c, i) => ({ number: Number(c.number) || i + 1, title: c.title ?? '', text: c.text as string }))
  const mode = typeof args.mode === 'string' ? args.mode : 'all'
  const maxReport = Math.max(1, Number(args.maxReport ?? 40))
  const minSync = Math.max(1, Number(args.minSync ?? 3))
  const chars = chapters.reduce((a, c) => a + c.text.length, 0)

  if (!chapters.length) return { ok: false, level: 'unknown', report: '没有可用章节（chapters 为空或没有 text）。' }

  // 1. 指纹
  const perChapter: Array<{ number: number; title: string } & FingerprintResult> = chapters.map((c) => ({ number: c.number, title: c.title, ...fingerprint(c.text) }))
  const whole = mergeFingerprints(perChapter)
  const needFingerprint = mode === 'fingerprint' || mode === 'all' || mode === 'calibrate'

  // 2. 基线
  let baseline: Baseline | null
  let baselineNote: string
  if (args.baseline && args.baseline.bands) {
    baseline = args.baseline
    baselineNote = `外部基线（${baseline.samples ?? '?'} 个样本${baseline.provisional ? '，样本不足已放宽' : ''}）`
  } else {
    const syncN = Math.min(perChapter.length, Math.max(minSync, Number(args.syncChapters ?? perChapter.length)))
    baseline = buildBaseline(perChapter.slice(0, syncN))
    baselineNote = `本书前 ${syncN} 章自校准${baseline?.provisional ? '（不足 3 章，区间已放宽 1.5 倍，不可靠）' : ''}`
  }
  const compared: Compared = baseline && needFingerprint
    ? compare(whole, baseline)
    : { dimensions: [], summary: { close: 0, deviate: 0, unknown: 0 } }

  if (mode === 'calibrate') {
    const lines = [`# 文风基线（${baselineNote}）`, '', `全书 ${chapters.length} 章 / ${chars} 字`, '']
    for (const [key, label] of DIMENSIONS) {
      const b = baseline?.bands?.[key]
      if (!b) continue
      lines.push(`- ${label} \`${key}\`：${baseline!.values[key]}  区间 ${b.band[0]}–${b.band[1]}  (n=${b.n})`)
    }
    lines.push('', '把这份 JSON 存下来，下次作为 baseline 传进来，就能检查新章有没有偏离你的常态。')
    return {
      ok: true,
      level: 'calibrate',
      baseline: baseline ?? undefined,
      report: lines.join('\n'),
      json: baseline ? { values: baseline.values, bands: baseline.bands, samples: baseline.samples, provisional: baseline.provisional } : null,
    }
  }

  // 3. 逐章命中
  const needFlavor = mode === 'flavor' || mode === 'all'
  const flavorOpts: FlavorOptions = {
    characters: args.characters,
    deChainMin: args.deChainMin,
    skeletonMin: args.skeletonMin,
    runMin: args.runMin,
    lowinfoRate: args.lowinfoRate,
  }
  const scanned: FlavorScanResult[] = needFlavor ? chapters.map((c) => scanChapter(c, flavorOpts)) : []

  let midRatioDeviated = false
  let midRatio = 0
  if (needFlavor && scanned.length) {
    const mids = scanned.map((s) => s.stats.midRatio)
    midRatio = whole ? round(mids.reduce((a, v) => a + v, 0) / mids.length, 3) : 0
    const tol = Number(args.midRatioTolerance ?? 0.25)
    const mean = mids.reduce((a, v) => a + v, 0) / mids.length
    const spread = Math.max(...mids) - Math.min(...mids)
    const half = Math.max(spread / 2, tol * 0.5, 0.1)
    midRatioDeviated = Math.abs(midRatio - mean) > half
  }

  // 4. 跨章装置
  const device: DevicesResult = needFlavor
    ? crossChapterDevices(chapters, { deviceWarn: args.deviceWarn, deviceFlag: args.deviceFlag })
    : { devices: [], flagged: 0 }

  // 5. 合取
  const families = needFlavor ? familySummary(scanned) : {}
  const verdict = conjunct(compared.dimensions, families, { midRatioDeviated, midRatio, deviceFlagged: device.flagged ?? 0 })

  // 6. 报告
  const lines: string[] = []
  lines.push(`# 文风体检：${chapters.length} 章 / ${chars} 字`)
  lines.push('')
  lines.push(`**判定：${verdict.level}** —— ${LEVEL_TEXT[verdict.level]}`)
  lines.push('')
  lines.push(`> 基线与口径：${baselineNote}；逐维区间为「均值 ± 半宽」，半宽取本书 p10–p90 的一半。`)
  lines.push('> 本工具不输出分数、不排 AI 概率；level 只表示「有几族独立信号同时偏离你的常态」。')
  if (baseline?.samples && baseline.samples < minSync) {
    lines.push(`> ⚠ 基线只有 ${baseline.samples} 章，区间窄且不稳，偏离判定仅供参考。`)
  }
  lines.push('')

  if (verdict.families.length) {
    lines.push('## 信号族')
    for (const f of verdict.families) {
      const mark = f.verdict === 'over' ? '●' : '○'
      lines.push(`### ${mark} ${f.label}（${f.verdict === 'over' ? `成族：${f.signals.length} 条` : '单条，不成族'}）`)
      for (const s of f.signals.slice(0, 6)) lines.push(`- ${s}`)
      if (f.signals.length > 6) lines.push(`- …… 另有 ${f.signals.length - 6} 条`)
      lines.push('')
    }
  }

  if (needFingerprint) {
    const deviated = compared.dimensions.filter((d) => d.status === 'deviate')
    lines.push(`## 指纹偏离（${deviated.length}/${compared.dimensions.length} 维偏离）`)
    if (!deviated.length) {
      lines.push('二十维全部落在你自己的区间内。')
    } else {
      lines.push('| 维度 | 本书全书 | 你的常态 | 区间 | 方向 |')
      lines.push('| --- | --- | --- | --- | --- |')
      for (const d of deviated.slice(0, maxReport)) {
        lines.push(`| ${d.label} | ${d.value} | ${d.baseline} | ${d.band![0]}–${d.band![1]} | ${d.direction === 'above' ? '偏高' : '偏低'} ${d.distance} 半宽 |`)
      }
    }
    lines.push('')
  }

  if (needFlavor) {
    if (device.devices.length) {
      lines.push(`## 跨章收尾装置（${device.devices.length} 个片段）`)
      lines.push(`同一段文字在越多章的结尾出现，越可能是「每章都用同一套动作收尾」。阈值：≥${device.thresholds!.warn} 章提示，≥${device.thresholds!.flag} 章需处理。`)
      lines.push('')
      if (device.flagged) {
        lines.push(`**有 ${device.flagged} 个片段跨 ${device.thresholds!.flag} 章以上**——把用得最密的那个收尾动作换掉一章，全书的复读感会散掉一半。`)
        lines.push('')
      }
      for (const d of device.devices.slice(0, 15)) {
        lines.push(`- 「${d.text}」 出现在 ${d.df} 章（第 ${d.chapters.join('、')} 章）${d.df >= device.thresholds!.flag ? ' ← 跨章复读' : ''}`)
      }
      lines.push('')
    } else if (device.note) {
      lines.push('## 跨章收尾装置')
      lines.push(device.note)
      lines.push('')
    }

    const dirty = scanned
      .map((s) => ({ ...s, score: s.hits.reduce((a, h) => a + (h.count ?? 1), 0) }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(10, maxReport))
    if (dirty.length) {
      lines.push('## 命中最多的章')
      for (const s of dirty) {
        const head = s.title && s.title.includes(`第${s.number}章`) ? s.title : `第 ${s.number} 章${s.title ? ` ${s.title}` : ''}`
        lines.push(`### ${head}（${s.chars} 字，${s.score} 处）`)
        for (const h of s.hits.slice(0, 5)) {
          lines.push(`- ${h.evidence}`)
          if (h.samples?.length) for (const e of h.samples.slice(0, 2)) lines.push(`  - 「${e}」`)
        }
        lines.push('')
      }
    } else {
      lines.push('## 命中最多的章')
      lines.push('十章判据一条都没命中。')
      lines.push('')
    }
  }

  lines.push('## 怎么用')
  lines.push('- 先看**成族**的条目：单条命中大多可以不管，同一族里两条以上才值得回看。')
  lines.push('- 「跨章收尾装置」是最省力的一条：把用得最多的那个收尾动作换掉一章，全书的复读感就散了一半。')
  lines.push('- 想检查新章有没有跑偏，先对已定稿的章节跑 `mode=calibrate`，把 JSON 存下来当 baseline 传回来。')

  return {
    ok: true,
    level: verdict.level,
    verdict,
    fingerprint: whole ?? undefined,
    baseline: baseline ?? undefined,
    compared,
    chapters: scanned.map((s) => ({ number: s.number, title: s.title, stats: s.stats, hits: s.hits })),
    devices: device,
    report: lines.join('\n'),
  }
}
