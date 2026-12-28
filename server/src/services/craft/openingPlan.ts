// 战役七（D176）：开篇套路表 + 黄金三章规划（确定性生成、可保存）
// 套路命名/要点自写；思路参考 oh-story flow-opening-plan（MIT）与 Pagekin 首章模板（GPL，仅思路，未复制）。
import type { DatabaseSync } from 'node:sqlite'
import { getLengthPolicy } from '../bookCore/contracts'
import { HOOK_TYPES, listHookTypes } from '../../data/hookTypes'

export interface OpeningTemplate {
  id: string
  name: string
  premise: string
  beats: [string, string, string]
  genres: string[]
  caution: string
}
export const OPENING_TEMPLATES: OpeningTemplate[] = [
  { id: 'crisis_cold', name: '冷开场危机', premise: '先把主角丢进正在发生的危险/异常，再补人物与目标。', beats: ['危机落到主角身上，给出眼前阻碍', '主角做出第一次应对并暴露代价', '危机暂解但更大对手/规则露头'], genres: ['都市', '悬疑', '末世', '无限流'], caution: '别用旁白解释世界观，先让动作发生。' },
  { id: 'power_reveal', name: '亮牌反转', premise: '先亮出金手指或身份底牌，立刻用处境反转制造落差。', beats: ['亮出能力/身份并给一次小规模兑现', '被低估或受辱，埋下反击理由', '用底牌打出第一次翻盘，同时留下新限制'], genres: ['系统', '爽文', '女频逆袭', '都市'], caution: '亮牌后必须有代价或限制，避免开局无敌。' },
  { id: 'goal_push', name: '目标驱动', premise: '主角目标明确，阻碍具体，三章内第一次付出代价。', beats: ['主角说出/做出目标选择', '阻碍正面压上来，旧办法失效', '为目标付出代价，得到第一条线索或盟友'], genres: ['玄幻', '成长', '仙侠', '竞技'], caution: '目标要可验证，不要只写“变强”。' },
  { id: 'mystery_hook', name: '悬念谜题', premise: '抛一个核心谜题，三章内给线索、危险与一次错误答案。', beats: ['出现无法解释的异常/谜题', '主角追线索，第一次碰壁或遇险', '拿到关键线索，谜题范围扩大'], genres: ['悬疑', '推理', '年代', '无限流'], caution: '每章至少推进一条线索，不能只堆氛围。' }
]
export function getOpeningTemplate(id: string): OpeningTemplate | undefined {
  return OPENING_TEMPLATES.find((t) => t.id === id)
}
export interface OpeningChapterPlan {
  chapterNo: number
  chapterId: number | null
  title: string
  positioning: string
  mustInclude: string[]
  openingHookType: string
  endingHookType: string
  wordTarget: number
  conflictLevel: number
}
export interface OpeningPlanData {
  templateId: string
  templateName: string
  generatedAt: string
  chapters: OpeningChapterPlan[]
}
export interface OpeningPlanResponse {
  ok: true
  novelId: number
  saved: boolean
  plan: OpeningPlanData | null
  templates: OpeningTemplate[]
  hookTypes: ReturnType<typeof listHookTypes>
  suggestions: Array<{ code: string; message: string }>
}

interface NovelLite { title: string; framing_json: string; opening_plan_json?: string }
function parseObj(raw: unknown): Record<string, unknown> {
  try { const v = typeof raw === 'string' ? JSON.parse(raw) : raw; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {} } catch { return {} }
}
function err(message: string, status = 400): Error { return Object.assign(new Error(message), { status }) }

export function buildOpeningPlanData(db: DatabaseSync, novelId: number, templateId: string): OpeningPlanData {
  const novel = db.prepare('SELECT title, framing_json FROM novel WHERE id = ?').get(novelId) as NovelLite | undefined
  if (!novel) throw err('作品不存在', 404)
  const tpl = getOpeningTemplate(templateId)
  if (!tpl) throw err(`未知开篇套路：${templateId}`)
  const framing = parseObj(novel.framing_json)
  const lp = getLengthPolicy(db, novelId)
  const chapters = db.prepare(
    `SELECT c.id, c.title FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
     WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 999999), c.id LIMIT 3`
  ).all(novelId) as Array<{ id: number; title: string }>
  const closeTypes = HOOK_TYPES.filter((t) => t.side === 'close' && t.id !== 'none').map((t) => t.id)
  const openTypes = HOOK_TYPES.filter((t) => t.side === 'open').map((t) => t.id)
  const genre = String(framing.genre ?? '') || '未定题材'
  const chaptersPlan: OpeningChapterPlan[] = [0, 1, 2].map((i) => {
    const row = chapters[i]
    return {
      chapterNo: i + 1, chapterId: row?.id ?? null,
      title: row?.title || `第${i + 1}章（规划）`,
      positioning: tpl.beats[i],
      mustInclude: i === 0 ? [tpl.beats[0], `题材钩子：${genre}`] : [tpl.beats[i]],
      openingHookType: openTypes[i % openTypes.length],
      endingHookType: closeTypes[(i + 1) % closeTypes.length],
      wordTarget: lp.target, conflictLevel: i === 0 ? 3 : i === 1 ? 2 : 4
    }
  })
  return { templateId: tpl.id, templateName: tpl.name, generatedAt: new Date().toISOString(), chapters: chaptersPlan }
}

export function saveOpeningPlan(db: DatabaseSync, novelId: number, templateId: string): OpeningPlanData {
  const plan = buildOpeningPlanData(db, novelId, templateId)
  db.prepare("UPDATE novel SET opening_plan_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(plan), novelId)
  return plan
}

export function getOpeningPlan(db: DatabaseSync, novelId: number): OpeningPlanResponse {
  const novel = db.prepare('SELECT opening_plan_json FROM novel WHERE id = ?').get(novelId) as NovelLite | undefined
  if (!novel) throw err('作品不存在', 404)
  const raw = parseObj(novel.opening_plan_json)
  const plan = Array.isArray(raw.chapters) ? (raw as unknown as OpeningPlanData) : null
  const suggestions: Array<{ code: string; message: string }> = []
  if (!plan) suggestions.push({ code: 'OPENING_PLAN_MISSING', message: '尚未生成开篇规划——选择一种开篇套路生成前三章规划' })
  else if (plan.chapters.some((c) => c.chapterId == null)) suggestions.push({ code: 'OPENING_PLAN_NEEDS_CHAPTERS', message: '前三章尚未建齐——先建章再重新生成规划以绑定章节' })
  if (!plan) suggestions.push({ code: 'TEMPLATE_HINT', message: `可选套路：${OPENING_TEMPLATES.map((t) => t.name).join(' / ')}` })
  return { ok: true, novelId, saved: Boolean(plan), plan, templates: OPENING_TEMPLATES, hookTypes: listHookTypes(), suggestions }
}

// APPEND_OPENING
