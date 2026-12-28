import type {
  BeatData,
  ChapterSummary,
  CharacterData,
  NovelDetail,
  NovelStats,
  NovelSummary,
  PublishCheckData,
  SearchResults,
  VersionDiffInfo,
  VolumeData,
  WorldData
} from './types'
import type { OpeningPreferences } from '../../shared/src/openingCheck'

let cachedBaseUrl: string | null = null

export function getApiBaseUrl(): string {
  if (cachedBaseUrl) return cachedBaseUrl
  return 'http://127.0.0.1:3000/api'
}

export function setApiBaseUrl(url: string): void {
  cachedBaseUrl = url
}

// P20（S1）：本地 API 鉴权 token（Electron renderer 经 preload 注入；浏览器调试为空则跳过）
export function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (typeof window !== 'undefined') {
    const token = (window as unknown as { novelStudio?: { serverToken?: string } })?.novelStudio?.serverToken
    if (token) h['X-App-Token'] = token
  }
  return h
}

// P20（C3）：客户端超时分级——普通 30s；AI 同步长任务 120s（服务端 OpenAI 超时 120-300s）
const DEFAULT_TIMEOUT = 30_000
const LONG_TIMEOUT = 120_000

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string, public readonly currentContent?: string) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function apiFetch(path: string, init?: RequestInit): Promise<unknown> {
  // v0.9.0（审查 M4）：合并 headers 而非覆盖——此前 `...init` 在 init.headers 存在时
  // 会整体覆盖 authHeaders()（丢 X-App-Token / Content-Type）
  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT)
  })
  const body = (await res.json().catch(() => null)) as { error?: string; code?: string; currentContent?: string } | null
  if (!res.ok) throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body?.code, body?.currentContent)
  return body
}

async function j<T>(path: string, init?: RequestInit, timeout = DEFAULT_TIMEOUT): Promise<T> {
  // v0.17.0（审查 A1/A26）：合并 headers 而非被 `...init` 覆盖（丢 X-App-Token/Content-Type）；去掉无意义别名
  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(timeout)
  })
  const body = (await res.json().catch(() => null)) as { error?: string; code?: string; currentContent?: string } | null
  if (!res.ok) throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body?.code, body?.currentContent)
  return body as T
}

// AI 长任务专用（120s 超时，防幻象失败）
function js<T>(path: string, init?: RequestInit): Promise<T> {
  return j<T>(path, init, LONG_TIMEOUT)
}

// v0.23.1（批次 D1/D2）：job 轮询等待——入队型重型端点（方案生产/批量细化）迁 job 队列后，
// 前端以 2s 轮询 /jobs 直至终态（done/failed/cancelled）；15 分钟兜底超时
export type ReviewDispositionKey = 'pending' | 'fixed' | 'retained' | 'proposal'

export interface ReviewFindingData {
  id: number
  roundId: number
  novelId: number
  chapterId: number | null
  chapterNo: number | null
  module: string
  code: string
  severity: 'block' | 'warn' | 'info'
  blocking: boolean
  message: string
  quote: string
  fixHint: string
  disposition: ReviewDispositionKey
  reason: string
  decisionNote?: string
  inherited: boolean
  stale?: boolean
  source?: string
  uncertainty?: string
  suggestedReturn?: string
  materialVersion?: string
  completeness?: string
  findingId?: string
  stableFactKey?: string
  sectionRef?: string
  status?: string
  origin?: string
  authorReopened?: boolean
  followUp?: string
  verdict?: 'APPROVE' | 'CONCERNS' | 'REJECT'
  createdAt: string
  updatedAt: string
}

export interface ReviewRoundData {
  id: number
  novelId: number
  chapterId: number | null
  chapterNo: number | null
  fingerprint: string
  strict: boolean
  status: string
  counts: Record<string, number>
  createdAt: string
  updatedAt: string
  findings: ReviewFindingData[]
  roundLimit?: number
  roundCount?: number
  stale?: boolean
  verdict?: 'APPROVE' | 'CONCERNS' | 'REJECT'
  veto?: Array<{ key: string; label: string; hit: boolean; quote?: string; note?: string }>
  rubricScores?: Record<string, number | null>
  layers?: VerdictLayersData
}

// 战役九（D178）：审读结论三层口径（启发式观察 / 确定性门禁 / 语义结论）
export interface VerdictLayersData {
  heuristic: { score: number | null; scope: 'heuristic_observation'; note: string }
  gate: { pass: boolean; blocking: boolean; issues: unknown[]; scope: 'deterministic_gate' }
  semantic: { verdict: string | null; scope: 'semantic_review' }
  blocking: boolean
  blockingReason: string
}

// 战役九（D178）：读者视角独立审读（只读正文，不触发自动修）
export interface ReaderPerspectiveData {
  wouldContinue: boolean | null
  dropPoints: Array<{ chapterNo: number; quote: string; why: string }>
  wantNext: string[]
  scores: { attraction: number | null; emotion: number | null; curiosity: number | null; payoff: number | null }
  oneLiner: string
  complaints: string[]
  praise: string[]
  degraded: boolean
}
export interface ReaderConsensusItem { chapterNo: number; perspectives: string[]; priority: 'P1' | 'P2' | 'P3' }
export interface ReaderReviewResponse {
  ok: boolean
  review: ReaderPerspectiveData
  findings: unknown[]
  droppedQuotes?: Array<{ chapterNo: number; quote: string; reason: string }>
  degraded: boolean
  consensus: ReaderConsensusItem[]
  coverage?: { level: string; label: string }
}

export interface ReviewConfirmationData {
  id: number; novelId: number; chapterId: number; findingId: string; action: 'apply' | 'ignore' | 'waive'
  origin: string; authorReopened: boolean; followUp: string; reason: string; contentHash: string
  staleNeedsReview: boolean; createdAt: string; updatedAt: string
}

export interface RevisionContractIssue { code: string; message: string; index?: number }
export interface RevisionPreviewData {
  ok: boolean; chapterId?: number; errors: RevisionContractIssue[]
  units: Array<{ index: number; text: string }>
  before: string; after: string; changed: boolean
  fidelity: { ok: boolean; checkedNames: number; missingNames: string[]; missingQuotes: string[]; changedNumbers: Array<{ before: string; after: string }> }
  length: { before: number; after: number; ratio: number; inRange: boolean; minRatio: number; maxRatio: number }
  applied: Array<{ target: number; action: string; text?: string }>
  skipped: Array<{ target: number; reason: string; evidence?: string }>
  diff: { lines: Array<{ type: string; text: string }>; added?: number; removed?: number }
  contentHash?: string
}

export interface MemoryEntryData {
  id: number
  owner: 'author' | 'book'
  novelId: number
  kind: string
  text: string
  source: string
  chapterId: number | null
  status: string
  note: string
  createdAt: string
  updatedAt: string
}

export interface JobTerminal {
  id: number
  type: string
  status: string
  progress: number
  result: Record<string, unknown> | null
  error: string | null
}

export async function waitForJob(
  jobId: number,
  onTick?: (job: { status: string; progress: number }) => void
): Promise<JobTerminal> {
  const deadline = Date.now() + 15 * 60 * 1000
  for (;;) {
    const d = await j<{ jobs: Array<JobTerminal> }>('/jobs')
    const job = d.jobs.find((x) => x.id === jobId)
    if (job) {
      onTick?.(job)
      if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return job
    }
    if (Date.now() > deadline) throw new Error('任务等待超时（15 分钟）——请到任务中心查看状态')
    await new Promise((r) => setTimeout(r, 2000))
  }
}

