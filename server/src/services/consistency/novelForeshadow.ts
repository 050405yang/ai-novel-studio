/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelForeshadow.ts —— 从 Studio 数据库读 foreshadow 表，跑伏笔经济学（只读）。
 *
 * P2 迁移：DSH arc/threads 落到 Studio 的 foreshadow 表。
 * 表字段：id / novel_id / chapter_id / content / status（laid|paid → 已回收）。
 * 计划章（plan）与层级（tier）表里没有：由调用方在 content 里以 `[plan:12][tier:核心]` 或
 * 文本标签声明，或通过请求参数 plan/tier 覆盖（不做自动 LLM 推断，保持确定性）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeThreads, type ThreadsResult, type ThreadInput } from './foreshadow'

export interface NovelForeshadowReport extends ThreadsResult {
  novelId: number
  currentChapter: number
}

interface ForeshadowRow {
  id: number
  chapter_id: number | null
  content: string
  status: string
  payoff_chapter?: number | null
  chapter_no: number | null
}

const PLAN_RE = /\[plan[:：]\s*(\d+)\]/
const TIER_RE = /\[tier[:：]\s*([^\]]+)\]/

/** 从 foreshadow 行解析 plan/tier（文本标签内嵌，保守：没有就不猜）。 */
function parseMeta(content: string): { setup: string; plan?: number; tier?: string } {
  let setup = content
  let plan: number | undefined
  let tier: string | undefined
  const pm = PLAN_RE.exec(setup)
  if (pm) { plan = Number(pm[1]); setup = setup.replace(pm[0], '') }
  const tm = TIER_RE.exec(setup)
  if (tm) { tier = tm[1].trim(); setup = setup.replace(tm[0], '') }
  return { setup: setup.trim(), plan, tier }
}

export function analyzeNovelForeshadow(
  db: DatabaseSync,
  novelId: number,
  options: { currentChapter?: number; staleAfter?: number; plan?: number; tier?: string } = {}
): NovelForeshadowReport {
  const rows = db
    .prepare(
      `SELECT f.id, f.chapter_id, f.content, f.status, f.payoff_chapter,
              (SELECT COUNT(*) FROM chapter c WHERE c.novel_id = f.novel_id AND c.id <= f.chapter_id) AS chapter_no
       FROM foreshadow f WHERE f.novel_id = ? ORDER BY f.id`
    )
    .all(novelId) as unknown as ForeshadowRow[]

  const maxChapterRow = db
    .prepare("SELECT COUNT(*) AS n FROM chapter WHERE novel_id = ? AND content != ''")
    .get(novelId) as { n: number } | undefined
  const currentChapter = options.currentChapter ?? Number(maxChapterRow?.n ?? 0)

  const threads: ThreadInput[] = rows.map((r) => {
    const meta = parseMeta(r.content)
    const resolved = r.status === 'paid' || r.status === '已回收' || r.status === 'resolved'
    // P1-1 修复：已回收不再伪填 payoffChapter = 埋设章（会误报 PAYOFF_SAME）；
    // 只有 foreshadow.payoff_chapter 有值时传真实回收章，否则用 status 表达已回收（declaredResolved）。
    const payoffChapter = r.payoff_chapter != null ? Number(r.payoff_chapter) : undefined
    return {
      id: String(r.id),
      setup: meta.setup,
      chapter: r.chapter_no,
      plan: options.plan ?? meta.plan,
      tier: options.tier ?? meta.tier,
      ...(resolved ? { status: '已回收', ...(payoffChapter != null ? { payoffChapter } : {}) } : { status: 'laid' }),
    }
  })

  const result = analyzeThreads({ threads, currentChapter, staleAfter: options.staleAfter })
  return { ...result, novelId, currentChapter }
}
