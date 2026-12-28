// 战役八（D177）：整本书级 next-action 聚合——按当前阶段返回唯一主行动 + 阻塞项。
// 单章判定复用 settle/prewrite.computeChapterState（同一函数，不写两份）；只给命令入口名/参数，不在本 API 内跑重链路。
import type { DatabaseSync } from 'node:sqlite'
import { computeChapterState } from '../settle/prewrite'
import { getChapterStage } from '../settle/stage'

export type NovelFlowStage = 'build' | 'outline' | 'draft' | 'review' | 'polish' | 'settle' | 'export'

export interface NovelNextAction {
  key: string
  label: string
  reason: string
  tab: string
  chapterId: number | null
}
export interface NextActionBlocker { code: string; message: string; fixHint: string; tab: string; chapterId: number | null }
export interface NovelNextActionResult {
  ok: true
  novelId: number
  stage: NovelFlowStage
  flowOrder: NovelFlowStage[]
  activeChapterId: number | null
  activeChapterTitle: string
  totalChapters: number
  settledChapters: number
  nextAction: NovelNextAction
  blockers: NextActionBlocker[]
  warningCount: number
  command: { name: string; chapterId: number | null; tab: string; note: string }
}

export const FLOW_ORDER: NovelFlowStage[] = ['build', 'outline', 'draft', 'review', 'polish', 'settle', 'export']

function mapStage(key: string, chapterStage: string): NovelFlowStage {
  if (key === 'outline' || key === 'generate') return key === 'generate' ? 'draft' : 'outline'
  if (key === 'write') return 'draft'
  if (key === 'review' || key === 'decide-blocking') return 'review'
  if (key === 'polish-or-settle') return chapterStage === 'reviewed' ? 'polish' : 'settle'
  if (key === 'settle') return 'settle'
  if (key === 'export') return 'export'
  return 'outline'
}

export function computeNovelNextAction(db: DatabaseSync, novelId: number): NovelNextActionResult {
  const novel = db.prepare('SELECT id, title FROM novel WHERE id = ?').get(novelId) as { id: number; title: string } | undefined
  if (!novel) throw Object.assign(new Error('书不存在'), { status: 404, expose: true })
  const chapters = db.prepare('SELECT id, title FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ id: number; title: string }>
  const totalChapters = chapters.length
  if (totalChapters === 0) {
    return {
      ok: true, novelId, stage: 'build', flowOrder: FLOW_ORDER,
      activeChapterId: null, activeChapterTitle: '', totalChapters: 0, settledChapters: 0,
      nextAction: { key: 'build-book', label: '先建立书核与章节规划', reason: '尚未创建任何章节', tab: 'bookCore', chapterId: null },
      blockers: [{ code: 'NO_CHAPTERS', message: '还没有章节规划', fixHint: '到「书核 / 卷章规划」建立卷纲并生成章节清单', tab: 'bookCore', chapterId: null }],
      warningCount: 0,
      command: { name: 'build-book', chapterId: null, tab: 'bookCore', note: '先建卷纲与章节，再回到写作' }
    }
  }
  const settled = chapters.filter((c) => getChapterStage(db, c.id).stage === 'settled')
  const pending = chapters.find((c) => getChapterStage(db, c.id).stage !== 'settled')
  const active = pending ?? chapters[chapters.length - 1]
  const state = computeChapterState(db, novelId, active.id)
  const blockers: NextActionBlocker[] = state.precheck.items
    .filter((i) => i.level === 'block')
    .map((i) => ({ code: i.code, message: i.message, fixHint: i.fixHint, tab: i.tab, chapterId: active.id }))
  const warningCount = state.precheck.warnings

  if (!pending) {
    return {
      ok: true, novelId, stage: 'export', flowOrder: FLOW_ORDER,
      activeChapterId: active.id, activeChapterTitle: active.title ?? '', totalChapters, settledChapters: settled.length,
      nextAction: { key: 'export', label: '全部章节已沉淀 · 检查发布格式并导出', reason: `已沉淀 ${settled.length}/${totalChapters} 章`, tab: 'versions', chapterId: active.id },
      blockers, warningCount,
      command: { name: 'export', chapterId: active.id, tab: 'versions', note: '先跑发布格式检查（阻断项清零）再导出' }
    }
  }

  return {
    ok: true, novelId,
    stage: mapStage(state.nextAction.key, state.stage),
    flowOrder: FLOW_ORDER,
    activeChapterId: active.id,
    activeChapterTitle: active.title ?? '',
    totalChapters,
    settledChapters: settled.length,
    nextAction: { ...state.nextAction, chapterId: active.id },
    blockers,
    warningCount,
    command: {
      name: state.nextAction.key, chapterId: active.id, tab: state.nextAction.tab,
      note: '仅给出下一步入口与参数；由客户端/任务队列触发，不在本接口内执行重链路'
    }
  }
}
