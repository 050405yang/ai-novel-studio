/**
 * consistency/lore.ts —— 设定一致性组合层（专名异写 / 等级阶梯 / 交代倾泻）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/lore/analyze.mjs。
 * 纪律：只读、零模型调用、同输入同输出；判定口径见各子模块文件头。
 */
import { extractTerms, groupTerms, type LoreChapter, type TermGroup, type TermSuspect } from './lore/term'
import { extractRank, findRankConflicts, buildLadder, type LadderJump, type LadderRow, type RankConflict, type RankEdge } from './lore/rank'
import { analyzeBrief, type BriefFlood, type BriefList, type BriefRow, type BriefStats } from './lore/brief'

export type { LoreChapter, TermGroup, TermSuspect, LadderRow, LadderJump, RankConflict, RankEdge, BriefRow, BriefList, BriefFlood, BriefStats }

export interface LoreTermRow {
  term: string
  kind: string
  count: number
  firstChapter: number | null
  canonical: string
}

export interface LoreBrief {
  stats: BriefStats
  rows: BriefRow[]
  floods: BriefFlood[]
  lists: BriefList[]
}

export interface LoreResult {
  ok: boolean
  mode: string
  chapters: number
  chars?: number
  terms?: LoreTermRow[]
  groups?: TermGroup[]
  suspects?: TermSuspect[]
  ladder?: LadderRow[]
  rankEdges?: RankEdge[]
  rankConflicts?: RankConflict[]
  jumps?: LadderJump[]
  brief?: LoreBrief
  report: string
}

const uniq = (arr: string[]): string[] => [...new Set(arr)]

/**
 * @param input.chapters    [{number,text}]
 * @param input.terms       人工给定的专名（强制纳入）
 * @param input.aliases     人工等价类 {异写: 标准}
 * @param input.ladder      人工等级阶梯
 * @param input.mode        terms / rank / brief / all
 * @param input.minCount    专名最少出现次数，默认 3
 * @param input.tolerance   首现后几章内解释算合格，默认 3
 * @param input.flood       倾泻阈值，默认 8
 * @param input.maxReport   报告最多几条，默认 40
 */
