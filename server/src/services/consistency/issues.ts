/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/issues.ts —— 统一问题清单：把 7 路确定性分析的问题合并成可行动的 issue 列表。
 *
 * P3-7（作者价值闭环）：每轮体检的 report 是文本；issue 列表是「可点、可改、可修」的结构化条目——
 * 每条带 source / level / chapter（有就带）/ 原文证据 quote / 改法提示 fixHint。
 * 只读、零模型调用（不改正文；「一键让 AI 改」由前端把 quote+message+fixHint 交给章节选区 AI 动作）。
 * 排序：block → warn → info，同级按 chapter 升序（无章号排后）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeNovelTimeline } from './novelTimeline'
import { analyzeNovelLore } from './novelLore'
import { analyzeNovelRelation } from './novelRelation'
import { analyzeNovelForeshadow } from './novelForeshadow'
import { analyzeNovelDialogue } from './novelDialogue'
import { analyzeNovelArc } from './novelArc'
import { analyzeNovelStyle } from './novelStyle'
import { crossChapterDuplicates } from './quality/textSim'
import { classifyHook } from './quality/engine'
import { checkTextWounds, checkInfoDensity } from './quality/wounds'
import { checkPragmatics } from './quality/pragmatics'
import { checkFillerPatterns } from './quality/fillerPatterns'
import { validateConstraints } from '../constraintEngine'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import { getLengthPolicy } from '../bookCore/contracts'
import { checkLengthIssues, hanCountText } from './lengthCheck'
import { getAntiAiForNovel, scanAntiAiHits, scanAiPatterns } from './antiAi'

export type IssueSource = 'timeline' | 'lore' | 'relation' | 'foreshadow' | 'dialogue' | 'arc' | 'style'
export type IssueLevel = 'block' | 'warn' | 'info'

export interface ConsistencyIssue {
  id: string
  source: IssueSource
  code: string
  level: IssueLevel
  chapter: number | null
  /** 章号对应的章节 DB id（用于「跳到该章」深链；无章号为 null） */
  chapterId: number | null
  message: string
  quote?: string
  fixHint: string
  /** 写后联动：对应的写作技法技能名（见 skills/library，点开可看该技能全文） */
  skill?: string
  /** D162：全书级问题（无章号/全书结构/全书时间标记等）——单章视图里早期书降级折叠 */
  bookLevel?: boolean
  /** D162：早期书单章视图里被折叠进「全书体检」区（level 已降为 info） */
  deferred?: boolean
  originalLevel?: IssueLevel
}

export interface IssuesResult {
  ok: boolean
  novelId: number
  total: number
  issues: ConsistencyIssue[]
  summary: { total: number; byLevel: Record<IssueLevel, number>; bySource: Partial<Record<IssueSource, number>> }
  /** D162：少于 N 章（默认 3）的早期书，单章视图全书级项降级/折叠 */
  earlyBook?: boolean
  earlyBookMinChapters?: number
  chapterCount?: number
}

/** D162：早期书全书体检门槛（常量 N=3，可用环境变量覆盖便于测试/配置） */
// D167：早期书阈值由「<3 章」改为「≤5 章」（演示书 3 章不再出现「5 章趋势」类噪音）
export const EARLY_BOOK_MIN_CHAPTERS_DEFAULT = 6
export function earlyBookMinChapters(): number {
  const raw = Number(process.env.AI_NOVEL_EARLY_BOOK_MIN_CHAPTERS)
  return Number.isInteger(raw) && raw > 0 ? raw : EARLY_BOOK_MIN_CHAPTERS_DEFAULT
}

/** 全书级问题判定：无章号 / 长程结构 / 消息本身是全书范围（如全书无时间标记） */
export function isBookLevelIssue(i: Pick<ConsistencyIssue, 'source' | 'chapter' | 'message'>): boolean {
  if (i.chapter === null) return true
  if (i.source === 'arc') return true
  return /全书/.test(i.message)
}

const LEVEL_RANK: Record<IssueLevel, number> = { block: 0, warn: 1, info: 2 }

