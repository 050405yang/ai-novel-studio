import { z } from 'zod'

export const LLM_KINDS = ['chapter_summary', 'foreshadow', 'timeline_event', 'world_fact', 'character_update', 'character_relation', 'memory_entry'] as const
const id = z.number().int().positive()
export const singleSettleSchema = z.object({
  llm: z.boolean().optional(),
  llmKinds: z.array(z.enum(LLM_KINDS)).min(1).optional()
}).strict()
export const settleScopeSchema = singleSettleSchema.extend({
  chapterId: id.optional(),
  chapterIds: z.array(id).min(1).optional(),
  confirmation: z.object({
    sources: z.record(z.string().regex(/^[1-9]\d*$/), z.string().regex(/^[a-f0-9]{64}$/)),
    llmKinds: z.array(z.enum(LLM_KINDS)).min(1),
    requests: id
  }).strict().optional(),
  fromChapter: id.optional(),
  toChapter: id.optional()
})
export type SettleOptions = Omit<z.input<typeof settleScopeSchema>, 'llmKinds'> & { llmKinds?: readonly string[] }

function invalid(message: string): never {
  throw Object.assign(new Error(message), { status: 400 })
}

export function modelKinds(scope: Record<string, unknown>) {
  if (scope.llm !== true) {
    if (scope.llmKinds !== undefined) invalid('使用 AI 提取类别时请先开启 AI')
    return []
  }
  const chosen = scope.llmKinds
  if (chosen === undefined) return LLM_KINDS
  const kinds = LLM_KINDS.filter(kind => Array.isArray(chosen) && chosen.includes(kind))
  if (!kinds.length) invalid('请选择至少一个有效的 AI 提取类别')
  return kinds
}

export function selectChapters(options: SettleOptions, chapters: readonly { id: number; content: string }[]) {
  const parsed = settleScopeSchema.safeParse(options)
  if (!parsed.success) invalid('请检查章节范围或 AI 提取类别')
  const opts = parsed.data
  const range = opts.fromChapter !== undefined || opts.toChapter !== undefined
  if (Number(opts.chapterId !== undefined) + Number(!!opts.chapterIds) + Number(range) > 1) {
    invalid('单章、指定章节和章节范围只能选择一种')
  }
  const selected = opts.chapterIds ?? (opts.chapterId !== undefined ? [opts.chapterId] : undefined)
  const unique = new Set(selected)
  // 章序按全书计算。先过滤空章会让后续章号前移，甚至把未选的正文发给模型。
  const inScope = selected
    ? chapters.filter(row => unique.has(row.id))
    : chapters.slice((opts.fromChapter ?? 1) - 1, opts.toChapter)
  const targets = inScope.filter(row => row.content?.trim()).map(row => row.id)
  if (selected && unique.size !== targets.length) invalid('章节不存在或没有正文，请重新选择本书已写章节')
  if (!targets.length) invalid('没有已写章节可提取')
  const kinds = modelKinds(opts)
  return {
    chapterIds: targets,
    mode: opts.chapterId ? 'single' : 'batch',
    ...(opts.llm === true ? { llm: true } : {}),
    ...(opts.llmKinds ? { llmKinds: kinds } : {})
  }
}