export function analyzeLore(input: {
  chapters?: LoreChapter[]
  terms?: string[]
  aliases?: Record<string, string>
  ladder?: string[]
  mode?: string
  minCount?: number
  tolerance?: number
  flood?: number
  maxReport?: number
} = {}): LoreResult {
  const chapters = (Array.isArray(input.chapters) ? input.chapters : [])
    .map((c, i) => ({ number: Number(c?.number) || i + 1, text: String(c?.text ?? c?.body ?? c?.content ?? '') }))
    .filter((c) => c.text.trim())
    .sort((a, b) => a.number - b.number)

  const mode = ['terms', 'rank', 'brief', 'all'].includes(input.mode ?? '') ? (input.mode as string) : 'all'
  const chars = chapters.reduce((a, c) => a + c.text.length, 0)
  if (!chapters.length) {
    return { ok: false, mode, chapters: 0, report: '没有正文：chapters 里的 text 全是空的（path 读不到文件？）。' }
  }

  // ── 1. 专名 ──
  const extracted = extractTerms(chapters)
  const minCount = Math.max(1, Number(input.minCount) || 3)
  const declaredTerms = (Array.isArray(input.terms) ? input.terms : []).filter((t): t is string => typeof t === 'string' && !!t.trim())
  const existing = new Set(extracted.terms.map((t) => t.term))
  for (const t of declaredTerms) {
    if (existing.has(t)) continue
    const count = chapters.reduce((a, c) => a + (c.text.split(t).length - 1), 0)
    if (count > 0) {
      extracted.terms.push({
        term: t, kind: 'declared', count,
        firstChapter: chapters.find((c) => c.text.includes(t))?.number ?? 0,
        segs: new Set(),
      })
      existing.add(t)
    }
  }
  const allTerms = extracted.terms
  const mainTerms = allTerms.filter((t) => t.count >= minCount || t.kind === 'declared')

  const grouping = groupTerms(mainTerms, { declared: input.aliases ?? {} })
  const toCanonical = new Map<string, string>()
  for (const g of grouping.groups) for (const v of g.variants) toCanonical.set(v.term, g.canonical)
  const canonOf = (t: string): string => toCanonical.get(t) ?? t

  // ── 2. 等级 ──
  const declaredLadder = (Array.isArray(input.ladder) ? input.ladder : []).filter((t): t is string => typeof t === 'string' && !!t.trim())
  const isConcreteRank = (t: string): boolean => /[层重级段品]$/.test(t) && /[一二三四五六七八九十百千万零两]/.test(t.slice(0, -1))
  const rankCanons = uniq(
    mainTerms
      .filter((t) => t.kind === 'rank' && !isConcreteRank(t.term) && t.term.length <= 4)
      .map((t) => canonOf(t.term)),
  )
  const expandRank = (t: string): string => (rankCanons.includes(t) ? t : (rankCanons.find((c) => c.startsWith(t) && c.length > t.length) ?? t))
  const ladderTerms = uniq([...declaredLadder.map(expandRank), ...rankCanons]).filter((t) =>
    chapters.some((c) => c.text.includes(t)),
  )
  const rank = ladderTerms.length >= 2
    ? extractRank(chapters, ladderTerms)
    : { levels: ladderTerms, edges: [], sentences: 0 }
  const rankConflicts = findRankConflicts(rank.edges)
  const firstChapter: Record<string, number> = {}
  const termCount: Record<string, number> = {}
  for (const t of allTerms) {
    const key = canonOf(t.term)
    if (firstChapter[key] == null || t.firstChapter < firstChapter[key]) firstChapter[key] = t.firstChapter
    termCount[key] = (termCount[key] ?? 0) + t.count
  }
  for (const t of ladderTerms) {
    if (firstChapter[t] != null) continue
    const hit = chapters.find((c) => c.text.includes(t))
    if (hit) firstChapter[t] = hit.number
    const n = chapters.reduce((a, c) => a + (c.text.split(t).length - 1), 0)
    termCount[t] = Math.max(termCount[t] ?? 0, n)
  }
  const ladderInfo = ladderTerms.length >= 2
    ? buildLadder(rank.levels, rank.edges, { firstChapter, count: termCount })
    : {
        ladder: ladderTerms.map((t) => ({ term: t, level: 1, firstChapter: firstChapter[t] ?? null, count: termCount[t] ?? 0 })),
        jumps: [], ordered: true,
      }

  // ── 3. 交代 ──
  const briefTerms = uniq(allTerms.map((t) => canonOf(t.term)))
  const briefWeight = new Map<string, { count: number; declared: boolean }>()
  for (const t of allTerms) {
    const key = canonOf(t.term)
    const w = briefWeight.get(key) ?? { count: 0, declared: false }
    w.count += t.count
    if (t.kind === 'declared') w.declared = true
    briefWeight.set(key, w)
  }
  for (const t of declaredTerms) {
    const w = briefWeight.get(t) ?? { count: 0, declared: true }
    w.declared = true
    briefWeight.set(t, w)
  }
  const brief = analyzeBrief(chapters, briefTerms, {
    tolerance: input.tolerance, flood: input.flood, weight: briefWeight, reportMin: 2,
  })

  // ── 4. 组装 ──
  const maxReport = Math.max(5, Number(input.maxReport) || 40)
  const lines: string[] = []
  lines.push(
    `设定一致性（${chapters.length} 章 / ${(chars / 10000).toFixed(1)} 万字 / `
    + `${mainTerms.length} 个常用专名 / ${grouping.groups.length} 组异写 / ${ladderTerms.length} 级阶梯）`,
  )

  if (mode === 'terms' || mode === 'all') {
    lines.push('')
    if (!grouping.groups.length) {
      lines.push('专名异写：没有发现同一事物的多种写法。')
    } else {
      lines.push(`专名异写（${grouping.groups.length} 组，标准写法取用得最多的那个）：`)
      for (const g of grouping.groups.slice(0, maxReport)) {
        const vs = g.variants.map((v) => `${v.term}（${v.count} 次，首 ${v.firstChapter} 章）`).join('、')
        const self = g.total - g.variants.reduce((a, v) => a + v.count, 0)
        lines.push(`  ! ${g.canonical}（${self} 次）← ${vs}\u3000依据：${labelBasis(g.basis)}`)
      }
      if (grouping.groups.length > maxReport) lines.push(`  …其余 ${grouping.groups.length - maxReport} 组省略`)
      if (grouping.suspects.length) {
        lines.push(`  疑似（结构相近但**没有自动合并**，确认是同一事物后可用 aliases 固化）：`)
        for (const r of grouping.suspects.slice(0, 6)) {
          const tag = r.shared > 0 ? `同段并列 ${r.shared} 次，多半是两个不同事物` : '从未同段出现'
          lines.push(`    · ${r.a} / ${r.b}\u3000${r.why}；${tag}`)
        }
        if (grouping.suspects.length > 6) lines.push(`    …另 ${grouping.suspects.length - 6} 对`)
      }
    }
  }

  if (mode === 'rank' || mode === 'all') {
    lines.push('')
    if (ladderTerms.length < 2) {
      lines.push('等级体系：正文里没抽到两个以上等级词，无法建阶梯（给 ladder 参数声明）。')
    } else {
      const order = ladderInfo.ladder.map((r) => r.term).join(' > ')
      lines.push(`等级体系（${ladderInfo.ordered ? '按正文声明排' : '有环，退化为按首现章排'}）：${order}`)
      for (const c of rankConflicts.slice(0, maxReport)) {
        lines.push(`  ! ${c.message}`)
        for (const e of c.edges.slice(0, 3)) {
          lines.push(`      第 ${e.chapter} 章「${e.sentence}」`)
        }
      }
      if (!rankConflicts.length && rank.edges.length) {
        lines.push(`  · 抽到 ${rank.edges.length} 条高下声明，没有互相矛盾`)
      } else if (!rank.edges.length) {
        lines.push('  · 正文里没有明确的「X 高于 Y」句式，阶梯只能按首现章推断')
      }
      for (const j of ladderInfo.jumps.slice(0, 5)) lines.push(`  · ${j.message}`)
    }
  }

  if (mode === 'brief' || mode === 'all') {
    lines.push('')
    const never = brief.rows.filter((r) => r.status === 'never')
    const late = brief.rows.filter((r) => r.status === 'late')
    lines.push(
      `设定交代：${brief.stats.terms} 个专名里 ${brief.stats.documented} 个在首现 ${Number(input.tolerance) || 3} 章内解释过，`
      + `${late.length} 个解释得太晚，${never.length} 个从未解释`
      + ((brief.lists ?? []).length ? `；另有 ${brief.lists.length} 处列举句` : ''),
    )
    for (const r of [...late, ...never].slice(0, Math.min(maxReport, 12))) {
      const when = r.status === 'late' ? `第 ${r.explainChapter} 章才解释（晚 ${r.lag} 章）` : '全书未解释'
      lines.push(`  ${r.status === 'never' ? '·' : '!'} ${r.term}（首现第 ${r.firstChapter} 章，${when}）`)
      if (r.firstSentence) lines.push(`      出处：${r.firstSentence}`)
    }
    const hidden = late.length + never.length - Math.min(maxReport, 12)
    if (hidden > 0) lines.push(`  …另 ${hidden} 个未列出（按「人工声明 → 出现次数」排序，多是客栈/衙门这类常识词）`)
    for (const l of (brief.lists ?? []).slice(0, 5)) {
      lines.push(`  ! 第 ${l.chapter} 章有一句连排 ${l.count} 个名词：${l.items.slice(0, 6).join('、')}${l.items.length > 6 ? '…' : ''}`)
      lines.push(`      出处：${l.sentence}`)
    }
    for (const f of brief.floods.slice(0, 5)) {
      lines.push(`  ! 第 ${f.chapter} 章一次引入 ${f.count} 个未交代术语：${f.terms.slice(0, 6).join('、')}${f.terms.length > 6 ? '…' : ''}`)
    }
    if (!late.length && !never.length && !brief.floods.length && !(brief.lists ?? []).length) lines.push('  · 没有发现交代缺口')
  }

  lines.push('')
  lines.push(
    '口径：专名靠构词法后缀（宗/门/期/境/诀/丹/山/城…）+ 出现次数抽取，是启发式——'
    + '人名这类没有后缀的词抽不到，要用 terms 显式给。异写合并要求「结构相近且不同段出现」，'
    + '同段常一起出现的判为两个事物（如青云门/青云宗）。等级只认两侧都是等级词的句子，'
    + '避免把「他比谁都高」当境界。',
  )

  return {
    ok: true,
    mode,
    chapters: chapters.length,
    chars,
    terms: allTerms.map((t) => ({ term: t.term, kind: t.kind, count: t.count, firstChapter: t.firstChapter, canonical: canonOf(t.term) })),
    groups: grouping.groups,
    suspects: grouping.suspects,
    ladder: ladderInfo.ladder,
    rankEdges: rank.edges,
    rankConflicts,
    jumps: ladderInfo.jumps,
    brief: { stats: brief.stats, rows: brief.rows, floods: brief.floods, lists: brief.lists ?? [] },
    report: lines.join('\n'),
  }
}

function labelBasis(basis: string): string {
  if (basis === 'declared') return '人工声明'
  if (basis === 'distance') return '一字之差且不同段出现'
  if (typeof basis === 'string' && basis.startsWith('root:')) return '同词根换后缀'
  return String(basis)
}
