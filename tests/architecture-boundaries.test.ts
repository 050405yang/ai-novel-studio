// B0 架构边界基线：只读扫描路由源码，记录高成本端点的当前安全策略。
// 这里不修改运行时行为；未限流项必须显式列在 pending 清单，避免基线因新增守护测试无故变红。
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

type RoutePolicy = 'rate-limit' | 'job-queue' | 'pending-rate-limit'

type RouteBoundary = {
  file: string
  method: 'get' | 'post' | 'patch' | 'delete'
  route: string
  costSignal: string
  policy: RoutePolicy
  limiterFactory?: 'createLlmPostLimit'
  pendingReason?: string
}

/**
 * 高成本/有状态端点的人工维护清单。
 *
 * - rate-limit：路由声明必须显式挂载 limiter。
 * - job-queue：HTTP 层只入队，不应在请求内直接跑重型执行器。
 * - pending-rate-limit：当前基线已识别但尚未补 route-level limiter；
 *   先保留显式记录，B1 再逐项收敛，不能用“全仓存在 rateLimit”假装已覆盖。
 */
const ROUTE_BOUNDARIES: RouteBoundary[] = [
  // 已有 route-level limiter 的代表性端点。
  { file: 'server/src/routes/consistency.ts', method: 'get', route: '/:novelId/consistency/timeline', costSignal: 'analyzeNovelTimeline', policy: 'rate-limit' },
  { file: 'server/src/routes/materials.ts', method: 'post', route: '/hotspots/collect', costSignal: 'collectLimit', policy: 'rate-limit' },
  { file: 'server/src/routes/craft.ts', method: 'post', route: '/:novelId/craft/impact-analysis', costSignal: 'impactLimit', policy: 'rate-limit' },
  { file: 'server/src/routes/review.ts', method: 'post', route: '/:novelId/review/run', costSignal: 'writeLimit', policy: 'rate-limit' },
  { file: 'server/src/routes/knowledge.ts', method: 'post', route: '/:novelId/knowledge/rules', costSignal: 'writeLimit', policy: 'rate-limit' },

  // 任务型入口：只允许排队，执行面由 scheduler/executor 接管。
  { file: 'server/src/routes/automation.ts', method: 'post', route: '/:novelId/director/run', costSignal: 'enqueueDirectorJob', policy: 'job-queue' },
  { file: 'server/src/routes/automation.ts', method: 'post', route: '/:novelId/produce', costSignal: 'enqueueProductionJob', policy: 'job-queue' },
  { file: 'server/src/routes/automation.ts', method: 'post', route: '/:novelId/debts/fix', costSignal: 'enqueueDebtFixJob', policy: 'job-queue' },
  { file: 'server/src/routes/solutions.ts', method: 'post', route: '/solutions/:id/produce-book', costSignal: 'enqueueProductionJob', policy: 'job-queue' },
  { file: 'server/src/routes/solutions.ts', method: 'post', route: '/solutions/:id/produce-chapter', costSignal: 'enqueueTypedJob', policy: 'job-queue' },

  // B1 待处理清单：测试只要求“端点存在 + 缺口显式记录”，暂不改变基线行为。
  { file: 'server/src/routes/worlds.ts', method: 'post', route: '/:novelId/world/generate', costSignal: 'callLlmJson', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/worlds.ts', method: 'post', route: '/:novelId/characters/generate', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '角色两批 extraction 调用，尚未挂 route-level limiter' },
  { file: 'server/src/routes/novels.ts', method: 'post', route: '/:id/directions', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '方向方案生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/novels.ts', method: 'post', route: '/:id/titles', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '书名组生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/novels.ts', method: 'post', route: '/:id/framing', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '项目设定生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/novels.ts', method: 'post', route: '/:id/framing/field', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '字段重写生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/novels.ts', method: 'post', route: '/:id/macro', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '故事宏观规划生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/volumes.ts', method: 'post', route: '/:novelId/volumes/generate', costSignal: 'callLlmJson', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/volumes.ts', method: 'post', route: '/:novelId/volumes/:volId/beats/generate', costSignal: 'callLlmJson', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/volumes.ts', method: 'post', route: '/:novelId/volumes/:volId/chapters/generate', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '卷内章节清单生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/volumes.ts', method: 'post', route: '/:novelId/chapters/:chapterId/refine', costSignal: 'refineOne', policy: 'pending-rate-limit', pendingReason: '单章细化调用 planner/LLM，尚未挂 route-level limiter' },
  { file: 'server/src/routes/chapters/generate.ts', method: 'post', route: '/:novelId/chapters/:chapterId/generate', costSignal: 'generateChapter', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/chapters/generate.ts', method: 'post', route: '/:novelId/chapters/:chapterId/candidates', costSignal: 'generateChapterCandidates', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/chapters/review.ts', method: 'post', route: '/:novelId/chapters/:chapterId/review', costSignal: 'callLlmJson', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/chapters/review.ts', method: 'post', route: '/:novelId/chapters/:chapterId/fix', costSignal: 'fixChapterOnce', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/chapters/review.ts', method: 'post', route: '/:novelId/chapters/:chapterId/proofread', costSignal: 'callLlmJson', policy: 'rate-limit', limiterFactory: 'createLlmPostLimit' },
  { file: 'server/src/routes/chapters/backfill.ts', method: 'post', route: '/:novelId/chapters/:chapterId/backfill', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '状态回灌 extraction 调用，尚未挂 route-level limiter' },
  { file: 'server/src/routes/chapters/aiAction.ts', method: 'post', route: '/:novelId/chapters/:chapterId/ai-action', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '选区 AI 操作 extraction 调用，尚未挂 route-level limiter' },
  { file: 'server/src/routes/analysis.ts', method: 'post', route: '/:novelId/analysis', costSignal: 'runBookAnalysis', policy: 'pending-rate-limit', pendingReason: '拆书分析为高 CPU/IO 端点，尚未挂 route-level limiter' },
  { file: 'server/src/routes/analysis.ts', method: 'post', route: '/:novelId/analysis/character', costSignal: 'analyzeCharacter', policy: 'pending-rate-limit', pendingReason: '角色档案分析，尚未挂 route-level limiter' },
  { file: 'server/src/routes/analysis.ts', method: 'post', route: '/:novelId/analysis/evolution', costSignal: 'analyzeCharacterEvolution', policy: 'pending-rate-limit', pendingReason: '角色演变扫描，尚未挂 route-level limiter' },
  { file: 'server/src/routes/agents.ts', method: 'post', route: '/:novelId/team/review', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '三岗并行审校 + OOC 检测，尚未挂 route-level limiter' },
  { file: 'server/src/routes/prompts.ts', method: 'post', route: '/test', costSignal: 'callLlm', policy: 'pending-rate-limit', pendingReason: '提示词试跑会消耗模型额度，尚未挂 route-level limiter' },
  { file: 'server/src/routes/assets.ts', method: 'post', route: '/forge/generate', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '批量要素生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/assets.ts', method: 'post', route: '/assets/extract', costSignal: 'extractAsset', policy: 'pending-rate-limit', pendingReason: '资产 AI 提取，尚未挂 route-level limiter' },
  { file: 'server/src/routes/assets.ts', method: 'post', route: '/titles/generate', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '自由标题生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/solutions.ts', method: 'post', route: '/solutions/generate', costSignal: 'callLlmJson', policy: 'pending-rate-limit', pendingReason: '方案骨架生成，尚未挂 route-level limiter' },
  { file: 'server/src/routes/solutions.ts', method: 'post', route: '/solutions/:id/run', costSignal: 'runSolutionById', policy: 'pending-rate-limit', pendingReason: '方案试运行可能执行多个步骤，尚未挂 route-level limiter' },
  { file: 'server/src/routes/automation.ts', method: 'post', route: '/:novelId/hub/chat', costSignal: 'hubChat', policy: 'pending-rate-limit', pendingReason: 'Creative Hub 对话调用模型，尚未挂 route-level limiter' }
]

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function routeDeclaration(source: string, entry: RouteBoundary): string | undefined {
  const route = escapeRegExp(entry.route)
  const match = source.match(new RegExp(`router\\.${entry.method}\\(\\s*['"]${route}['"][^\\n]*`))
  return match?.[0]
}

describe('架构边界基线（B0）', () => {
  it('高成本端点清单中的每一项都仍对应现有路由与成本信号', () => {
    for (const entry of ROUTE_BOUNDARIES) {
      expect(existsSync(join(ROOT, entry.file)), `${entry.file} 应存在`).toBe(true)
      const source = read(entry.file)
      const declaration = routeDeclaration(source, entry)
      expect(declaration, `${entry.method.toUpperCase()} ${entry.route} 应在 ${entry.file} 注册`).toBeDefined()
      expect(source.includes(entry.costSignal), `${entry.file} 应保留成本信号 ${entry.costSignal}`).toBe(true)
    }
  })

  it('标记为 rate-limit 的端点必须在声明处挂载 limiter', () => {
    const protectedEntries = ROUTE_BOUNDARIES.filter((entry) => entry.policy === 'rate-limit')
    for (const entry of protectedEntries) {
      const source = read(entry.file)
      const declaration = routeDeclaration(source, entry) ?? ''
      expect(declaration, `${entry.method.toUpperCase()} ${entry.route} 缺少 route-level limiter`).toMatch(
        /,\s*(?:[A-Za-z_$][\w$]*Limit),/
      )
      if (entry.limiterFactory) {
        expect(source, `${entry.file} 应使用 ${entry.limiterFactory} 创建 limiter`).toContain(entry.limiterFactory)
      }
    }
  })

  it('标记为 job-queue 的端点必须只通过队列入口交付执行', () => {
    const queuedEntries = ROUTE_BOUNDARIES.filter((entry) => entry.policy === 'job-queue')
    for (const entry of queuedEntries) {
      const source = read(entry.file)
      expect(source, `${entry.file} 应调用 ${entry.costSignal}`).toContain(entry.costSignal)
      expect(source, `${entry.file} 不应直接导入重型 pipeline`).not.toMatch(
        /from ['"].*\/(?:director|production)\/pipeline['"]/
      )
    }
  })

  it('未限流端点必须有显式 pending 记录（B1 逐项收敛，不以假绿掩盖缺口）', () => {
    const pending = ROUTE_BOUNDARIES.filter((entry) => entry.policy === 'pending-rate-limit')
    expect(pending.length).toBeGreaterThan(0)
    expect(pending.every((entry) => Boolean(entry.pendingReason?.trim()))).toBe(true)
    expect(new Set(pending.map((entry) => `${entry.method}:${entry.file}:${entry.route}`)).size).toBe(pending.length)
  })

  it('路由安全清单本身保持可读：每项只表达一个策略', () => {
    for (const entry of ROUTE_BOUNDARIES) {
      expect(['rate-limit', 'job-queue', 'pending-rate-limit']).toContain(entry.policy)
      if (entry.policy === 'pending-rate-limit') expect(entry.pendingReason).toBeTruthy()
    }
  })
})
