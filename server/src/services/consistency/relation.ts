/**
 * consistency/relation.ts —— 人物关系域组合层（别名归一 → 共现 → 语气/称谓）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/relation/analyze.mjs。
 * 只读、零模型调用、同输入同输出。
 */
import { extractQuotes, attributeSpeakers } from './relation/craftText'
import { clusterNames, extractNameCandidates, type Variant } from './relation/alias'
import { analyzeCooccurrence, type CastRow, type PairRow, type RelationChapter } from './relation/cooccur'
import { analyzeAttitude, collectVariantMeta, type AppellationRow, type AttitudePair } from './relation/attitude'

export type { RelationChapter, CastRow, PairRow, AppellationRow, AttitudePair }

export interface RelationCharacter {
  name: string
  mentions: number
  aliases: string[]
}

export interface RelationResult {
  ok: boolean
  mode: string
  characters: RelationCharacter[]
  cast?: CastRow[]
  pairs?: PairRow[]
  topPairs?: PairRow[]
  appellations?: AppellationRow[]
  attitudePairs?: AttitudePair[]
  ambiguous?: string[]
  mergedCount?: number
  source?: string
  report: string
}

function autoCandidates(chapters: RelationChapter[], minLines: number): Array<{ name: string; count: number }> {
  const textOf = (c: RelationChapter): string => String(c?.text ?? c?.body ?? c?.content ?? '')
  const merged = new Map<string, number>()
  const put = (name: string, count: number): void => {
    if (!name) return
    merged.set(name, Math.max(merged.get(name) ?? 0, count))
  }

  const speech = new Map<string, number>()
  for (const ch of chapters) {
    const text = textOf(ch)
    if (!text) continue
    const quotes = extractQuotes(text)
    if (!quotes.length) continue
    for (const q of attributeSpeakers(text, quotes)) {
      if (!q.speaker) continue
      speech.set(q.speaker, (speech.get(q.speaker) ?? 0) + 1)
    }
  }
  for (const [name, n] of speech) if (n >= minLines) put(name, n)

  const minCount = chapters.length >= 50 ? 4 : 2
  for (const c of extractNameCandidates(chapters.map(textOf), { minCount })) put(c.name, c.count)

  return [...merged.entries()].map(([name, count]) => ({ name, count }))
}

export function analyzeRelation(input: {
  chapters?: RelationChapter[]
  characters?: Array<string | { name: string }>
  mode?: string
  window?: number
  minLines?: number
  trendSegments?: number
  focusPairs?: number
} = {}): RelationResult {
  const chapters = Array.isArray(input.chapters) ? input.chapters : []
  const mode = ['attitude', 'all'].includes(input.mode ?? '') ? (input.mode as string) : 'graph'
  const minLines = Math.max(1, Number(input.minLines) || 2)
  const focus = Math.max(1, Math.min(40, Number(input.focusPairs) || 12))

  const declared = (Array.isArray(input.characters) ? input.characters : [])
    .map((c) => (typeof c === 'string' ? { name: c } : c))
    .filter((c): c is { name: string } => !!c && !!c.name)
    .map((c, i) => ({ name: String(c.name).trim(), count: 1000 + (100 - i) }))

  const auto = autoCandidates(chapters, minLines)
  const seen = new Set(declared.map((d) => d.name))
  const mentions = [...declared, ...auto.filter((a) => !seen.has(a.name))]

  const { characters, variantIndex, ambiguous, merged } = clusterNames(mentions, { minCount: 1 })

  const hasText = chapters.some((c) => String(c?.text ?? c?.body ?? c?.content ?? '').trim().length > 0)
  if (!variantIndex.size || !hasText) {
    const why = !variantIndex.size ? '没有可用的人物名单' : '章节正文全是空的（path 读不到文件？）'
    return {
      ok: false, mode, characters: [], pairs: [], appellations: [], ambiguous,
      report: `${why}：给 characters（建议给全），或检查 chapters 里的 text/path。`,
    }
  }

  const variantMeta = collectVariantMeta({ characters: characters as Array<{ variants: Variant[] }> })

  const co = analyzeCooccurrence({
    chapters,
    index: variantIndex,
    window: input.window,
    trendSegments: input.trendSegments,
  })

  let at: ReturnType<typeof analyzeAttitude> | null = null
  if (mode !== 'graph') {
    at = analyzeAttitude({
      chapters,
      index: variantIndex,
      variantMeta,
      pairs: co.topPairs.slice(0, focus),
      segments: input.trendSegments,
    })
  }

  const aliasRows = characters
    .filter((c) => c.aliases.length)
    .map((c) => ({ name: c.name, aliases: c.aliases.map((a) => a.alias) }))

  const lines: string[] = []
  lines.push(co.report)
  if (aliasRows.length) {
    lines.push('别名归一（同一个人的不同写法）：')
    for (const r of aliasRows.slice(0, 10)) lines.push(`  ${r.name} ← ${r.aliases.slice(0, 6).join('、')}`)
  }
  if (ambiguous.length) {
    lines.push(`因歧义弃用的写法（能同时指多个人，一律不猜）：${ambiguous.slice(0, 8).join('、')}`)
  }
  if (at) {
    lines.push('')
    lines.push(at.report)
  }
  if (!declared.length) {
    lines.push('')
    lines.push('注：本次名单是自动抽的，只含「有台词且归属成功」的人；要覆盖全程不开口的角色，请显式给 characters。')
  }

  const out: RelationResult = {
    ok: true,
    mode,
    characters: characters.map((c) => ({
      name: c.name, mentions: c.count, aliases: c.aliases.map((a) => a.alias),
    })),
    cast: co.cast,
    pairs: co.pairs,
    topPairs: co.topPairs,
    appellations: at?.appellations ?? [],
    attitudePairs: at?.pairs ?? [],
    ambiguous,
    mergedCount: merged.size,
    source: declared.length ? 'declared+auto' : 'auto',
    report: lines.join('\n'),
  }
  return out
}