export const novelApi = {
  list: (): Promise<{ novels: NovelSummary[] }> => j('/novels'),
  create: (inspiration: string, title?: string, constraints?: NovelDetail['constraints']): Promise<{ id: number; title?: string }> =>
    j('/novels', { method: 'POST', body: JSON.stringify({ inspiration, constraints, ...(title?.trim() ? { title: title.trim() } : {}) }) }),
  detail: (id: number): Promise<{ novel: NovelDetail }> => j(`/novels/${id}`),
  patch: (id: number, patch: Record<string, unknown>): Promise<{ ok: boolean }> =>
    j(`/novels/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (id: number): Promise<{ ok: boolean }> => j(`/novels/${id}`, { method: 'DELETE' }),
  directions: (id: number, directionId?: string): Promise<{ directions: NovelDetail['direction'] }> =>
    js(`/novels/${id}/directions`, { method: 'POST', body: JSON.stringify(directionId ? { directionId } : {}) }),
  titles: (id: number, direction: unknown): Promise<{ titles: string[] }> =>
    js(`/novels/${id}/titles`, { method: 'POST', body: JSON.stringify({ direction }) }),
  framing: (id: number, body: { title?: string; direction?: unknown; notes?: string }): Promise<{ framing: Record<string, unknown> }> =>
    js(`/novels/${id}/framing`, { method: 'POST', body: JSON.stringify(body) }),
  // P13 G7：字段级 AI 重写
  framingField: (id: number, field: string): Promise<{ framing: Record<string, unknown> }> =>
    js(`/novels/${id}/framing/field`, { method: 'POST', body: JSON.stringify({ field }) }),
  macro: (id: number): Promise<{ macro: Record<string, unknown> }> =>
    js(`/novels/${id}/macro`, { method: 'POST' }),
  exportUrl: (id: number, format: 'txt' | 'md' | 'epub' | 'docx', confirmWarnings = false): string =>
    `${getApiBaseUrl()}/novels/${id}/export?format=${format}${confirmWarnings ? '&confirmWarnings=true' : ''}`,
  // v1.0 后续（A5 导出预览）：整本书导出前的结构化预览数据
  exportPreview: (id: number): Promise<import('./types').ExportPreview> =>
    j(`/novels/${id}/export-preview`),
  // v1.0 后续（A1 多候选分支生成）：串行生成 N 份候选构想
  generateCandidates: (
    id: number,
    chapterId: number,
    count: number,
    include?: string[]
  ): Promise<{ candidates: Array<{ index: number; note: string; content: string; wordCount: number; versionId: number }> }> =>
    j(`/novels/${id}/chapters/${chapterId}/candidates${include && include.length > 0 ? `?include=${include.join(',')}` : ''}`, {
      method: 'POST',
      body: JSON.stringify({ count })
    }),

  // P11-3：流派管理
  genres: (novelId?: number): Promise<{ genres: Array<{ id: number; name: string; novelId: number | null; custom: boolean }> }> =>
    j(`/genres${novelId ? `?novelId=${novelId}` : ''}`),
  genreCreate: (name: string, novelId?: number): Promise<{ id: number; name: string }> =>
    j('/genres', { method: 'POST', body: JSON.stringify({ name, novelId: novelId ?? null }) }),

  // P12 A1：任务中心
  jobs: (): Promise<{ jobs: Array<{ id: number; type: string; status: string; progress: number; payload: Record<string, unknown>; result: Record<string, unknown>; error: string | null; createdAt: string; report?: { state: string; label: string; resumable: boolean; resumeHint: string; reason: string; report: string } }> }> =>
    j('/jobs'),
  jobRetry: (id: number, model?: string): Promise<{ ok: boolean }> =>
    j(`/jobs/${id}/retry`, { method: 'POST', body: JSON.stringify(model ? { model } : {}) }),
  jobCancel: (id: number): Promise<{ ok: boolean }> => j(`/jobs/${id}/cancel`, { method: 'POST' }),

  // P13 G1：换模型重试的模型清单（model-routes 去重）
  modelRoutes: (): Promise<{ routes: Array<{ model: string }> }> => j('/settings/model-routes'),

  world: (id: number): Promise<{ world: WorldData }> => j(`/novels/${id}/world`),
  worldPatch: (id: number, patch: Partial<WorldData>): Promise<{ ok: boolean }> =>
    j(`/novels/${id}/world`, { method: 'PATCH', body: JSON.stringify(patch) }),
  worldGenerate: (id: number, guidance?: string): Promise<{ manual: WorldData['manual']; factions: WorldData['factions']; map: WorldData['map'] }> =>
    js(`/novels/${id}/world/generate`, { method: 'POST', body: guidance ? JSON.stringify({ guidance }) : undefined }),

  characters: (id: number): Promise<{ characters: CharacterData[] }> => j(`/novels/${id}/characters`),
  characterCreate: (id: number, body: { name: string; profile?: Record<string, string>; status?: string }): Promise<{ id: number }> =>
    j(`/novels/${id}/characters`, { method: 'POST', body: JSON.stringify(body) }),
  characterPatch: (id: number, charId: number, patch: Record<string, unknown>): Promise<{ ok: boolean }> =>
    j(`/novels/${id}/characters/${charId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  characterDelete: (id: number, charId: number): Promise<{ ok: boolean }> =>
    j(`/novels/${id}/characters/${charId}`, { method: 'DELETE' }),
  charactersGenerate: (id: number, guidance?: string): Promise<{ characters: Array<Record<string, string>> }> =>
    js(`/novels/${id}/characters/generate`, { method: 'POST', body: guidance ? JSON.stringify({ guidance }) : undefined }),

  volumes: (id: number): Promise<{ volumes: VolumeData[] }> => j(`/novels/${id}/volumes`),
  volumesGenerate: (id: number, chaptersPerVolume: number, guidance?: string): Promise<{ volumes: unknown[] }> =>
    js(`/novels/${id}/volumes/generate`, { method: 'POST', body: JSON.stringify({ chaptersPerVolume, guidance }) }),
  // P13 G4：卷战略评审
  volumeCritique: (id: number, volId: number): Promise<{ critique: { score: number; risks: string[]; suggestion: string } }> =>
    js(`/novels/${id}/volumes/${volId}/critique`, { method: 'POST' }),
  volumeDelete: (id: number, volId: number): Promise<{ ok: boolean }> =>
    j(`/novels/${id}/volumes/${volId}`, { method: 'DELETE' }),
  // P23（N3）：手动创建卷
  volumeCreate: (id: number, title: string): Promise<{ id: number }> =>
    j(`/novels/${id}/volumes`, { method: 'POST', body: JSON.stringify({ title }) }),

  beats: (id: number, volId: number): Promise<{ beats: BeatData[] }> =>
    j(`/novels/${id}/volumes/${volId}/beats`),
  beatsGenerate: (id: number, volId: number, guidance?: string): Promise<{ beats: unknown[] }> =>
    js(`/novels/${id}/volumes/${volId}/beats/generate`, { method: 'POST', body: guidance ? JSON.stringify({ guidance }) : undefined }),

  chapters: (id: number): Promise<{ chapters: ChapterSummary[] }> => j(`/novels/${id}/chapters`),
  chapterDetail: (id: number, chapterId: number): Promise<{ chapter: ChapterSummary & { content: string } }> =>
    j(`/novels/${id}/chapters/${chapterId}`),
  chapterPatch: (id: number, chapterId: number, patch: Record<string, unknown>): Promise<{ ok: boolean; replayed?: boolean; currentContent?: string }> =>
    j(`/novels/${id}/chapters/${chapterId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  chaptersGenerate: (id: number, volId: number, guidance?: string): Promise<{ chapters: unknown[] }> =>
    js(`/novels/${id}/volumes/${volId}/chapters/generate`, { method: 'POST', body: guidance ? JSON.stringify({ guidance }) : undefined }),
  chapterRefine: (id: number, chapterId: number): Promise<{ goal: Record<string, unknown> }> =>
    js(`/novels/${id}/chapters/${chapterId}/refine`, { method: 'POST' }),
  // P12 A4：批量细化（范围 + 幂等续跑）——v0.23.1（批次 D2）：迁 job 队列，返回 jobId 由调用方轮询
  refineRange: (id: number, from: number, to: number): Promise<{ jobId: number }> =>
    js(`/novels/${id}/chapters/refine-range`, { method: 'POST', body: JSON.stringify({ from, to }) }),

  review: (id: number, chapterId: number): Promise<{ review: Record<string, unknown> }> =>
    js(`/novels/${id}/chapters/${chapterId}/review`, { method: 'POST' }),
  aiAction: (
    id: number,
    chapterId: number,
    body: { action: string; selection?: string; instruction?: string; cursorPosition?: number },
    // v0.21.0（审查 N2）：可选 AbortSignal（续写请求取消）
    signal?: AbortSignal
  ): Promise<{ action: string; isInsert: boolean; content: string; appliedAt?: number }> =>
    js(`/novels/${id}/chapters/${chapterId}/ai-action`, { method: 'POST', body: JSON.stringify(body), signal }),
  contextPreview: (id: number, chapterId: number): Promise<{ sections: Array<{ key: string; label: string; chars: number; tokens: number; source?: string; version?: string; completeness?: 'full' | 'partial' | 'empty' }>; totalTokens: number; budgetLimit: number }> =>
    j(`/novels/${id}/chapters/${chapterId}/context-preview`),
  versions: (id: number, chapterId: number): Promise<{ versions: Array<{ id: number; note: string; createdAt: string; wordCount: number; preview: string; role?: 'snapshot' | 'candidate' | 'selected'; pinned?: boolean }>; counts?: { total: number; snapshot: number; candidate: number; selected: number; pinned: number } }> =>
    j(`/novels/${id}/chapters/${chapterId}/versions`),
  createVersion: (id: number, chapterId: number, note?: string, content?: string): Promise<{ versionId: number }> =>
    j(`/novels/${id}/chapters/${chapterId}/versions`, { method: 'POST', body: JSON.stringify({ note, content }) }),
  // v0.9.0：修复乱码注释（此前 P20 U1 注释为编码损坏）
  // P20（U1）：版本详情 / 恢复
  chapterVersionDetail: (id: number, chapterId: number, versionId: number): Promise<{ version: { id: number; content: string; note: string; createdAt: string } }> =>
    j(`/novels/${id}/chapters/${chapterId}/versions/${versionId}`),
  chapterVersionRestore: (id: number, chapterId: number, versionId: number, mutation: { expectedContent: string; operationId: string }): Promise<{ content: string; wordCount: number; currentContent?: string; replayed?: boolean }> =>
    js(`/novels/${id}/chapters/${chapterId}/versions/${versionId}/restore`, { method: 'POST', body: JSON.stringify(mutation) }),
  // v0.24.2（F3）：版本对比当前（行级 diff）
  chapterVersionDiff: (id: number, chapterId: number, versionId: number): Promise<VersionDiffInfo> =>
    j(`/novels/${id}/chapters/${chapterId}/versions/${versionId}/diff`),
  // v0.24.2（F2）：书内全文检索
  search: (id: number, q: string): Promise<SearchResults> =>
    j(`/novels/${id}/search?q=${encodeURIComponent(q)}`),
  // v0.24.4（A3）：书级写作统计聚合
  novelStats: (id: number): Promise<NovelStats> => j(`/novels/${id}/stats`),
  setDailyGoal: (id: number, target: number | null): Promise<NovelStats['dailyGoal']> =>
    j(`/novels/${id}/daily-goal`, { method: 'PUT', body: JSON.stringify({ target }) }),
  // v0.24.4（B5）：伏笔/事实账本
  novelForeshadows: (id: number): Promise<{
    foreshadows: Array<{ id: number; content: string; status: string; chapterId: number | null; chapterTitle: string | null }>
    facts: Array<{ id: number; content: string; chapterId: number | null; chapterTitle: string | null }>
  }> => j(`/novels/${id}/foreshadows`),
  // P3-1 迁移（DSH 写作台一致性体检，只读零模型）：时间线/设定/关系/伏笔/对白/arc/文风/去味
  consistencyTimeline: (id: number): Promise<{ checkedChapters: number; report: string; conflicts: Array<{ code: string; level: string; chapter: number; detail: string; sentence?: string }> }> =>
    j(`/novels/${id}/consistency/timeline`, undefined, LONG_TIMEOUT),
  consistencyLore: (id: number): Promise<{ checkedChapters: number; report: string; groups?: unknown[] }> =>
    j(`/novels/${id}/consistency/lore`, undefined, LONG_TIMEOUT),
  consistencyRelation: (id: number): Promise<{ checkedChapters: number; report: string; pairs?: unknown[] }> =>
    j(`/novels/${id}/consistency/relation`, undefined, LONG_TIMEOUT),
  consistencyForeshadow: (id: number): Promise<{ checkedChapters: number; report: string; open: number; closed: number }> =>
    j(`/novels/${id}/consistency/foreshadow`, undefined, LONG_TIMEOUT),
  consistencyDialogue: (id: number): Promise<{ checkedChapters: number; report: string; level: string }> =>
    j(`/novels/${id}/consistency/dialogue`, undefined, LONG_TIMEOUT),
  consistencyArc: (id: number): Promise<{ checkedChapters: number; report: string }> =>
    j(`/novels/${id}/consistency/arc`, undefined, LONG_TIMEOUT),
  consistencyStyle: (id: number): Promise<{ checkedChapters: number; report: string; level: string }> =>
    j(`/novels/${id}/consistency/style`, undefined, LONG_TIMEOUT),
  // P3-7：统一问题清单（7 路确定性体检合并为可行动条目；带证据/改法提示）
  consistencyIssues: (id: number, q: { chapter?: number; chapterId?: number; level?: string; source?: string; limit?: number } = {}): Promise<{
    total: number
    issues: Array<{ id: string; source: string; code: string; level: 'block' | 'warn' | 'info'; chapter: number | null; chapterId?: number | null; message: string; quote?: string; fixHint: string; skill?: string; bookLevel?: boolean; deferred?: boolean; originalLevel?: 'block' | 'warn' | 'info' }>
    summary: { total: number; byLevel: Record<string, number>; bySource: Record<string, number> }
    earlyBook?: boolean
    earlyBookMinChapters?: number
    chapterCount?: number
  }> => {
    const p = new URLSearchParams()
    if (q.chapter !== undefined) p.set('chapter', String(q.chapter))
    if (q.chapterId !== undefined) p.set('chapterId', String(q.chapterId))
    if (q.level) p.set('level', q.level)
    if (q.source) p.set('source', q.source)
    if (q.limit) p.set('limit', String(q.limit))
    const qs = p.toString()
    return j(`/novels/${id}/consistency/issues${qs ? `?${qs}` : ''}`, undefined, LONG_TIMEOUT)
  },
  // P6-UI：去 AI 味工作台（只读确定性；指令清单 + 改写 brief + 三级强度）
  consistencyDeslop: (id: number, level?: 'light' | 'medium' | 'heavy', chapterId?: number): Promise<{
    ok: boolean
    novelId: number
    checkedChapters: number
    chapters: number
    families: Record<string, { hits: number; chapters: number }>
    instructions: Array<{ family: string; label: string; loss: string; fix: string; example: string; hits: number; chapters: number; evidence: string }>
    currentInstructions?: Array<{ family: string; label: string; loss: string; fix: string; example: string; hits: number; chapters: number; evidence: string; chapterId?: number; quote?: string }>
    passes: Array<{ no: number; name: string; rule: string }>
    protect: string[]
    level: { key: 'light' | 'medium' | 'heavy'; label: string; maxDelete: number; pass: string }
    brief: string
    report: string
  }> => {
    const q = new URLSearchParams()
    if (level) q.set('level', level)
    if (chapterId !== undefined) q.set('chapterId', String(chapterId))
    return j(`/novels/${id}/consistency/deslop${q.size ? `?${q}` : ''}`, undefined, LONG_TIMEOUT)
  },
  // 质检引擎：AI 味分项评分 + 章节体检（只读、零模型；分项带命中定位）
  consistencyQuality: (id: number, chapter?: number): Promise<{
    ok: boolean
    novelId: number
    checkedChapters: number
    avgNoAiScore: number
    byLevel: Record<string, number>
    chapters: Array<{
      chapter: number
      title: string
      noai: { score: number; level: string; chars: number; dims: Array<{ key: string; label: string; count: number; density: number; points: number; weight: number; detail: string }> }
      quality: {
        chars: number; paragraphs: number; sentences: number; avgParagraph: number; avgSentence: number
        sentenceCv: number; paragraphCv: number; dialogueRatio: number
        issues: Array<{ level: 'P1' | 'P2'; code: string; message: string; samples?: string[] }>
      }
    }>
    report: string
  }> => j(`/novels/${id}/consistency/quality${chapter !== undefined ? `?chapter=${chapter}` : ''}`, undefined, LONG_TIMEOUT),
  // 信息可见性知识层（规则/推导/审计/知识包/正文扫描）；只读报告 + 显式写入规则/认知行
  knowledgeReport: (id: number, chapter?: number): Promise<{
    ok: boolean
    novelId: number
    chapter: number
    rules: Array<Record<string, unknown>>
    groups: Record<string, string[]>
    problems: Array<{ code: string; row: number; message: string }>
    cognition: number
    derived: { rows: Array<{ character: string; info: string; scope: string; verdict: string; state: string }>; conflicts: Array<Record<string, unknown>> }
    audit: { ok: boolean; issues: Array<{ code: string; severity: string; message: string; info?: string }> }
    pack: { lines: string[]; text: string; restricted: number }
    scan: { ok: boolean; hits: Array<{ info: string; term: string; snippet: string; mustNotKnow: string[] }> }
  }> => j(`/novels/${id}/knowledge${chapter !== undefined ? `?chapter=${chapter}` : ''}`, undefined, LONG_TIMEOUT),
  knowledgeSaveRules: (id: number, body: { groups?: Record<string, string[]>; rules: Array<Record<string, unknown>> }): Promise<{ ok: boolean; rules: number; groups: number }> =>
    j(`/novels/${id}/knowledge/rules`, { method: 'POST', body: JSON.stringify(body) }),
  knowledgeAddCognition: (id: number, items: Array<Record<string, unknown>>): Promise<{ ok: boolean; added: number }> =>
    j(`/novels/${id}/knowledge/cognition`, { method: 'POST', body: JSON.stringify({ items }) }),
  // P4-UI：账本扩展（relation/arc/pledge/cognition/ladder）；显式 sync 入账，幂等
  consistencyLedger: (id: number, kind?: string): Promise<{
    novelId: number
    entries: Array<{ id: number; novelId: number; kind: string; subject: string; object: string; key: string; value: string; chapter: number | null; note: string; status: string; source: string }>
  }> => j(`/novels/${id}/consistency/ledger${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`, undefined, LONG_TIMEOUT),
  consistencyLedgerSync: (id: number): Promise<{
    ok: boolean
    total: number
    byKind: Array<{ kind: string; count: number }>
    durationMs: number
  }> => j(`/novels/${id}/consistency/ledger/sync`, { method: 'POST' }, LONG_TIMEOUT),
  // 人物关系图谱（专用关系图界面；chapter=只分析前 N 个已写章节，剧透安全）
  relationGraph: (id: number, opts: { chapter?: number; maxNodes?: number } = {}): Promise<{
    ok: boolean
    novelId: number
    chapter: number
    totalChapters: number
    checkedChapters: number
    truncated: boolean
    message?: string
    nodes: Array<{
      name: string; mentions: number; chapters: number; firstChapter: number; lastChapter: number
      density: number; partners: number; topPartner: string | null; aliasCount: number
      appellationShift: number; appellationLabel: string
    }>
    edges: Array<{
      id: string; a: string; b: string; chapters: number; windows: number; firstChapter: number; lastChapter: number
      heat: number; trendLabel: string; strength: number; labels: string[]
      attitude: { trust: number; affection: number; hostility: number; ambiguity: number; powerGap: number; tags: string[] } | null
      evidence: Array<{ chapter: number | null; text: string }>
    }>
    chains: Array<{ nodes: string[]; edgeIds: string[]; weight: number; label: string }>
  }> => {
    const p = new URLSearchParams()
    if (opts.chapter !== undefined) p.set('chapter', String(opts.chapter))
    if (opts.maxNodes !== undefined) p.set('maxNodes', String(opts.maxNodes))
    const qs = p.toString()
    return j(`/novels/${id}/relation/graph${qs ? `?${qs}` : ''}`, undefined, LONG_TIMEOUT)
  },
  // 审读发现项 + 作者裁决闭环（P0 熔炼）
  reviewRun: (id: number, body: { chapterId?: number; strict?: boolean; modules?: string[] } = {}): Promise<{
    ok: boolean
    counts: Record<string, number>
    round: ReviewRoundData
  }> => j(`/novels/${id}/review/run`, { method: 'POST', body: JSON.stringify(body) }, LONG_TIMEOUT),
  reviewRounds: (id: number, opts: { chapterId?: number; limit?: number } = {}): Promise<{
    ok: boolean
    novelId: number
    rounds: ReviewRoundData[]
  }> => {
    const p = new URLSearchParams()
    if (opts.chapterId !== undefined) p.set('chapterId', String(opts.chapterId))
    if (opts.limit !== undefined) p.set('limit', String(opts.limit))
    const qs = p.toString()
    return j(`/novels/${id}/review/rounds${qs ? `?${qs}` : ''}`, undefined, LONG_TIMEOUT)
  },
  reviewDispose: (id: number, findingId: number, body: { disposition: ReviewDispositionKey; reason?: string }): Promise<{
    ok: boolean
    finding: ReviewFindingData
  }> => j(`/novels/${id}/review/findings/${findingId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  reviewModules: (id: number): Promise<{ ok: boolean; modules: Array<{ key: string; label: string; skills: string[] }> }> =>
    j(`/novels/${id}/review/modules`),
  // 战役六（D175）：目标冻结 / 人工确认快照 / 按段修稿合同
  reviewGoalCheck: (id: number, chapterId: number): Promise<{
    ok: boolean; frozen: boolean; stalePrevious: boolean
    snapshot: { chapterId: number; chapterNo: number; contentHash: string; snapshotHash: string; stale: boolean; snapshot: Record<string, unknown> }
    findings: ReviewFindingData[]; round: ReviewRoundData | null
  }> => j(`/novels/${id}/review/goal-check`, { method: 'POST', body: JSON.stringify({ chapterId }) }, LONG_TIMEOUT),
  reviewReader: (id: number, chapterId: number): Promise<ReaderReviewResponse> =>
    j(`/novels/${id}/review/reader`, { method: 'POST', body: JSON.stringify({ chapterId }) }, LONG_TIMEOUT),
  reviewGoalSnapshot: (id: number, chapterId: number): Promise<{
    ok: boolean; novelId: number
    snapshot: { chapterId: number; chapterNo: number; contentHash: string; snapshotHash: string; stale: boolean; snapshot: Record<string, unknown> } | null
  }> => j(`/novels/${id}/review/goal-snapshot?chapterId=${chapterId}`),
  reviewConfirm: (id: number, findingId: number, body: { action: 'apply' | 'ignore' | 'waive'; reason?: string }): Promise<{
    ok: boolean; confirmation: ReviewConfirmationData; finding: ReviewFindingData
  }> => j(`/novels/${id}/review/findings/${findingId}/confirm`, { method: 'POST', body: JSON.stringify(body) }),
  reviewReopen: (id: number, findingId: number, body: { reason?: string; followUp?: string } = {}): Promise<{
    ok: boolean; confirmation: ReviewConfirmationData; finding: ReviewFindingData
  }> => j(`/novels/${id}/review/findings/${findingId}/reopen`, { method: 'POST', body: JSON.stringify(body) }),
  reviewConfirmations: (id: number, chapterId?: number): Promise<{ ok: boolean; novelId: number; confirmations: ReviewConfirmationData[] }> =>
    j(`/novels/${id}/review/confirmations${chapterId ? `?chapterId=${chapterId}` : ''}`),
  revisionPreview: (id: number, chapterId: number, contract: unknown): Promise<RevisionPreviewData> =>
    j(`/novels/${id}/chapters/${chapterId}/revision/preview`, { method: 'POST', body: JSON.stringify({ contract }) }, LONG_TIMEOUT),
  revisionApply: (id: number, chapterId: number, body: {
    contract: unknown; expectedContentHash?: string; confirmLength?: boolean; acknowledgeFidelityRisk?: boolean
  }): Promise<{
    ok: boolean; changed: boolean; content: string; wordCount: number; versionId: number | null
    length: RevisionPreviewData['length']; fidelity: RevisionPreviewData['fidelity']
    applied: RevisionPreviewData['applied']; skipped: RevisionPreviewData['skipped']; diff: RevisionPreviewData['diff']
  }> => j(`/novels/${id}/chapters/${chapterId}/revision/apply`, { method: 'POST', body: JSON.stringify(body) }, LONG_TIMEOUT),
  ledgerReconcile: (id: number, opts: { chapter?: number; dueWithin?: number } = {}): Promise<{
    ok: boolean
    currentChapter: number
    due: Array<{ ledger: string; id: string; content: string; dueChapter: number | null; remaining: number | null; overdueBy: number }>
    reconcile: Array<{ ledger: string; id: number | string; action: string; detail: string }>
    counts: { due: number; reconcile: number }
    report: string
  }> => {
    const p = new URLSearchParams()
    if (opts.chapter !== undefined) p.set('chapter', String(opts.chapter))
    if (opts.dueWithin !== undefined) p.set('dueWithin', String(opts.dueWithin))
    const qs = p.toString()
    return j(`/novels/${id}/consistency/ledger/reconcile${qs ? `?${qs}` : ''}`, undefined, LONG_TIMEOUT)
  },
  craftVolumeSummary: (id: number, volumeId: number): Promise<{ report: string; [key: string]: unknown }> =>
    j(`/novels/${id}/craft/volume-summary?volumeId=${volumeId}`, undefined, LONG_TIMEOUT),
  craftImpactAnalysis: (id: number, body: { change: string; keywords?: string[]; maxChapters?: number }): Promise<{ report: string; [key: string]: unknown }> =>
    j(`/novels/${id}/craft/impact-analysis`, { method: 'POST', body: JSON.stringify(body) }, LONG_TIMEOUT),
  craftReferenceStudy: (id: number, text: string): Promise<{ report: string; [key: string]: unknown }> =>
    j(`/novels/${id}/craft/reference-study`, { method: 'POST', body: JSON.stringify({ text }) }, LONG_TIMEOUT),
  // 作者级 + 本书级长期记忆（P0 熔炼）
  memoryList: (id: number, opts: { owner?: 'author' | 'book'; kind?: string } = {}): Promise<{ ok: boolean; novelId: number; entries: MemoryEntryData[] }> => {
    const p = new URLSearchParams()
    if (opts.owner) p.set('owner', opts.owner)
    if (opts.kind) p.set('kind', opts.kind)
    const qs = p.toString()
    return j(`/novels/${id}/long-memory${qs ? `?${qs}` : ''}`)
  },
  memoryAdd: (id: number, body: { owner?: 'author' | 'book'; kind: string; text: string; source?: string; chapterId?: number | null; note?: string }): Promise<{ ok: boolean; entry: MemoryEntryData }> =>
    j(`/novels/${id}/long-memory`, { method: 'POST', body: JSON.stringify(body) }),
  memoryDelete: (id: number, entryId: number): Promise<{ ok: boolean; deleted: boolean }> =>
    j(`/novels/${id}/long-memory/${entryId}`, { method: 'DELETE' }),
  memorySync: (id: number): Promise<{ ok: boolean; facts: number; ledger: number; upserted: number }> =>
    j(`/novels/${id}/long-memory/sync`, { method: 'POST' }, LONG_TIMEOUT),
  // P6：场景推演 + 事件规划（只读确定性；节拍板校验输入）
  craftSceneSim: (id: number, chapter?: number): Promise<{
    ok: boolean
    scenes: Array<{ index: number; chapter: number; sceneInChapter: number; title: string; startOffset: number; endOffset: number; text: string; wordCount: number; timeHint: string | null; boundaryBy: string; cast: string[]; hasDialogue: boolean; hasConflict: boolean; hasTurn: boolean }>
    byChapter: Array<{ chapter: number; scenes: number; words: number }>
    problems: Array<{ code: string; level: string; chapter: number | null; scene: number | null; detail: string }>
    report: string
  }> => j(`/novels/${id}/craft/scene-sim${chapter !== undefined ? `?chapter=${chapter}` : ''}`, undefined, LONG_TIMEOUT),
  craftEventPlan: (id: number): Promise<{
    ok: boolean
    events: Array<{ id: string; kind: string; chapter: number | null; text: string; timeRef: string | null; status: string }>
    problems: Array<{ code: string; level: string; chapter: number | null; detail: string }>
    suggestions: string[]
    report: string
  }> => j(`/novels/${id}/craft/event-plan`, undefined, LONG_TIMEOUT),
  // P6 节拍板校验（网文节奏：节拍覆盖 + 张力曲线 + 爽点空窗 + 实测对差；只读确定性）
  craftPacing: (id: number, volumeId?: number): Promise<{
    ok: boolean
    volumeId: number | null
    volumeTitle: string
    acceptance: 'pass' | 'block'
    targetChapters: number
    coverage: { required: number; continuous: number; planned: number; tolerance: number; min: number; max: number } | null
    beats: Array<{ id: number; title: string; purpose: string; emotionCurve: string; span: { start: number; end: number } | null; tension: number; payoff: boolean; chapters: number }>
    curve: Array<{ chapter: number; tension: number; payoff: boolean; beats: number[] }>
    peak: number
    avgTension: number
    problems: Array<{ code: string; level: string; detail: string }>
    warnings: Array<{ code: string; detail: string }>
    actual: { rows: Array<{ chapter: number; planned: number; actual: number; delta: number }>; mae: number; worst: { chapter: number; planned: number; actual: number; delta: number }; note: string } | null
    report: string
  }> => j(`/novels/${id}/craft/pacing${volumeId !== undefined ? `?volumeId=${volumeId}` : ''}`, undefined, LONG_TIMEOUT),
  // 确定性拆书（五门骨架 + 场景曲线 + 台词指纹 + 文风指纹；只读零模型、可复现）
  craftDeconstruct: (id: number, chapter?: number): Promise<{
    ok: boolean
    novelId: number
    chapter: number | null
    chars: number
    reason?: string
    scenes: Array<{ index: number; chars: number; tension: number; dialogueRatio: number; conflictDensity: number; shortRatio: number; cast: string[]; first: string }>
    beats: Array<{ gate: number; key: string; label: string; note: string; sceneIndex: number; pct: number; tension: number; baseline: number; gap: number }>
    cast: Array<{ name: string; lines: number; chars: number; avgChars: number; maxChars: number; questionRatio: number; samples: string[]; topOpeners: Array<{ head: string; count: number }> }>
    castMeta?: { dialogueLines: number; unresolvedLines: number; resolvedRatio: number }
    style: {
      chars: number; sentences: number; paragraphs: number; sentenceAvg: number; sentenceP50: number; sentenceP90: number; sentenceSd: number
      dialogueRatio: number; quoteAvgChars: number; paragraphAvg: number
      punct: Record<string, number>; fourCharDensity: number; simileDensity: number
      topOpeners: Array<{ head: string; count: number }>; topGrams: Array<{ gram: string; count: number }>
    }
    avgTension?: number
    notes: string[]
    report: string
  }> => j(`/novels/${id}/craft/deconstruct${chapter !== undefined ? `?chapter=${chapter}` : ''}`, undefined, LONG_TIMEOUT),
  // GOAP 剧情推演（多角色计划 + 干涉检测 + 反事实；纯计算、同一输入同结果）
  craftPlannerSimulate: (id: number, body: Record<string, unknown>): Promise<{
    ok: boolean
    rounds: Array<{ round: number; acts: Array<{ agent: string; action: string | null; label: string | null; reason: string; interrupted: boolean }>; collisions: Array<{ kind: string; attacker: string; victim: string }>; tension: number }>
    collisions: Array<Record<string, unknown>>
    tension: number
    report: string
  }> => j(`/novels/${id}/craft/planner/simulate`, { method: 'POST', body: JSON.stringify(body) }, LONG_TIMEOUT),
  fix: (id: number, chapterId: number): Promise<{ fixed: boolean; round: number; content: string; reason?: string; persisted?: boolean; candidateVersionId?: number; staleReview?: boolean; rescore?: { score: number; needsFix: boolean; passed: boolean } }> =>
    js(`/novels/${id}/chapters/${chapterId}/fix`, { method: 'POST' }),
  backfill: (id: number, chapterId: number): Promise<Record<string, unknown>> =>
    js(`/novels/${id}/chapters/${chapterId}/backfill`, { method: 'POST' }),
  // v0.24.4（A4）：轻量本地校对
  proofread: (id: number, chapterId: number, content?: string): Promise<{ issues: Array<{ type: string; location: string; problem: string; suggestion: string }>; localCount: number }> =>
    js(`/novels/${id}/chapters/${chapterId}/proofread`, { method: 'POST', body: JSON.stringify(content !== undefined ? { content } : {}) }),
  confirmState: (id: number, characterStates: Array<{ name: string; state: string }>): Promise<{ ok: boolean }> =>
    j(`/novels/${id}/confirm-state`, { method: 'POST', body: JSON.stringify({ characterStates }) }),
  pending: (id: number): Promise<{ pendingFacts: Array<{ id: number; content: string; chapterId: number }>; pendingCharacters: Array<{ id: number; name: string; profile: Record<string, string> }> }> =>
    j(`/novels/${id}/pending`),
  // v0.20.0：记忆面（状态机显式查看/修正）
  memory: (id: number): Promise<{
    characters: Array<{ name: string; states: string[] }>
    factions: Array<{ name: string; currentState: string }>
    pendingFacts: Array<{ id: number; content: string }>
  }> => j(`/novels/${id}/memory`),
  memoryCharacter: (id: number, body: { name: string; state?: string; remove?: boolean }): Promise<{ ok: boolean; states: string[] }> =>
    js(`/novels/${id}/memory/character`, { method: 'POST', body: JSON.stringify(body) }),
  memoryFaction: (id: number, body: { name: string; state: string }): Promise<{ ok: boolean }> =>
    js(`/novels/${id}/memory/faction`, { method: 'POST', body: JSON.stringify(body) })
}

export const automationApi = {
  directorRun: (id: number, mode: 'auto' | 'supervised', chaptersPerVolume: number): Promise<{ jobId: number }> =>
    js(`/novels/${id}/director/run`, { method: 'POST', body: JSON.stringify({ mode, chaptersPerVolume }) }),
  directorResume: (id: number): Promise<{ jobId: number; resumedFrom: string }> =>
    j(`/novels/${id}/director/resume`, { method: 'POST' }),
  directorCancel: (id: number): Promise<{ cancelled: boolean }> =>
    j(`/novels/${id}/director/cancel`, { method: 'POST' }),
  directorStatus: (id: number): Promise<Record<string, unknown>> =>
    j(`/novels/${id}/director/status`),
  produce: (id: number, range?: { from?: number; to?: number }): Promise<{ jobId: number; pending: number }> =>
    js(`/novels/${id}/produce`, { method: 'POST', body: JSON.stringify(range ?? {}) }),
  novelStatus: (id: number): Promise<{
    novelId: number
    chapters: number
    written: number
    failed: number
    activeJob: { id: number; type: string; status: string; progress: number; detail: Record<string, unknown> } | null
    director: { status: string; displayStatus: string; blockingReason: string | null } | null
    // v0.22.2：下一步引导
    nextSteps: { title: string; description: string; action?: { label: string; to: string } }
  }> => j(`/novels/${id}/status`),
  jobs: (): Promise<{ jobs: Array<Record<string, unknown>> }> => j('/jobs'),
  // P19 ③：清理已完成任务（保留 running）
  jobsClearDone: (): Promise<{ deleted: number }> => j('/jobs/done', { method: 'DELETE' }),
  // v0.23.1（批次 B6）：hubChat 双定义合一——统一走 hub.chat（带 AbortSignal 的版本）
  // v0.10.0（批B/I2）：质量债自动修复
  debts: (id: number): Promise<{ pendingDebts: number }> => j(`/novels/${id}/debts`),
  debtsFix: (id: number): Promise<{ jobId: number }> => js(`/novels/${id}/debts/fix`, { method: 'POST' })
}


// P21：创造工坊 API（方案 / 技能 / 智能体 / 试运行 / 导入导出）
export const studioApi = {
  solutions: (): Promise<{ solutions: Array<Record<string, unknown>> }> => j('/solutions'),
  solutionDetail: (id: number): Promise<{ solution: Record<string, unknown> }> => j(`/solutions/${id}`),
  solutionCreate: (body: { name: string; description?: string; primaryAgentId?: number | null; steps?: Array<Record<string, unknown>> }): Promise<{ id: number }> =>
    js('/solutions', { method: 'POST', body: JSON.stringify(body) }),
  solutionPatch: (id: number, body: Record<string, unknown>): Promise<{ ok: boolean }> =>
    j(`/solutions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  solutionDelete: (id: number): Promise<{ ok: boolean }> => j(`/solutions/${id}`, { method: 'DELETE' }),
  solutionVersions: (id: number): Promise<{ versions: Array<Record<string, unknown>> }> => j(`/solutions/${id}/versions`),
  solutionRun: (id: number, novelId: number, chapterId: number, humanOverride?: Record<string, string>): Promise<{ run: Record<string, unknown>; summary: string }> =>
    js(`/solutions/${id}/run`, { method: 'POST', body: JSON.stringify({ novelId, chapterId, humanOverride }) }),
  solutionGenerate: (body: { description: string; genre?: string }): Promise<{ name: string; description: string; steps: Array<Record<string, unknown>> }> =>
    js('/solutions/generate', { method: 'POST', body: JSON.stringify(body) }),
  // v0.23.1（批次 D1）：迁 job 队列——返回 jobId，结果（字数/降级/步骤输出）经 waitForJob 的 result 消费
  solutionProduceChapter: (id: number, novelId: number, chapterId: number): Promise<{ jobId: number }> =>
    js(`/solutions/${id}/produce-chapter`, { method: 'POST', body: JSON.stringify({ novelId, chapterId }) }),
  // v0.24.2（F4）：方案一键整本生产（绑定方案 → production job）
  solutionProduceBook: (id: number, novelId: number): Promise<{ jobId: number; pending: number }> =>
    js(`/solutions/${id}/produce-book`, { method: 'POST', body: JSON.stringify({ novelId }) }),
  solutionExport: (id: number): Promise<string> => j(`/solutions/${id}/export`),
  solutionImport: (bundle: string): Promise<{ solutionId: number; name: string }> =>
    js('/solutions/import', { method: 'POST', body: JSON.stringify({ bundle }) }),
  feelfishImport: (body: { agents: Array<string | { filename: string; content: string }>; solution?: { name: string; description?: string; agents: Array<{ id: string }>; primaryAgentId?: string | null }; primaryAgentId?: string | null }): Promise<{ id: number; name: string; agentCount: number }> =>
    js('/solutions/import-feelfish', { method: 'POST', body: JSON.stringify(body) }),
  skills: (): Promise<{ skills: Array<Record<string, unknown>> }> => j('/skills'),
  skillCreate: (body: { name: string; description?: string; body_md?: string; tags?: string; novel_id?: number }): Promise<{ id: number }> =>
    js('/skills', { method: 'POST', body: JSON.stringify(body) }),
  skillUpdate: (id: number, body: { name?: string; description?: string; body_md?: string; tags?: string }): Promise<{ ok: boolean }> =>
    j(`/skills/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  skillDelete: (id: number): Promise<{ ok: boolean }> => j(`/skills/${id}`, { method: 'DELETE' }),
  agentCreateCustom: (body: { name: string; description?: string; body_md?: string; skills?: string[] }): Promise<{ id: number }> =>
    js('/agents/custom', { method: 'POST', body: JSON.stringify(body) }),
  runTargets: (novelId: number): Promise<{ chapters: Array<{ id: number; title: string; status: string }> }> =>
    j(`/run-targets/${novelId}`)
}


// P23 批1：资产库统一（上传/粘贴/手动 → AI 提取 → 保存）
export const assetsApi = {
  importFile: (filename: string, base64: string, asChapters = false): Promise<{ title: string; text: string; chapters?: Array<{ title: string; content: string }>; chapterCount?: number }> =>
    js('/import/file', { method: 'POST', body: JSON.stringify({ filename, base64, asChapters }) }),
  extract: (type: string, text: string, title?: string): Promise<{ type: string; draft: Record<string, unknown> }> =>
    js('/assets/extract', { method: 'POST', body: JSON.stringify({ type, text, title }) }),
  knowledgeCreate: (body: { title: string; content: string; status?: string; keywords?: string }): Promise<{ id: number }> =>
    js('/knowledge', { method: 'POST', body: JSON.stringify(body) }),
  // B3（D125）：外部书 → 工作书转换
  convertBook: (id: number, steps: Array<'volume' | 'direction' | 'activate'>): Promise<{ ok: boolean; volumes?: number; summariesFilled?: number }> =>
    js(`/import/book/${id}/convert`, { method: 'POST', body: JSON.stringify({ steps }) }),
  worldTemplateCreate: (body: { name: string; manual?: Record<string, string>; factions?: string[]; map?: Record<string, string>; timeline?: string[] }): Promise<{ id: number }> =>
    js('/world-templates', { method: 'POST', body: JSON.stringify(body) }),
  genrePatch: (id: number, body: Record<string, unknown>): Promise<{ ok: boolean }> =>
    j(`/genres/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  antiAiAssetCreate: (body: { name: string; words: string[] }): Promise<{ id: number }> =>
    js('/anti-ai/assets', { method: 'POST', body: JSON.stringify(body) }),
  titlesGenerate: (body: { description: string; style?: string }): Promise<{ titles: Array<{ title: string; reason: string }> }> =>
    js('/titles/generate', { method: 'POST', body: JSON.stringify(body) }),
  baseCharacterCreate: (body: { name: string; profile?: Record<string, string> }): Promise<{ id: number }> =>
    js('/base-characters', { method: 'POST', body: JSON.stringify(body) }),
  styleAssetCreate: (body: { name: string; features: Array<{ category: string; name: string; description: string }>; antiAiWords?: string[]; sample?: string }): Promise<{ id: number }> =>
    js('/style-assets', { method: 'POST', body: JSON.stringify(body) }),
  importBook: (body: { title: string; chapters: Array<{ title: string; content: string }> }): Promise<{ id: number; chapterCount: number }> =>
    js('/import/book', { method: 'POST', body: JSON.stringify(body) }),
  chapterCreate: (novelId: number, body: { title?: string; volumeId?: number | null; operationId?: string }): Promise<{ id: number; replayed?: boolean }> =>
    js(`/novels/${novelId}/chapters`, { method: 'POST', body: JSON.stringify(body) }),
  promptCreate: (body: { name: string; template: string; notes?: string }): Promise<{ id: number }> =>
    js('/prompts', { method: 'POST', body: JSON.stringify(body) }),
  promptRestore: (id: number): Promise<{ ok: boolean }> => j(`/prompts/${id}/restore`, { method: 'POST' })
}

export const hub = {
  // v0.9.0（审查 #15）：支持 AbortSignal（HubChat 切换书/卸载时中止在途对话）
  chat: (id: number, message: string, signal?: AbortSignal): Promise<{ reply: string; toolCalls: string[] }> =>
    js(`/novels/${id}/hub/chat`, { method: 'POST', body: JSON.stringify({ message }), signal })
}

export const analysisApi = {
  run: (id: number, depth: 'quick' | 'standard' | 'full'): Promise<{ report: Record<string, unknown> }> =>
    js(`/novels/${id}/analysis`, { method: 'POST', body: JSON.stringify({ depth }) }),
  list: (id: number): Promise<{ analyses: Array<{ id: number; depth: string; result: Record<string, unknown>; createdAt: string }> }> =>
    js(`/novels/${id}/analysis`),
  character: (id: number, name: string, depth: 'brief' | 'standard' | 'deep' | 'full'): Promise<{ profile: Record<string, unknown> }> =>
    js(`/novels/${id}/analysis/character`, { method: 'POST', body: JSON.stringify({ name, depth }) }),
  evolution: (id: number, name: string, coverage: string): Promise<{ evolution: Array<Record<string, unknown>> }> =>
    js(`/novels/${id}/analysis/evolution`, { method: 'POST', body: JSON.stringify({ name, coverage }) }),
  publishKb: (id: number, analysisId: number): Promise<{ kbDocId: number }> =>
    j(`/novels/${id}/analysis/${analysisId}/publish-kb`, { method: 'POST' }),
  toStyle: (id: number, analysisId: number): Promise<{ styleAssetId: number }> =>
    j(`/novels/${id}/analysis/${analysisId}/to-style`, { method: 'POST' })
}

export const styleApi = {
  extract: (id: number, sample: string, name: string): Promise<{ features: Array<Record<string, unknown>> }> =>
    j(`/novels/${id}/style/extract`, { method: 'POST', body: JSON.stringify({ sample, name }) }),
  list: (id: number): Promise<{ assets: Array<{ id: number; name: string; features: Array<Record<string, unknown>>; antiAiWords: string[]; createdAt: string }> }> =>
    j(`/novels/${id}/style`),
  updateFeatures: (id: number, assetId: number, features: Array<Record<string, unknown>>): Promise<{ ok: boolean }> =>
    j(`/novels/${id}/style/${assetId}`, { method: 'PATCH', body: JSON.stringify({ features }) }),
  antiAiCheck: (id: number, text: string): Promise<{ hits: Array<{ word: string; count: number }>; total: number }> =>
    j(`/novels/${id}/style/anti-ai-check`, { method: 'POST', body: JSON.stringify({ text }) }),
  trial: (id: number, task: string): Promise<{ output: string; usedRules: string[] }> =>
    j(`/novels/${id}/style/trial`, { method: 'POST', body: JSON.stringify({ task }) }),
  external: (id: number, title: string, content: string): Promise<{ kbDocId: number }> =>
    j(`/novels/${id}/style/external`, { method: 'POST', body: JSON.stringify({ title, content }) }),
  // v0.14.0（批F/I5）：风格指纹（结构统计提取，无 LLM）
  fingerprint: (id: number, body: { name: string; text?: string; useNovel?: boolean }): Promise<{ id: number; description: string }> =>
    js(`/novels/${id}/style/fingerprint`, { method: 'POST', body: JSON.stringify(body) })
}

// P16 P1：反 AI 词库管理
export const antiAiApi = {
  list: (): Promise<{ assets: Array<{ id: number; name: string; type: string; words: string[] }> }> =>
    j('/novels/0/style/anti-ai/lexicon'),
  update: (id: number, words: string[]): Promise<{ ok: boolean }> =>
    j(`/novels/0/style/anti-ai/lexicon/${id}`, { method: 'PATCH', body: JSON.stringify({ words }) })
}

// 战役一（D167）：书核 API（契约六部 / 世界书 / 关系边 / 卷纲 / 章细纲 / 篇幅 / 完本）
export interface ContractPartData {
  key: string
  label: string
  state: 'confirmed' | 'tentative' | 'blank'
  body: string
  version: number
  updatedAt: string
}
export interface WorldEntryData {
  id: number
  novelId: number
  name: string
  type: string
  aliases: string[]
  description: string
  status: string
  firstChapter: number | null
  tags: string[]
  factsCount: number
  updatedAt: string
}
export interface CharacterRelationData {
  id: number
  novelId: number
  fromId: number
  toId: number
  fromName?: string
  toName?: string
  relation: string
  note: string
  sinceChapter: number | null
}
export const bookCoreApi = {
  contracts: (novelId: number): Promise<{
    ok: boolean
    parts: ContractPartData[]
    readiness: { confirmed: number; tentative: number; blank: number; total: number; ready: boolean; pct: number }
  }> => j(`/novels/${novelId}/contracts`),
  saveContract: (novelId: number, key: string, body: { body: string; state?: string }): Promise<{
    ok: boolean; part: ContractPartData; readiness: { confirmed: number; tentative: number; blank: number; total: number; ready: boolean; pct: number }
  }> => j(`/novels/${novelId}/contracts/${key}`, { method: 'PUT', body: JSON.stringify(body) }),
  lengthPolicy: (novelId: number): Promise<{
    ok: boolean
    policy: { target: number; min: number; max: number; source: string; warnings: string[] }
    defaults: { target: number; min: number; max: number }
  }> => j(`/novels/${novelId}/length-policy`),
  saveLengthPolicy: (novelId: number, body: { target?: number; min?: number; max?: number }): Promise<{
    ok: boolean; policy: { target: number; min: number; max: number; source: string; warnings: string[] }
  }> => j(`/novels/${novelId}/length-policy`, { method: 'PUT', body: JSON.stringify(body) }),
  worldEntries: (novelId: number): Promise<{ ok: boolean; entries: WorldEntryData[] }> =>
    j(`/novels/${novelId}/worldbook/entries`),
  worldEntryCreate: (novelId: number, body: Record<string, unknown> & { name: string }): Promise<{ ok: boolean; entry: WorldEntryData }> =>
    j(`/novels/${novelId}/worldbook/entries`, { method: 'POST', body: JSON.stringify(body) }),
  worldEntryPatch: (novelId: number, entryId: number, body: Record<string, unknown>): Promise<{ ok: boolean; entry: WorldEntryData }> =>
    j(`/novels/${novelId}/worldbook/entries/${entryId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  worldEntryDelete: (novelId: number, entryId: number): Promise<{ ok: boolean; deleted: boolean }> =>
    j(`/novels/${novelId}/worldbook/entries/${entryId}`, { method: 'DELETE' }),
  worldFacts: (novelId: number, entryId?: number): Promise<{
    ok: boolean
    facts: Array<{ id: number; entryId: number | null; chapterId: number | null; fact: string; evidenceQuote: string; createdAt: string }>
  }> => j(`/novels/${novelId}/worldbook/facts${entryId !== undefined ? `?entryId=${entryId}` : ''}`),
  worldFactAdd: (novelId: number, body: { entryId?: number | null; chapterId?: number | null; fact: string; evidenceQuote?: string }): Promise<{ ok: boolean; fact: { id: number; fact: string } }> =>
    j(`/novels/${novelId}/worldbook/facts`, { method: 'POST', body: JSON.stringify(body) }),
  relations: (novelId: number): Promise<{ ok: boolean; relations: CharacterRelationData[] }> =>
    j(`/novels/${novelId}/character-relations`),
  relationCreate: (novelId: number, body: { fromId: number; toId: number; relation: string; note?: string; sinceChapter?: number | null }): Promise<{ ok: boolean; relation: CharacterRelationData }> =>
    j(`/novels/${novelId}/character-relations`, { method: 'POST', body: JSON.stringify(body) }),
  relationDelete: (novelId: number, relationId: number): Promise<{ ok: boolean; deleted: boolean }> =>
    j(`/novels/${novelId}/character-relations/${relationId}`, { method: 'DELETE' }),
  volumePlan: (novelId: number, volumeId: number): Promise<{
    ok: boolean
    plan: { volumeId: number; sections: Record<string, string>; timeline: Array<Record<string, unknown>>; state: string; version: number }
  }> => j(`/novels/${novelId}/volumes/${volumeId}/plan`),
  saveVolumePlan: (novelId: number, volumeId: number, body: { sections?: Record<string, string>; timeline?: unknown[]; state?: string }): Promise<{
    ok: boolean
    plan: { volumeId: number; sections: Record<string, string>; timeline: Array<Record<string, unknown>>; state: string; version: number }
  }> => j(`/novels/${novelId}/volumes/${volumeId}/plan`, { method: 'PUT', body: JSON.stringify(body) }),
  outline: (novelId: number, chapterId: number): Promise<{
    ok: boolean
    outline: { chapterId: number; locator: Record<string, string>; units: Array<Record<string, string>>; state: string; version: number }
  }> => j(`/novels/${novelId}/chapters/${chapterId}/outline`),
  saveOutline: (novelId: number, chapterId: number, body: { locator?: Record<string, string>; units?: unknown[]; state?: string }): Promise<{
    ok: boolean
    outline: { chapterId: number; locator: Record<string, string>; units: Array<Record<string, string>>; state: string; version: number }
  }> => j(`/novels/${novelId}/chapters/${chapterId}/outline`, { method: 'PUT', body: JSON.stringify(body) }),
  completion: (novelId: number): Promise<{ ok: boolean; status: string; completedAt: string | null; done: boolean }> =>
    j(`/novels/${novelId}/completion`),
  complete: (novelId: number): Promise<{ ok: boolean; status: string; completedAt: string; done: boolean }> =>
    j(`/novels/${novelId}/complete`, { method: 'POST' }),
  uncomplete: (novelId: number): Promise<{ ok: boolean; status: string; completedAt: null; done: boolean }> =>
    j(`/novels/${novelId}/uncomplete`, { method: 'POST' })
}

// 战役二（D168）：章节流水线——settle 候选队列 / 材料包十段 / 章节阶段 / 手工写法规则
export interface SettleCandidateData {
  id: number
  runId: number | null
  novelId: number
  chapterId: number | null
  kind: string
  op: string
  payload: Record<string, unknown>
  evidenceQuote: string
  evidenceChapterId: number | null
  evidenceOffset: number
  confidence: number
  status: 'pending' | 'adopted' | 'rejected' | 'merged'
  decidedAt: string | null
  decisionNote: string
  targetType: string
  targetId: number | null
  result: Record<string, unknown>
  createdAt: string
}
export interface SettleChapterData {
  id: number
  sourceHash?: string
  title: string
  seq: number
  volumeId: number | null
  volumeTitle: string
}
export interface SettlePreviewData {
  label: string
  targetType: string
  targetId: number | null
  before: unknown
  after: unknown
  operation: 'update' | 'insert' | 'unchanged'
  revision: string
}
export interface SettleRunData {
  id: number
  novelId: number
  scope: Record<string, unknown>
  status: string
  progress: Record<string, unknown>
  total: number
  done: number
  createdAt: string
  updatedAt: string
}
export interface MaterialSectionData {
  key: string
  index: number
  label: string
  completeness: 'full' | 'partial' | 'empty'
  chars: number
  tokens: number
  sources: string[]
  segments: Array<{ key: string; label: string; chars: number; completeness: string; source: string; version: string }>
  supplements: Array<{ id: number; sectionKey: string; content: string; source: string }>
  fillLabel: string
  fillAction: string
  fillHint: string
}
export const settleApi = {
  chapters: (novelId: number): Promise<{ ok: boolean; chapters: SettleChapterData[] }> => j(`/novels/${novelId}/settle/chapters`),
  run: (novelId: number, body: {
    chapterId?: number; chapterIds?: number[]; fromChapter?: number; toChapter?: number; llm?: true; llmKinds?: string[]
    confirmation?: { sources: Record<string, string>; llmKinds: string[]; requests: number }
  } = {}): Promise<{ ok: boolean; run: SettleRunData; blockingCount?: number }> =>
    js(`/novels/${novelId}/settle/run`, { method: 'POST', body: JSON.stringify(body) }),
  runs: (novelId: number): Promise<{ ok: boolean; runs: SettleRunData[] }> => j(`/novels/${novelId}/settle/runs`),
  runDetail: (novelId: number, runId: number): Promise<{ ok: boolean; run: SettleRunData }> => j(`/novels/${novelId}/settle/runs/${runId}`),
  candidates: (novelId: number, q: { status?: string; chapterId?: number; runId?: number; kind?: string } = {}): Promise<{ ok: boolean; candidates: SettleCandidateData[] }> => {
    const p = new URLSearchParams()
    if (q.status) p.set('status', q.status)
    if (q.chapterId !== undefined) p.set('chapterId', String(q.chapterId))
    if (q.runId !== undefined) p.set('runId', String(q.runId))
    if (q.kind) p.set('kind', q.kind)
    const qs = p.toString()
    return j(`/novels/${novelId}/settle/candidates${qs ? `?${qs}` : ''}`)
  },
  preview: (novelId: number, id: number): Promise<{ ok: boolean; preview: SettlePreviewData }> =>
    j(`/novels/${novelId}/settle/candidates/${id}/preview`),
  adopt: (novelId: number, id: number, revision: string): Promise<{ ok: boolean; applied: Record<string, unknown> }> =>
    j(`/novels/${novelId}/settle/candidates/${id}/adopt`, { method: 'POST', body: JSON.stringify({ revision }) }),
  undo: (novelId: number, id: number): Promise<{ ok: boolean; candidate: SettleCandidateData }> =>
    j(`/novels/${novelId}/settle/candidates/${id}/undo`, { method: 'POST' }),
  reject: (novelId: number, id: number, note: string): Promise<{ ok: boolean; candidate: SettleCandidateData }> =>
    j(`/novels/${novelId}/settle/candidates/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  batch: (novelId: number, ids: number[], action: 'adopt' | 'reject', note = '', revisions?: Record<string, string>): Promise<{ ok: boolean; adopted: number[]; rejected: number[]; failed: Array<{ id: number; error: string }> }> =>
    j(`/novels/${novelId}/settle/candidates/batch`, { method: 'POST', body: JSON.stringify({ ids, action, note, revisions }) }),
  settings: (novelId: number): Promise<{ ok: boolean; autoSettle: boolean }> => j(`/novels/${novelId}/settle/settings`),
  saveSettings: (novelId: number, autoSettle: boolean): Promise<{ ok: boolean; autoSettle: boolean }> =>
    j(`/novels/${novelId}/settle/settings`, { method: 'PUT', body: JSON.stringify({ autoSettle }) }),
  stage: (novelId: number, chapterId: number): Promise<{ ok: boolean; stage: string; history: Array<Record<string, unknown>>; labels: Record<string, string> }> =>
    j(`/novels/${novelId}/chapters/${chapterId}/stage`),
  setStage: (novelId: number, chapterId: number, stage: string, reason?: string): Promise<{ ok: boolean; stage: string; history: Array<Record<string, unknown>> }> =>
    j(`/novels/${novelId}/chapters/${chapterId}/stage`, { method: 'POST', body: JSON.stringify({ stage, reason }) }),
  manualStyleRule: (novelId: number, body: { name: string; featureName: string; featureDescription: string; category?: string; antiAiWords?: string[] }): Promise<{ ok: boolean; id: number }> =>
    j(`/novels/${novelId}/style-rules/manual`, { method: 'POST', body: JSON.stringify(body) }),
  // D172：写前预检 + 章节状态与下一步唯一动作
  prewrite: (novelId: number, chapterId: number): Promise<ChapterStateData> =>
    j(`/novels/${novelId}/chapters/${chapterId}/prewrite`)
}

// D172：写前预检 / 章节状态 / 质量趋势 / 覆盖账本
export interface PrecheckItemData {
  code: string
  level: 'block' | 'warn' | 'info'
  message: string
  fixHint: string
  tab: string
}
export interface ChapterStateData {
  ok: boolean
  chapterId: number
  stage: string
  history: Array<Record<string, unknown>>
  nextAction: { key: string; label: string; tab: string; reason: string }
  precheck: { ok: boolean; blockers: number; warnings: number; items: PrecheckItemData[] }
}
export interface QualityTrendChapter {
  chapterId: number; chapterNo: number; title: string; stage: string
  words: number; target: number; min: number; max: number
  lengthStatus: 'empty' | 'low' | 'ok' | 'high'; deltaToTarget: number
  aiScore: number | null; aiLevel: string | null; openFindings: number; openBlocking: number
}
export interface QualityTrendData {
  ok: boolean; novelId: number
  policy: { target: number; min: number; max: number; source: string }
  chapters: QualityTrendChapter[]
  summary: { total: number; written: number; onTarget: number; onTargetRate: number; avgWords: number; avgAiScore: number | null; openFindings: number; openBlocking: number }
  byVolume: Array<{ volumeId: number | null; title: string; chapters: number; written: number; avgWords: number; onTargetRate: number }>
}
export interface OverrideRowData {
  id: number; novelId: number; chapterId: number | null; findingId: number | null
  field: string; baseValue: string; overrideValue: string; sourceLevel: string; reason: string; createdBy: string; createdAt: string
}

// 战役三（D169）：改稿提案 / 阻断统计 / 润色三批 / 去AI味提案 / 风格样本
export interface ReviewProposalData {
  id: number
  novelId: number
  chapterId: number
  findingId: number | null
  quote: string
  beforeText: string
  afterText: string
  hint: string
  status: 'open' | 'adopted' | 'rejected'
  note: string
  createdAt: string
  decidedAt: string | null
}
export const reviewProposalApi = {
  create: (novelId: number, findingId: number, body: { chapterId?: number; replacement?: string; hint?: string } = {}): Promise<{ ok: boolean; proposal: ReviewProposalData }> =>
    j(`/novels/${novelId}/review/findings/${findingId}/proposal`, { method: 'POST', body: JSON.stringify(body) }),
  list: (novelId: number, q: { chapterId?: number; findingId?: number; status?: string } = {}): Promise<{ ok: boolean; proposals: ReviewProposalData[] }> => {
    const p = new URLSearchParams()
    if (q.chapterId !== undefined) p.set('chapterId', String(q.chapterId))
    if (q.findingId !== undefined) p.set('findingId', String(q.findingId))
    if (q.status) p.set('status', q.status)
    const qs = p.toString()
    return j(`/novels/${novelId}/review/proposals${qs ? `?${qs}` : ''}`)
  },
  detail: (novelId: number, id: number): Promise<{ ok: boolean; proposal: ReviewProposalData; diff: { lines: Array<{ type: string; text: string }>; added: number; removed: number; degraded: boolean } }> =>
    j(`/novels/${novelId}/review/proposals/${id}`),
  adopt: (novelId: number, id: number, body?: { chapterId: number; expectedContent: string }): Promise<{ ok: boolean; proposal: ReviewProposalData; content: string; wordCount: number; versionId: number }> =>
    js(`/novels/${novelId}/review/proposals/${id}/adopt`, { method: 'POST', body: JSON.stringify(body) }),
  reject: (novelId: number, id: number, note = ''): Promise<{ ok: boolean; proposal: ReviewProposalData }> =>
    j(`/novels/${novelId}/review/proposals/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  blocking: (novelId: number, chapterId?: number): Promise<{ ok: boolean; count: number; findings: ReviewFindingData[] }> =>
    j(`/novels/${novelId}/review/blocking${chapterId !== undefined ? `?chapterId=${chapterId}` : ''}`),
  // D172：质量趋势 + 覆盖账本
  qualityTrend: (novelId: number): Promise<QualityTrendData> =>
    j(`/novels/${novelId}/quality-trend`, undefined, LONG_TIMEOUT),
  overrideLedger: (novelId: number, chapterId?: number): Promise<{ ok: boolean; novelId: number; rows: OverrideRowData[]; counts: { total: number; author: number; system: number } }> =>
    j(`/novels/${novelId}/override-ledger${chapterId !== undefined ? `?chapterId=${chapterId}` : ''}`),
  recordOverride: (novelId: number, body: { chapterId?: number | null; field: string; baseValue?: string; overrideValue?: string; sourceLevel?: 'author' | 'editor' | 'system'; reason: string }): Promise<{ ok: boolean; row: OverrideRowData }> =>
    j(`/novels/${novelId}/override-ledger`, { method: 'POST', body: JSON.stringify(body) })
}
export interface FidelityReportData {
  ok: boolean
  checkedNames: number
  missingNames: string[]
  missingQuotes: string[]
  changedNumbers: Array<{ before: string; after: string }>
}
export const polishApi = {
  preview: (novelId: number, chapterId: number, batches?: string[]): Promise<{
    ok: boolean
    before: string
    after: string
    changed: boolean
    changes: Array<{ batch: string; rule: string; from: string; to: string }>
    diff: { lines: Array<{ type: string; text: string }>; added: number; removed: number; degraded: boolean }
    fidelity?: FidelityReportData
    platform?: { key: string; name: string; status: string; note: string; ruleNotice: string }
  }> => j(`/novels/${novelId}/chapters/${chapterId}/polish/preview`, { method: 'POST', body: JSON.stringify({ batches }) }, LONG_TIMEOUT),
  apply: (novelId: number, chapterId: number, body: { batches?: string[]; expectedContent?: string; expectedAfter?: string }): Promise<{
    ok: boolean; changed: boolean; content: string; wordCount: number; versionId?: number; fidelity?: FidelityReportData
    platform?: { key: string; name: string; status: string; note: string; ruleNotice: string }
  }> => js(`/novels/${novelId}/chapters/${chapterId}/polish/apply`, { method: 'POST', body: JSON.stringify(body) }),
  deslopProposal: (novelId: number, chapterId: number, body: { quote: string; hint?: string; expectedContent?: string }): Promise<{ ok: boolean; proposal: ReviewProposalData; diff: { lines: Array<{ type: string; text: string }>; added: number; removed: number } }> =>
    j(`/novels/${novelId}/chapters/${chapterId}/deslop/proposal`, { method: 'POST', body: JSON.stringify(body) })
}
export interface StyleSampleData {
  id: number
  novelId: number
  chapterId: number | null
  sceneType: string
  text: string
  score: number
  tags: string[]
  source: string
  createdAt: string
}
export const styleSampleApi = {
  list: (novelId: number, sceneType?: string): Promise<{ ok: boolean; sceneTypes: Array<{ key: string; label: string }>; samples: StyleSampleData[] }> =>
    j(`/novels/${novelId}/style-samples${sceneType ? `?sceneType=${sceneType}` : ''}`),
  add: (novelId: number, body: { sceneType: string; text: string; score?: number; tags?: string[]; chapterId?: number | null }): Promise<{ ok: boolean; sample: StyleSampleData }> =>
    j(`/novels/${novelId}/style-samples`, { method: 'POST', body: JSON.stringify(body) }),
  rate: (novelId: number, id: number, score: number): Promise<{ ok: boolean; sample: StyleSampleData }> =>
    j(`/novels/${novelId}/style-samples/${id}`, { method: 'PATCH', body: JSON.stringify({ score }) }),
  remove: (novelId: number, id: number): Promise<{ ok: boolean; deleted: boolean }> =>
    j(`/novels/${novelId}/style-samples/${id}`, { method: 'DELETE' })
}

// 战役五（D174）：发布资料 / 平台检查 / 平台格式润色
export interface PublishFieldData {
  key: string; label: string; kind: 'text' | 'textarea' | 'lines' | 'platform'; hint: string
  value: string; status: 'suggested' | 'confirmed' | 'needs_verify' | 'blank'; source: string; updatedAt: string
}
export interface PublishPlatformSummary {
  key: string; name: string; status: 'reference' | 'verified'; note: string
  chapterWords: [number, number]; forms: string[]; ruleNotice: string
}
export interface PublishKitData {
  ok: true; novelId: number; fields: PublishFieldData[]; platform: string
  profile: { key: string; name: string; status: 'reference' | 'verified'; note: string }
  platforms: PublishPlatformSummary[]; ruleNotice: string; statuses: string[]
}
export interface PublishPolishData {
  ok: true; platform: string; platformName: string; ruleNotice: string; applied: boolean
  content: string
  perChapter: Array<{
    chapterId: number; title: string; changed: boolean; applied: boolean
    before: string; after: string; changes: Array<{ rule: string; from: string; to: string }>
    fidelity: FidelityReportData
    diff: { lines: Array<{ type: string; text: string }>; added: number; removed: number }
    versionId?: number
  }>
  changes: Array<{ chapterId: number; chapterTitle: string; rule: string; from: string; to: string }>
  remaining: Array<{ field: string; code: string; level: string; message: string; chapterId?: number }>
  fidelity: FidelityReportData
}
export const publishApi = {
  kit: (novelId: number): Promise<PublishKitData> => j(`/novels/${novelId}/publish-kit`),
  save: (novelId: number, body: { platform?: string; fields?: Array<{ key: string; value?: string; status?: string; source?: string }> }): Promise<{ ok: boolean; kit: PublishKitData }> =>
    j(`/novels/${novelId}/publish-kit`, { method: 'PUT', body: JSON.stringify(body) }),
  generate: (novelId: number, platform?: string): Promise<{ ok: boolean; kit: PublishKitData; generated: { source: 'ai' | 'rule'; degraded: boolean; message: string; fields: string[] } }> =>
    js(`/novels/${novelId}/publish-kit/generate`, { method: 'POST', body: JSON.stringify(platform ? { platform } : {}) }),
  adopt: (novelId: number, key: string, source: 'author' | 'ai' = 'author'): Promise<{ ok: boolean; field: PublishFieldData }> =>
    j(`/novels/${novelId}/publish-kit/adopt`, { method: 'POST', body: JSON.stringify({ key, source }) }),
  check: (novelId: number, body?: { platform?: string; chapterIds?: number[] }): Promise<PublishCheckData & { ok: boolean; ruleNotice?: string }> =>
    j(`/novels/${novelId}/publish-check`, { method: 'POST', body: JSON.stringify(body ?? {}) }),
  polish: (novelId: number, body?: { platform?: string; chapterIds?: number[]; apply?: boolean }): Promise<PublishPolishData> =>
    js(`/novels/${novelId}/publish-polish`, { method: 'POST', body: JSON.stringify(body ?? {}) })
}

// 战役四（D170）：知识卡 / 题材 profile / 灵感池与七要素 / 参考书证据化拆书
export interface CraftCardData {
  id: number; code: string; category: string; title: string; keywords: string; summary: string; detail: string
  instruction: string; goodExample: string; badExample: string; pitfalls: string; source: string; status: string; weight: number
}
export interface InspirationData {
  id: number; title: string; body: string; tags: string[]; status: string; source: string
  reference: Record<string, unknown>; novelId: number | null; createdAt: string; updatedAt: string
}
export const campaign4Api = {
  craftCards: (q: { q?: string; category?: string; limit?: number } = {}): Promise<{
    ok: boolean; cards: CraftCardData[]; categories: Array<{ key: string; label: string; count: number }>; total: number
  }> => {
    const p = new URLSearchParams()
    if (q.q) p.set('q', q.q)
    if (q.category) p.set('category', q.category)
    if (q.limit) p.set('limit', String(q.limit))
    const qs = p.toString()
    return j(`/craft-cards${qs ? `?${qs}` : ''}`)
  },
  craftCardCreate: (body: { category: string; title: string; keywords?: string; summary?: string; detail?: string; instruction?: string }): Promise<{ ok: boolean; id: number }> =>
    j('/craft-cards', { method: 'POST', body: JSON.stringify(body) }),
  craftRecall: (q: string, limit = 5): Promise<{ ok: boolean; cards: CraftCardData[]; topK: number }> =>
    j(`/craft-cards/recall?q=${encodeURIComponent(q)}&limit=${limit}`),
  genreProfiles: (): Promise<{ ok: boolean; profiles: Array<Record<string, unknown>>; elements: Array<{ key: string; label: string; required: boolean }> }> =>
    j('/genre-profiles'),
  inspirations: (q: { status?: string; q?: string } = {}): Promise<{ ok: boolean; inspirations: InspirationData[]; elements: Array<{ key: string; label: string; required: boolean }> }> => {
    const p = new URLSearchParams()
    if (q.status) p.set('status', q.status)
    if (q.q) p.set('q', q.q)
    const qs = p.toString()
    return j(`/inspirations${qs ? `?${qs}` : ''}`)
  },
  inspirationCreate: (body: { title: string; body?: string; tags?: string[]; status?: string }): Promise<{ ok: boolean; inspiration: InspirationData }> =>
    j('/inspirations', { method: 'POST', body: JSON.stringify(body) }),
  inspirationPatch: (id: number, body: Record<string, unknown>): Promise<{ ok: boolean; inspiration: InspirationData }> =>
    j(`/inspirations/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  inspirationDelete: (id: number): Promise<{ ok: boolean; deleted: boolean }> => j(`/inspirations/${id}`, { method: 'DELETE' }),
  createNovelFromInspiration: (id: number, body: { title?: string; sevenElements?: Record<string, string> }): Promise<{ ok: boolean; novelId: number; title: string }> =>
    j(`/inspirations/${id}/create-novel`, { method: 'POST', body: JSON.stringify(body) }),
  referencePrecheck: (filename: string, text: string): Promise<{
    ok: boolean; title: string; totalChars: number; chapters: Array<{ index: number; title: string; chars: number }>; warnings: string[]
  }> => js('/reference/precheck', { method: 'POST', body: JSON.stringify({ filename, text }) }),
  referenceAnalyze: (body: { filename: string; text: string; fromChapter?: number; toChapter?: number; batchSize?: number }): Promise<{
    ok: boolean; bookId: number; totalChars: number; selectedChars: number; okChars: number; coverage: number
    batches: Array<{ index: number; chapterFrom: number; chapterTo: number; chars: number; status: string; failedReason?: string; observations: unknown[]; hypotheses: unknown[] }>
    mechanisms: Array<Record<string, unknown>>
  }> => js('/reference/analyze', { method: 'POST', body: JSON.stringify(body) }),
  referenceBook: (id: number): Promise<{ ok: boolean; book: Record<string, unknown>; mechanisms: Array<Record<string, unknown>> }> =>
    j(`/reference/books/${id}`),
  referenceRetry: (id: number, text: string): Promise<{ ok: boolean; retried: number; succeeded: number; coverage: number; failed: number }> =>
    js(`/reference/books/${id}/retry`, { method: 'POST', body: JSON.stringify({ text }) }),
  mechanismToInspiration: (id: number): Promise<{ ok: boolean; inspirationId: number }> =>
    j(`/reference/mechanisms/${id}/to-inspiration`, { method: 'POST' }),
  mechanismToCraftCard: (id: number): Promise<{ ok: boolean; cardId: number }> =>
    j(`/reference/mechanisms/${id}/to-craft-card`, { method: 'POST' })
}
export const chapterMaterialsApi = {
  get: (novelId: number, chapterId: number): Promise<{
    ok: boolean
    sections: MaterialSectionData[]
    counts: { full: number; partial: number; empty: number }
    supplements: Array<{ id: number; sectionKey: string; content: string; source: string }>
    totalTokens: number
    budgetLimit: number
    availableSections: Array<{ key: string; label: string }>
  }> => j(`/novels/${novelId}/chapters/${chapterId}/materials`, undefined, LONG_TIMEOUT),
  addSupplement: (novelId: number, chapterId: number, body: { sectionKey: string; content: string; source?: string }): Promise<{ ok: boolean; supplement: { id: number } }> =>
    j(`/novels/${novelId}/chapters/${chapterId}/materials/supplement`, { method: 'POST', body: JSON.stringify(body) }),
  deleteSupplement: (novelId: number, chapterId: number, id: number): Promise<{ ok: boolean; deleted: boolean }> =>
    j(`/novels/${novelId}/chapters/${chapterId}/materials/supplement/${id}`, { method: 'DELETE' })
}

// 热点库（全局素材；联网采集只走服务端白名单源）
export interface HotspotRow {
  id: string
  title: string
  source: string
  date: string
  category: string
  url: string
  tags: string[]
  note: string
  createdAt?: string
  updatedAt?: string
}

// 词料库（全局素材；粘贴导入/删除；写章节按标签/关键词命中注入【素材参考】）
export interface LexiconRow {
  id: string
  text: string
  kind: string
  tags: string[]
  note: string
  source: string
  createdAt?: string
  updatedAt?: string
}

export const materialsApi = {
  lexiconAll: (): Promise<{ entries: LexiconRow[] }> => j('/materials/lexicon/all'),
  lexiconText: (text: string): Promise<{ ok: boolean; imported: number; problems: Array<Record<string, unknown>> }> =>
    j('/materials/lexicon/text', { method: 'POST', body: JSON.stringify({ text }) }),
  lexiconDelete: (id: string): Promise<{ ok: boolean }> => j(`/materials/lexicon/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  hotspotsAll: (): Promise<{ cards: HotspotRow[] }> => j('/materials/hotspots/all'),
  hotspotsText: (text: string): Promise<{ ok: boolean; imported: number; problems: Array<Record<string, unknown>> }> =>
    j('/materials/hotspots/text', { method: 'POST', body: JSON.stringify({ text }) }),
  hotspotDelete: (id: string): Promise<{ ok: boolean }> => j(`/materials/hotspots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  hotspotCollect: (body: { source: string; keyword?: string; limit?: number; category?: string }): Promise<{
    ok: boolean
    source: string
    fetched: number
    added: number
    skipped: number
    total: number
    report: string
  }> => j('/materials/hotspots/collect', { method: 'POST', body: JSON.stringify(body) }, LONG_TIMEOUT)
}

// P17-1：全局写法资产（/style-engine 全局页）
export const globalStyleApi = {
  list: (): Promise<{ assets: Array<{ id: number; novelId: number; name: string; global: boolean; novelTitle: string; features: Array<Record<string, unknown>> }> }> =>
    j('/novels/0/style/global'),
  create: (sample: string, name: string): Promise<{ features: Array<Record<string, unknown>> }> =>
    j('/novels/0/style/global', { method: 'POST', body: JSON.stringify({ sample, name }) }),
  importToNovel: (novelId: number, assetId: number): Promise<{ id: number }> =>
    j(`/novels/${novelId}/style/global/${assetId}/import`, { method: 'POST' })
}

// P17-2：资源页接口（推进模式库 / 世界样本库 / 知识库页）
export const resourcesApi = {
  storyModes: (): Promise<{ modes: Array<{ id: number; name: string; description: string; pattern: Record<string, unknown>; createdAt: string }> }> =>
    j('/story-modes'),
  storyModeCreate: (name: string, description: string, pattern: unknown): Promise<{ id: number }> =>
    j('/story-modes', { method: 'POST', body: JSON.stringify({ name, description, pattern }) }),
  storyModeDelete: (id: number): Promise<{ ok: boolean }> => j(`/story-modes/${id}`, { method: 'DELETE' }),
  worldTemplates: (): Promise<{ templates: Array<{ id: number; name: string; manual: Record<string, unknown>; factions: unknown[]; map: Record<string, unknown>; createdAt: string }> }> =>
    j('/world-templates'),
  worldTemplateFromNovel: (novelId: number, name: string): Promise<{ id: number }> =>
    j(`/world-templates/from-novel/${novelId}`, { method: 'POST', body: JSON.stringify({ name }) }),
  worldTemplateApply: (templateId: number, novelId: number): Promise<{ ok: boolean }> =>
    j(`/world-templates/${templateId}/apply/${novelId}`, { method: 'POST' }),
  worldTemplateDelete: (id: number): Promise<{ ok: boolean }> => j(`/world-templates/${id}`, { method: 'DELETE' }),
  knowledge: (): Promise<{ docs: Array<{ id: number; novelId: number; title: string; source: string; status: string; keywords: string; novelTitle: string; createdAt: string }> }> =>
    j('/knowledge'),
  knowledgeDelete: (id: number): Promise<{ ok: boolean }> => j(`/knowledge/${id}`, { method: 'DELETE' }),
  knowledgePatch: (id: number, body: { keywords: string }): Promise<{ ok: boolean }> =>
    j(`/knowledge/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  // P18 D1：基础角色模板库
  baseCharacters: (): Promise<{ templates: Array<{ id: number; name: string; profile: Record<string, unknown>; sourceNovelId: number | null; sourceTitle: string; createdAt: string }> }> =>
    j('/base-characters'),
  baseCharacterFromCharacter: (novelId: number, characterId: number): Promise<{ id: number }> =>
    j('/base-characters/from-character', { method: 'POST', body: JSON.stringify({ novelId, characterId }) }),
  baseCharacterApply: (templateId: number, novelId: number): Promise<{ id: number }> =>
    j(`/base-characters/${templateId}/apply`, { method: 'POST', body: JSON.stringify({ novelId }) }),
  baseCharacterDelete: (id: number): Promise<{ ok: boolean }> => j(`/base-characters/${id}`, { method: 'DELETE' })
}

export const agentsApi = {
  list: (): Promise<{ agents: Array<{ id: number; name: string; role: string; systemPrompt: string; description: string; bodyMd: string; skills: string[]; skillCount: number; skillIds: number[]; enabled: boolean; custom: boolean }> }> =>
    j('/agents'),
  create: (body: { name: string; role?: string; systemPrompt: string }): Promise<{ id: number }> =>
    j('/agents', { method: 'POST', body: JSON.stringify(body) }),
  patch: (id: number, patch: Record<string, unknown>): Promise<{ ok: boolean }> =>
    j(`/agents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  // v0.9.0（审查 #12）：补 delete——此前缺失迫使页面裸 fetch（dev 下拿到 index.html 假成功"已删除"）
  remove: (id: number): Promise<{ ok: boolean }> => j(`/agents/${id}`, { method: 'DELETE' }),
  // P29：技能挂载/卸载（body_md 结构化智能体）
  skillAttach: (agentId: number, skillId: number): Promise<{ ok: boolean }> =>
    j(`/agents/${agentId}/skills`, { method: 'POST', body: JSON.stringify({ skillId }) }),
  skillDetach: (agentId: number, skillId: number): Promise<{ ok: boolean }> =>
    j(`/agents/${agentId}/skills/${skillId}`, { method: 'DELETE' }),
  createCustom: (body: { name: string; description?: string; body_md?: string }): Promise<{ id: number }> =>
    js('/agents/custom', { method: 'POST', body: JSON.stringify(body) }),
  teamReview: (id: number, chapterId: number): Promise<{ review: Record<string, unknown> }> =>
    js(`/novels/${id}/team/review`, { method: 'POST', body: JSON.stringify({ chapterId }) })
}

// SSE 流式生成
export interface GenerateHandlers {
  onThinking?: (text: string) => void
  onDelta?: (text: string) => void
  onDone?: (payload: { content: string; wordCount: number; usage: Record<string, number>; persisted?: boolean; candidateVersionId?: number }) => void | Promise<void>
  onAborted?: (payload: { content: string; wordCount: number; persisted?: boolean; candidateVersionId?: number; localFallback?: boolean }) => void | Promise<void>
  onError?: (message: string) => void
  onContext?: (payload: Record<string, unknown>) => void
}

export async function generateChapterSse(
  novelId: number,
  chapterId: number,
  handlers: GenerateHandlers,
  signal?: AbortSignal,
  include?: string[],
  guidance?: string
): Promise<void> {
  const params = include && include.length > 0 ? `?include=${include.join(',')}` : ''
  let accumulated = ''
  let res: Response
  try {
    res = await fetch(`${getApiBaseUrl()}/novels/${novelId}/chapters/${chapterId}/generate${params}`, {
      method: 'POST',
      headers: authHeaders(),
      signal,
      body: guidance ? JSON.stringify({ guidance }) : undefined
    })
  } catch (err) {
    // P2.2 修复 #2：AbortError（用户取消）→ onAborted；其他网络错误 → onError
    // P9 A2：fetch 阶段被取消 → 兜底携带累积内容（此时尚未收到任何流，accumulated 为空）
    if (signal?.aborted) {
      await handlers.onAborted?.({ content: accumulated, wordCount: accumulated.length, localFallback: true })
    } else {
      handlers.onError?.(err instanceof Error ? err.message : String(err))
    }
    return
  }
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    handlers.onError?.(body?.error ?? `HTTP ${res.status}`)
    return
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let terminal = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const events = buf.split('\n\n')
      buf = events.pop() ?? ''
      for (const evt of events) {
        let type = 'message'
        let data = ''
        for (const line of evt.split('\n')) {
          if (line.startsWith('event: ')) type = line.slice(7)
          else if (line.startsWith('data: ')) data += line.slice(6)
        }
        if (!data) continue
        // P20（D1）：单事件解析失败只跳过该事件，不毁整个流（已生成内容保留）
        let payload: Record<string, unknown>
        try {
          payload = JSON.parse(data) as Record<string, unknown>
        } catch {
          console.warn('[sse] 忽略畸形事件:', type, data.slice(0, 80))
          continue
        }
        if (type === 'thinking') handlers.onThinking?.(String(payload.delta ?? ''))
        else if (type === 'delta') {
          const text = String(payload.text ?? '')
          accumulated += text
          handlers.onDelta?.(text)
        } else if (type === 'context') handlers.onContext?.(payload)
        // v0.9.0（审查 M4）：结构校验替代 as never——服务端降级路径省略 usage 时不再 TypeError
        else if (type === 'done') {
          terminal = true
          await handlers.onDone?.({
            content: String(payload.content ?? ''),
            wordCount: Number(payload.wordCount ?? 0),
            persisted: payload.persisted === false ? false : undefined,
            candidateVersionId: typeof payload.candidateVersionId === 'number' ? payload.candidateVersionId : undefined,
            usage: {
              cacheHit: Number((payload.usage as { cacheHit?: unknown } | undefined)?.cacheHit ?? 0)
            }
          })
          return
        } else if (type === 'aborted') {
          terminal = true
          await handlers.onAborted?.({
            content: String(payload.content ?? ''),
            wordCount: Number(payload.wordCount ?? 0),
            persisted: payload.persisted === false ? false : undefined,
            candidateVersionId: typeof payload.candidateVersionId === 'number' ? payload.candidateVersionId : undefined
          })
          return
        } else if (type === 'error') {
          terminal = true
          handlers.onError?.(String(payload.message ?? '未知错误'))
          return
        }
      }
    }
  } catch (err) {
    // P2.2 修复 #2：读取中断（用户取消或连接断开）
    // P9 A2：abort 后客户端停止读取，服务端 aborted 事件收不到 → 兜底携带已累积内容
    if (signal?.aborted && !terminal) {
      await handlers.onAborted?.({ content: accumulated, wordCount: accumulated.length, localFallback: true })
    } else {
      handlers.onError?.(err instanceof Error ? err.message : String(err))
    }
  } finally { reader.releaseLock() }
}

// 战役七（D176）：爆款能力（黄金三章/开篇规划/爽点循环/伏笔 F-01/张力 policy/角色弧光/brief/前30承诺）
export const campaign7Api = {
  goldenThree: (novelId: number, params?: OpeningPreferences & { n?: number; chapterIds?: number[] }): Promise<Record<string, unknown>> => {
    const q = new URLSearchParams()
    if (params?.n) q.set('n', String(params.n))
    if (params?.chapterIds?.length) q.set('chapterIds', params.chapterIds.join(','))
    if (typeof params?.expectConflict === 'boolean') q.set('expectConflict', params.expectConflict ? '1' : '0')
    if (typeof params?.expectPower === 'boolean') q.set('expectPower', params.expectPower ? '1' : '0')
    if (params?.openingStyle) q.set('openingStyle', params.openingStyle)
    const qs = q.toString()
    return j(`/novels/${novelId}/golden-three${qs ? `?${qs}` : ''}`)
  },
  platformRubric: (novelId: number, params?: { platform?: string; chapterIds?: number[] }): Promise<Record<string, unknown>> => {
    const q = new URLSearchParams()
    if (params?.platform) q.set('platform', params.platform)
    if (params?.chapterIds?.length) q.set('chapterIds', params.chapterIds.join(','))
    const qs = q.toString()
    return j(`/novels/${novelId}/platform-rubric${qs ? `?${qs}` : ''}`)
  },
  openingPlan: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/opening-plan`),
  saveOpeningPlan: (novelId: number, template: string): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/opening-plan`, { method: 'POST', body: JSON.stringify({ template }) }),
  payoffLoop: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/payoff-loop`),
  foreshadowCross: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/foreshadow-cross`),
  foreshadowCreate: (novelId: number, body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/foreshadow-cross`, { method: 'POST', body: JSON.stringify(body) }),
  foreshadowTransition: (novelId: number, id: number, body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/foreshadow-cross/${id}/transition`, { method: 'POST', body: JSON.stringify(body) }),
  tensionPolicy: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/tension-policy`),
  saveTensionPolicy: (novelId: number, body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/tension-policy`, { method: 'PUT', body: JSON.stringify(body) }),
  characterStages: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/character-stages`),
  brief: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/brief`),
  saveBrief: (novelId: number, body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/brief`, { method: 'PUT', body: JSON.stringify(body) }),
  confirmBrief: (novelId: number, key: string): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/brief/${encodeURIComponent(key)}/confirm`, { method: 'POST', body: JSON.stringify({}) }),
  promises: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/first30-promises`),
  savePromises: (novelId: number, body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/first30-promises`, { method: 'PUT', body: JSON.stringify(body) })
}

// 战役八（D177）：状态投影 / 轻检 / 别名候选队列 / next-action / 预算规划
export const stateApi = {
  nextAction: (novelId: number): Promise<Record<string, unknown>> => j(`/novels/${novelId}/next-action`),
  stateProjection: (novelId: number, chapterId?: number): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/state-projection${chapterId ? `?chapterId=${chapterId}` : ''}`),
  lightCheck: (novelId: number, chapterId?: number): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/light-check${chapterId ? `?chapterId=${chapterId}` : ''}`),
  aliasQueue: (novelId: number, status?: string): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/alias-queue${status ? `?status=${status}` : ''}`),
  adoptAlias: (novelId: number, candidateId: number, target?: string): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/alias-queue/${candidateId}/adopt`, { method: 'POST', body: JSON.stringify(target ? { target } : {}) }),
  dismissAlias: (novelId: number, candidateId: number): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/alias-queue/${candidateId}/dismiss`, { method: 'POST', body: JSON.stringify({}) }),
  budgetPlan: (novelId: number, body: Record<string, unknown>): Promise<Record<string, unknown>> =>
    j(`/novels/${novelId}/context/budget-plan`, { method: 'POST', body: JSON.stringify(body) })
}