function toLevel(raw: unknown): IssueLevel {
  const s = String(raw ?? '').toLowerCase()
  if (s === 'block' || s === 'high') return 'block'
  if (s === 'warn' || s === 'watch' || s === 'medium') return 'warn'
  return 'info'
}

function clip(s: unknown, n = 120): string | undefined {
  const t = String(s ?? '').trim()
  if (!t) return undefined
  return t.length > n ? `${t.slice(0, n)}…` : t
}

const HINTS: Record<IssueSource, string> = {
  timeline: '让正文里的时间推进与上一章/承诺期限对得上（改动词或补一句过渡）。',
  lore: '统一专名的标准写法；等级矛盾处核对等级高低；交代缺口处补一句解释或挪后。',
  relation: '把互相矛盾的称呼/态度改一致，或补一句心理转折交代关系变化。',
  foreshadow: '把这条伏笔的回收章补上（或把该收的线收掉/删掉）。',
  dialogue: '补一句「××说/道」或明确说话人，让读者能分辨谁在说话。',
  arc: '按长程结构提示调整本章的张力/人物在场：该出场的补出场，该断的线补交代。',
  style: '按偏离项/命中族微调这一章的写法（收尾装置、口头禅、句式节奏）。',
}

/** 写后联动：issue 的来源/代码 → 对应写作技法技能（写前注入同一份，写后问题能对到改法） */
const SKILL_BY_SOURCE: Record<IssueSource, string> = {
  timeline: '写前一致性自查',
  lore: '写前一致性自查',
  relation: '人物塑造（侧面揭示）',
  foreshadow: '伏笔与回收',
  dialogue: '对话与潜台词',
  arc: '长程结构与卷纲',
  style: '描写与去 AI 味',
}
const SKILL_BY_CODE: Array<{ re: RegExp; skill: string }> = [
  { re: /^FLAVOR_/i, skill: '描写与去 AI 味' },
  { re: /^(STYLE_|DEVICE|RHYTHM)/i, skill: '描写与去 AI 味' },
  { re: /^(DIA|DIALOGUE)/i, skill: '对话与潜台词' },
  { re: /^(RELATION|APPELLATION)/i, skill: '人物塑造（侧面揭示）' },
  { re: /^(FORESHADOW|OVERDUE|PAYOFF)/i, skill: '伏笔与回收' },
  { re: /^(ARC_|STRAND|PEAK|FLAT|OPENING|ENDING|DECLINING|ABSENT|VANISHED|DOMINANCE)/i, skill: '长程结构与卷纲' },
  { re: /^(TIMELINE|TIME)/i, skill: '写前一致性自查' },
  { re: /^HOOK_/i, skill: '章尾钩子十三式' },
  { re: /^PRAG_/i, skill: '对话与潜台词' },
  { re: /^PAD_(EMPTY_ACTION|SCENERY_CLICHE)/i, skill: '描写与去 AI 味' },
  { re: /^PAD_FAKE_CONFLICT/i, skill: '冲突与张力' },
  { re: /^PAD_REPEAT_PSYCH/i, skill: '人物塑造（侧面揭示）' },
  { re: /^PAD_FILLER_DENSE/i, skill: '内容扩充（防注水）' },
  { re: /^PAD_TRANSITION/i, skill: '章节开头与节奏' },
  { re: /^PAD_/i, skill: '描写与去 AI 味' },
  { re: /^PLACEHOLDER_/i, skill: '网文章节审校清单' },
  { re: /^CONSTRAINT_/i, skill: '写前一致性自查' },
  { re: /^(WOUND_|LOW_INFO|FILLER_)/i, skill: '描写与去 AI 味' }
  ,{ re: /^LENGTH_/i, skill: '内容扩充（防注水）' }
  ,{ re: /^ANTI_AI_/i, skill: '描写与去 AI 味' }
]

function skillForIssue(source: IssueSource, code: string): string {
  for (const row of SKILL_BY_CODE) if (row.re.test(code)) return row.skill
  return SKILL_BY_SOURCE[source]
}

