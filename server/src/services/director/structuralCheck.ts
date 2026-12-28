/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * director/structuralCheck.ts —— 自动导演后置校验：把 P1–P4 的确定性检查接进导演 ready 收尾。
 *
 * P5 迁移：不另起导演链/不新增 LLM 阶段，只在 ready 前跑一次只读结构预检，
 * 把时间线 / 设定 / 关系 / 对白 / 长程结构 / 伏笔 六路确定性报告汇总成 verdict。
 * 纪律：只读（SELECT + 纯函数）、零模型调用、同书同结果。
 *
 * P1-2 修复（体检）：
 *  - 判定改成显式 if（原 LORE 三元嵌套逻辑易错）；
 *  - 未分析/无数据 → SKIP（不再伪装成 PASS）；
 *  - RELATION 消费关系告警（关系矛盾标签 / 称谓漂移）而不是恒 PASS。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeNovelTimeline } from '../consistency/novelTimeline'
import { analyzeNovelLore } from '../consistency/novelLore'
import { analyzeNovelRelation } from '../consistency/novelRelation'
import { analyzeNovelDialogue } from '../consistency/novelDialogue'
import { analyzeNovelForeshadow } from '../consistency/novelForeshadow'
import { analyzeNovelArc } from '../consistency/novelArc'

export type PrecheckVerdict = 'BLOCK' | 'WARN' | 'PASS' | 'SKIP'

export interface PrecheckCheck {
  code: string
  level: PrecheckVerdict
  detail: string
}

export interface StructuralPrecheckResult {
  novelId: number
  verdict: PrecheckVerdict
  summary: { chapters: number; block: number; warn: number; skip: number }
  checks: PrecheckCheck[]
  timeline: ReturnType<typeof analyzeNovelTimeline>
  lore: ReturnType<typeof analyzeNovelLore>
  relation: ReturnType<typeof analyzeNovelRelation>
  dialogue: ReturnType<typeof analyzeNovelDialogue>
  arc: ReturnType<typeof analyzeNovelArc>
  foreshadow: ReturnType<typeof analyzeNovelForeshadow>
  report: string
}

function countBlock(items: Array<{ level?: string }>): number {
  return items.filter((x) => x.level === 'block' || x.level === 'BLOCK').length
}

export function runStructuralPrecheck(db: DatabaseSync, novelId: number): StructuralPrecheckResult {
  const timeline = analyzeNovelTimeline(db, novelId)
  const lore = analyzeNovelLore(db, novelId)
  const relation = analyzeNovelRelation(db, novelId)
  const dialogue = analyzeNovelDialogue(db, novelId)
  const arc = analyzeNovelArc(db, novelId)
  const foreshadow = analyzeNovelForeshadow(db, novelId)

  const checks: PrecheckCheck[] = []
  const push = (code: string, level: PrecheckVerdict, detail: string): void => { checks.push({ code, level, detail }) }

  // 时间线
  const tBlock = countBlock(timeline.conflicts)
  if (timeline.checkedChapters === 0) push('TIMELINE', 'SKIP', '时间线：无章节正文（跳过）')
  else if (tBlock) push('TIMELINE', 'BLOCK', `时间线硬伤 ${tBlock} 处`)
  else push('TIMELINE', timeline.conflicts.length ? 'WARN' : 'PASS', `时间线审计 ${timeline.conflicts.length} 条提示/告警`)

  // 设定
  const lBlock = countBlock(lore.rankConflicts ?? [])
  const loreGroups = lore.groups?.length ?? 0
  const loreSuspects = lore.suspects?.length ?? 0
  const loreLate = lore.brief?.stats.late ?? 0
  const loreNever = lore.brief?.stats.never ?? 0
  const loreDetail = `设定一致性：异写 ${loreGroups} 组 / 疑似 ${loreSuspects} 项${lBlock ? ` / 等级矛盾 ${lBlock}` : ''}`
  if (!lore.ok) push('LORE', 'SKIP', '设定一致性：无章节正文（跳过）')
  else if (lBlock) push('LORE', 'BLOCK', loreDetail)
  else if (loreGroups || loreSuspects || loreLate || loreNever) push('LORE', 'WARN', loreDetail)
  else push('LORE', 'PASS', loreDetail)

  // 人物关系：消费关系告警（关系矛盾标签 / 称谓漂移）
  if (!relation.ok) {
    push('RELATION', 'SKIP', '人物关系：没有可用人物名单（跳过）')
  } else {
    const conflictTags = (relation.attitudePairs ?? []).reduce((n, p) => n + (p.tags?.length ?? 0), 0)
    const drifted = (relation.appellations ?? []).filter((a) => Math.abs(a.shift) >= 0.5).length
    const relDetail = `人物关系：${relation.characters?.length ?? 0} 人 / 配对 ${relation.pairs?.length ?? 0} 对${conflictTags ? ` / 矛盾标签 ${conflictTags}` : ''}${drifted ? ` / 称谓漂移 ${drifted}` : ''}`
    push('RELATION', conflictTags || drifted ? 'WARN' : 'PASS', relDetail)
  }

  // 对白
  if (dialogue.level === 'none') push('DIALOGUE', 'SKIP', '对白工程：没有可分析的引语（跳过）')
  else push('DIALOGUE', dialogue.level === 'high' ? 'WARN' : 'PASS',
    `对白工程：判定 ${dialogue.level}（引语 ${dialogue.summary.quotes} 条，可归属率 ${(dialogue.summary.resolvedRatio * 100).toFixed(0)}%）`)

  // 长程结构
  if (arc.checkedChapters === 0) {
    push('ARC', 'SKIP', '长程结构：无章节正文（跳过）')
  } else {
    const tensionViol = arc.tension.violations.length
    const presenceProblems = arc.presence.problems.length
    const arcDetail = `长程结构：张力问题 ${tensionViol} 条 / 在场问题 ${presenceProblems} 条`
    if (arc.strands && countBlock(arc.strands.violations)) push('ARC', 'BLOCK', arcDetail)
    else push('ARC', tensionViol || presenceProblems ? 'WARN' : 'PASS', arcDetail)
  }

  // 伏笔
  if ((foreshadow.open ?? 0) + (foreshadow.closed ?? 0) === 0) {
    push('FORESHADOW', 'SKIP', '伏笔：没有伏笔记录（跳过）')
  } else {
    const fBlock = countBlock(foreshadow.problems ?? [])
    const fsDetail = `伏笔：未收 ${foreshadow.open} / 已收 ${foreshadow.closed}${foreshadow.problems?.length ? ` / 问题 ${foreshadow.problems.length}` : ''}`
    if (fBlock) push('FORESHADOW', 'BLOCK', fsDetail)
    else push('FORESHADOW', foreshadow.problems?.length ? 'WARN' : 'PASS', fsDetail)
  }

  const block = checks.filter((c) => c.level === 'BLOCK').length
  const warn = checks.filter((c) => c.level === 'WARN').length
  const skip = checks.filter((c) => c.level === 'SKIP').length
  const verdict: PrecheckVerdict = block ? 'BLOCK' : warn ? 'WARN' : 'PASS'

  const lines = [
    `全书结构预检（第 1–${timeline.checkedChapters} 章，判定 ${verdict}）`,
    ...checks.map((c) => `  [${c.level}] ${c.code}：${c.detail}`),
  ]

  return {
    novelId,
    verdict,
    summary: { chapters: timeline.checkedChapters, block, warn, skip },
    checks,
    timeline, lore, relation, dialogue, arc, foreshadow,
    report: lines.join('\n'),
  }
}