type RawIssue = Omit<ConsistencyIssue, 'chapterId'>

interface IssuesCacheEntry {
  rev: string
  rows: OrderedChapter[]
  raw: RawIssue[]
}

// 长篇纪律（800 章评估）：全书问题清单一次约 5–7s，前端切章/保存后会反复请求同一状态——
// 按「连接 + 书 + 数据版本」缓存原始结果；每次调用只做过滤/章号映射。
// 用 WeakMap 按 DatabaseSync 隔离（测试/恢复流程各自新开连接不串缓存）；LRU 上限 8 本。
const issuesCache = new WeakMap<DatabaseSync, Map<number, IssuesCacheEntry>>()
const ISSUES_CACHE_MAX = 8

function revisionOf(db: DatabaseSync, novelId: number): string {
  try {
    const row = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM chapter WHERE novel_id = ?1 AND content != '') AS ch,
           (SELECT COALESCE(MAX(id), 0) FROM chapter WHERE novel_id = ?1) AS maxCh,
           (SELECT COALESCE(SUM(word_count), 0) FROM chapter WHERE novel_id = ?1) AS wc,
           (SELECT COALESCE(MAX(updated_at), '') FROM chapter WHERE novel_id = ?1) AS upd,
           (SELECT COUNT(*) FROM foreshadow WHERE novel_id = ?1) AS fs,
           (SELECT COALESCE(MAX(id), 0) FROM foreshadow WHERE novel_id = ?1) AS maxFs,
           (SELECT COUNT(*) FROM fact WHERE novel_id = ?1) AS facts,
           (SELECT COUNT(*) FROM character WHERE novel_id = ?1) AS chars,
           (SELECT COALESCE(MAX(updated_at), '') FROM character WHERE novel_id = ?1) AS charUpd,
           (SELECT COUNT(*) FROM style_asset WHERE novel_id = ?1) AS styles,
           (SELECT COALESCE(updated_at, '') FROM novel WHERE id = ?1) AS novelUpd,
           (SELECT COALESCE(constraints_json, '') FROM novel WHERE id = ?1) AS cjson,
           (SELECT COALESCE(length_policy_json, '') FROM novel WHERE id = ?1) AS ljson,
           total_changes() AS tc`
      )
      .get(novelId) as Record<string, unknown> | undefined
    let dataVersion = 0
    try {
      dataVersion = Number((db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined)?.data_version ?? 0)
    } catch { /* ignore */ }
    return `${dataVersion}:${JSON.stringify(row ?? {})}`
  } catch {
    return ''
  }
}

function computeRawIssues(db: DatabaseSync, novelId: number): { rows: OrderedChapter[]; raw: RawIssue[] } {
  const issues: Array<Omit<ConsistencyIssue, 'chapterId'>> = []
  const push = (source: IssueSource, code: string, level: IssueLevel, chapter: number | null, message: string, quote?: string): void => {
    const msg = clip(message, 200) ?? code
    issues.push({
      id: `${source}:${code}:${issues.length}`,
      source, code, level, chapter,
      message: msg,
      ...(quote ? { quote: clip(quote, 140) } : {}),
      fixHint: HINTS[source],
      skill: skillForIssue(source, code),
    })
  }

  // 全书章节只读一次（此前 8 路分析器 + 跨章重复 + 钩子循环各读一次全书）
  let rows: OrderedChapter[] = []
  try { rows = loadOrderedNovelChapters(db, novelId) } catch { rows = [] }
  let lengthPolicy = { target: 2000, min: 1800, max: 3200 }
  try { lengthPolicy = getLengthPolicy(db, novelId) } catch { /* 默认篇幅 */ }
  let antiAi = { words: [] as string[], templates: [] as string[] }
  try { antiAi = getAntiAiForNovel(db, novelId) } catch { /* ignore */ }

  // 时间线
  try {
    const tl = analyzeNovelTimeline(db, novelId, { rows })
    for (const c of tl.conflicts ?? []) push('timeline', c.code, toLevel(c.level), c.chapter ?? null, c.detail, c.sentence)
  } catch { /* 单路失败不拖垮整张清单 */ }

  // 设定
  try {
    const lore = analyzeNovelLore(db, novelId, { rows })
    for (const rc of lore.rankConflicts ?? []) push('lore', rc.type || 'rank', 'block', null, rc.message, rc.cycle?.join('→'))
    for (const b of lore.brief?.rows ?? []) {
      if (b.status === 'late') push('lore', 'BRIEF_LATE', 'warn', b.firstChapter ?? null, `「${b.term}」第${b.explainChapter}章才交代（首现第${b.firstChapter}章）`, b.firstSentence)
      if (b.status === 'never') push('lore', 'BRIEF_NEVER', 'warn', b.firstChapter ?? null, `「${b.term}」未交代（首现第${b.firstChapter}章）`, b.firstSentence)
    }
    for (const g of (lore.groups ?? []) as unknown as Array<Record<string, unknown>>) {
      const variants = Array.isArray(g.variants) ? (g.variants as unknown[]).map(String) : []
      push('lore', 'LORE_GROUP', 'warn', (g.firstChapter as number) ?? null, `专名异写组：${variants.join('/') || String(g.canonical ?? '')}`)
    }
    for (const s of (lore.suspects ?? []) as unknown as Array<Record<string, unknown>>) {
      push('lore', 'LORE_SUSPECT', 'info', (s.firstChapter as number) ?? null, `疑似异写：${String(s.term ?? s.text ?? '')}`)
    }
  } catch { /* ignore */ }

  // 人物关系
  try {
    const rel = analyzeNovelRelation(db, novelId, { rows })
    for (const p of rel.attitudePairs ?? []) {
      if (!p.tags?.length) continue
      push('relation', 'RELATION_ATTITUDE', 'warn', p.evidence?.[0]?.chapter ?? null, `${p.a}×${p.b}：${p.tags.join('、')}`, p.evidence?.[0]?.text)
    }
    for (const a of rel.appellations ?? []) {
      if (Math.abs(a.shift) < 0.5) continue
      const lastCh = a.series?.[a.series.length - 1]?.chapter ?? null
      push('relation', 'APPELLATION_SHIFT', 'warn', lastCh, `${a.name} 的称谓${a.shift > 0 ? '变亲近' : '变疏远'}（${a.early}→${a.late}）`)
    }
  } catch { /* ignore */ }

  // 伏笔
  try {
    const fs = analyzeNovelForeshadow(db, novelId)
    for (const p of fs.problems ?? []) push('foreshadow', p.code, toLevel(p.level), null, p.detail, p.id ? `伏笔#${p.id}` : undefined)
  } catch { /* ignore */ }

  // 对白
  try {
    const d = analyzeNovelDialogue(db, novelId, { rows })
    for (const h of d.hits ?? []) {
      if (h.level !== 'high' && h.level !== 'watch') continue
      push('dialogue', h.kind, toLevel(h.level), h.firstChapter ?? null, `${h.label}：${h.detail}`, h.evidence?.[0]?.text)
    }
  } catch { /* ignore */ }

  // 长程结构
  try {
    const arc = analyzeNovelArc(db, novelId, { rows })
    for (const t of arc.tension?.violations ?? []) push('arc', t.code, toLevel(t.level), t.span?.[1] ?? null, t.detail)
    for (const p of arc.presence?.problems ?? []) push('arc', p.code, toLevel(p.level), null, p.detail, p.who ? `人物：${p.who}` : undefined)
    for (const v of (arc.strands?.violations ?? []) as Array<{ code?: string; level?: string; detail?: string }>) push('arc', v.code ?? 'strand', toLevel(v.level), null, v.detail ?? '')
    // 全书结构处方（panorama）：接下来几章做什么（带数字依据与章范围；章号可超出已写章节 → 不挂章号，避免死链）
    for (const p of arc.prescription ?? []) {
      push('arc', p.code, toLevel(p.level), null, `${p.action}（${p.why}；第 ${p.window[0]}–${p.window[1]} 章）`)
    }
  } catch { /* ignore */ }

  // 文风
  try {
    const st = analyzeNovelStyle(db, novelId, { rows })
    for (const dim of st.compared?.dimensions ?? []) {
      if (dim.status !== 'deviate') continue
      push('style', `STYLE_${dim.key}`, 'info', null, `文风偏离：${dim.label}（当前 ${dim.value} vs 基线 ${dim.baseline}）`)
    }
    for (const ch of st.chapters ?? []) {
      for (const h of ch.hits ?? []) {
        push('style', `FLAVOR_${h.kind}`, 'info', ch.number ?? null, `${h.family}：${h.evidence}`, h.text)
      }
    }
  } catch { /* ignore */ }

  // 跨章重复段落（改写复读自查：同一段话换个说法又在别章出现）
  try {
    const chapters = rows.map((r, i) => ({ chapter: i + 1, text: String(r.content ?? '') }))
    const dup = crossChapterDuplicates(chapters, { threshold: 0.4, limit: 40 })
    for (const h of dup.hits) {
      push('style', 'CROSS_CHAPTER_DUP', 'info', h.chapter, `第 ${h.chapter} 章与第 ${h.prevChapter} 章有相似段落（Jaccard ${h.jaccard}）`, h.excerpt)
    }
  } catch { /* ignore */ }

  // 章尾钩子连续同型（钩子十三式：不连续同型）＋ 文字硬伤 / 注水与信息密度（番茄「投稿前必查」的排版/文字项）
  try {
    const chapters = rows
    let prevHook: { chapter: number; kind: string } | null = null
    for (let i = 0; i < chapters.length; i++) {
      const number = i + 1
      const content = String(chapters[i].content ?? '')
      // 战役三（D169）：篇幅越界立即进主审读（P1 block / 上限 warn）
      for (const li of checkLengthIssues(hanCountText(content), lengthPolicy)) {
        push('style', li.code, li.level, number, li.message)
      }
      // 反 AI 全局词库/模板句命中（不依赖 style_asset 绑定）
      if (antiAi.words.length > 0 || antiAi.templates.length > 0) {
        const hits = scanAntiAiHits(content, antiAi.words, antiAi.templates)
        const total = hits.reduce((a, h) => a + h.count, 0)
        if (total > 0) {
          push('style', 'ANTI_AI_HIT', 'warn', number, `AI 腔词/模板句命中 ${total} 处（${hits.slice(0, 4).map((h) => `${h.term}×${h.count}`).join('、')}）`, hits[0]?.sample)
        }
      }
      // 战役八（D177）：句式/结构级 AI 模式（按章聚集：单类≥3 或总≥8 升级为 block）
      const pat = scanAiPatterns(content)
      if (pat.total > 0) {
        const top = pat.hits.slice(0, 3).map((h) => `${h.label}×${h.count}`).join('、')
        push('style', 'ANTI_AI_PATTERN', pat.escalated ? 'block' : 'warn', number,
          `AI 句式/结构模式命中 ${pat.total} 处（${top}）${pat.escalated ? '，按章聚集升级' : ''}；改具体动作与口语而非套式结构`,
          pat.hits[0]?.samples?.[0])
      }
      const hook = classifyHook(content, 220)
      if (hook.kind === 'none') {
        prevHook = null
      } else {
        if (prevHook && prevHook.kind === hook.kind) {
          push('style', 'HOOK_SAME', 'info', number, `第 ${number} 章章尾钩子与第 ${prevHook.chapter} 章同型（${hook.label}）——钩子十三式要求不连续同型`, hook.excerpt)
        }
        prevHook = { chapter: number, kind: hook.kind }
      }
      for (const w of [...checkTextWounds(content), ...checkInfoDensity(content), ...checkPragmatics(content), ...checkFillerPatterns(content)]) {
        push('style', w.code, w.level === 'P1' ? 'warn' : 'info', number, w.message, w.samples?.[0])
      }
      // 硬约束三分类（appear/forbid 确定性违反入清单；semantic 只提示「需审读」）
      try {
        const cc = validateConstraints(db, novelId, content)
        for (const v of cc.violations) {
          const mode = v.constraint.mode ?? 'forbid'
          push(
            'style', `CONSTRAINT_${mode.toUpperCase()}`, 'warn', number,
            `硬约束违反（${mode}）：${v.constraint.text}（${v.constraint.keyword ?? ''} ${mode === 'appear' ? '未出现' : `出现 ${v.count} 次`}）`,
            v.constraint.keyword
          )
        }
        for (const n of cc.needsReview) {
          push('style', 'CONSTRAINT_SEMANTIC', 'info', number, `需审读（semantic 约束）：${n.constraint.text}（${n.reason}）`)
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }

  return { rows, raw: issues }
}

function getCachedRaw(db: DatabaseSync, novelId: number): IssuesCacheEntry {
  const rev = revisionOf(db, novelId)
  let perDb = issuesCache.get(db)
  if (!perDb) {
    perDb = new Map()
    issuesCache.set(db, perDb)
  }
  const hit = perDb.get(novelId)
  if (hit && rev && hit.rev === rev) {
    perDb.delete(novelId)
    perDb.set(novelId, hit)
    return hit
  }
  const { rows, raw } = computeRawIssues(db, novelId)
  const entry: IssuesCacheEntry = { rev, rows, raw }
  perDb.delete(novelId)
  perDb.set(novelId, entry)
  if (perDb.size > ISSUES_CACHE_MAX) {
    const oldest = perDb.keys().next().value
    if (oldest !== undefined) perDb.delete(oldest)
  }
  return entry
}

export function listConsistencyIssues(
  db: DatabaseSync,
  novelId: number,
  options: { chapter?: number; level?: IssueLevel; source?: IssueSource; limit?: number } = {}
): IssuesResult {
  const { rows, raw } = getCachedRaw(db, novelId)

  // 过滤：chapter（含无章号） / level / source
  let filtered = raw
  if (options.chapter !== undefined) filtered = filtered.filter((i) => i.chapter === options.chapter || i.chapter === null)
  if (options.level) filtered = filtered.filter((i) => i.level === options.level)
  if (options.source) filtered = filtered.filter((i) => i.source === options.source)

  filtered.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]
    || (a.chapter ?? 1e9) - (b.chapter ?? 1e9)
    || a.source.localeCompare(b.source)
    || a.id.localeCompare(b.id))
  if (options.limit && options.limit > 0) filtered = filtered.slice(0, options.limit)

  const byLevel: Record<IssueLevel, number> = { block: 0, warn: 0, info: 0 }
  const bySource: Partial<Record<IssueSource, number>> = {}
  for (const i of filtered) bySource[i.source] = (bySource[i.source] ?? 0) + 1
  // 章号（1 起，按卷序/章序）→ 章节 DB id（深链用；第 N 章 = 排序后第 N 个有正文的章节）
  const chapterIds = rows.map((c) => Number(c.id))
  const minChapters = earlyBookMinChapters()
  const earlyBook = chapterIds.length < minChapters
  // D162：单章视图 + 早期书：全书级项降级为提示并标记 deferred（前端折叠进「全书体检」区）
  const singleChapterView = options.chapter !== undefined
  const withChapterId = filtered.map((i) => {
    const bookLevel = isBookLevelIssue(i)
    const deferred = earlyBook && singleChapterView && bookLevel
    return {
      ...i,
      bookLevel,
      ...(deferred ? { deferred: true, originalLevel: i.level, level: 'info' as IssueLevel } : {}),
      chapterId: i.chapter !== null && i.chapter >= 1 && i.chapter <= chapterIds.length ? chapterIds[i.chapter - 1] : null,
    }
  })
  for (const i of withChapterId) byLevel[i.level] += 1
  return {
    ok: true,
    novelId,
    total: withChapterId.length,
    issues: withChapterId as ConsistencyIssue[],
    summary: { total: withChapterId.length, byLevel, bySource },
    earlyBook,
    earlyBookMinChapters: minChapters,
    chapterCount: chapterIds.length,
  }
}
