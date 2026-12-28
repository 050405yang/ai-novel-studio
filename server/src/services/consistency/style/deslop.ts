/**
 * consistency/style/deslop.ts —— 「去 AI 味」改写工作台（确定性诊断，不自动改稿）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/style/deslop.mjs。
 * 只给「怎么说」的改法，不碰「说什么」；命中是线索不是判决，不自动删句。
 */
import { FAMILIES, familySummary, scanChapter, type FlavorHit } from './flavor'
import { crossChapterDevices } from './devices'

interface PlaybookEntry {
  label: string
  loss: string
  fix: string
  example: string
}

const PLAYBOOK: Record<string, PlaybookEntry> = {
  template: {
    label: '模板腔',
    loss: '句式像套子、情绪靠直说，读者读到这里会出戏。',
    fix: '能删标记词就删；情绪改成可感知的动作或生理反应，别用「他感到/心中涌起」。',
    example: '「他感到一阵紧张，心跳不由自主加快」→「他攥紧纸杯，水洒出来一些」。',
  },
  density: {
    label: '堆叠与停滞',
    loss: '长定语连串、段内信息不推进，读着发闷。',
    fix: '把长定语拆成短句或砍到只剩关键一个；停滞段问一句「这段推进了什么」，删掉重复的。',
    example: '「见过的、属于另一个世界的、沉默的那些人」→「那些人他都见过」，或直接白描。',
  },
  repeat: {
    label: '复读',
    loss: '同一节奏反复出现，像复制粘贴，节奏变平。',
    fix: '打散重复骨架：换句式、改长短、删掉最弱的一句；排比只留最有力的一条。',
    example: '「他看着她的眼睛，看着她的嘴唇，看着她的睫毛」→「他看着她。她没说话。」',
  },
  rhythm: {
    label: '节奏均匀',
    loss: '句子段落长短过于齐整，缺呼吸感。',
    fix: '紧张处拆成 3–8 字短句，日常处用 8–15 字；长短交错，别一种节奏到底。',
    example: '打斗：「他侧身。刀光一闪。血溅上墙。」',
  },
  device: {
    label: '跨章收尾复读',
    loss: '多章用同一套结尾装置（总结/升华/预告），读者会预判并跳过。',
    fix: '章尾改用动作、对话或悬念收束；同一种收尾跨章出现就换掉。',
    example: '「他终于明白生活的真谛」→「他把烟掐了，回屋睡觉。」',
  },
}

export interface DeslopLevel {
  key: 'light' | 'medium' | 'heavy'
  label: string
  maxDelete: number
  pass: string
}

const LEVELS: DeslopLevel[] = [
  { key: 'light', label: '轻度', maxDelete: 15, pass: '只做第 1 遍（去泛化）' },
  { key: 'medium', label: '中度', maxDelete: 25, pass: '第 1 遍 + 第 2 遍（去书面化）' },
  { key: 'heavy', label: '重度', maxDelete: 35, pass: '完整三遍（含第 3 遍回人味）' },
]

const PASSES = [
  { no: 1, name: '去泛化', rule: '删抽象情绪总结、假深度、空洞结论；意义膨胀缩到具体后果；工整对比打散。能删就删，不能删用具体细节替换。' },
  { no: 2, name: '去书面化', rule: '小说里的分析词（机制/结构/逻辑）、体制用语（进一步/落实）换日常表达；专业术语只留必要的。保留专业场景的正式用语。' },
  { no: 3, name: '回人味', rule: '每段补 1–2 个具体感官细节，区分角色语气，长短句交错。少即是多，别硬造真人感。' },
]

const PROTECT = [
  '人名/地名/数字/章节标题原样保留',
  '伏笔、钩子、因果锚点、情绪承接不可删——删前先确认 Doesn\'t break 情节',
  '确属剧情需要的命中可保留并说明理由，或登记本书白名单',
  '只改表达与用笔；改事件/动机/结果须先出设计提案获授权',
  '拿不准的标 [需复核]，不要直接删或塞回正文',
]

export interface DeslopInstruction {
  chapterId?: number
  quote?: string
  family: string
  label: string
  loss: string
  fix: string
  example: string
  hits: number
  chapters: number
  evidence: string
}

export interface DeslopResult {
  ok: boolean
  chapters: number
  families: Record<string, { hits: number; chapters: number }>
  instructions: DeslopInstruction[]
  currentInstructions?: DeslopInstruction[]
  passes: typeof PASSES
  protect: string[]
  level: DeslopLevel
  brief: string
  report: string
}

function passesFor(level: DeslopLevel): typeof PASSES {
  const n = level.key === 'light' ? 1 : level.key === 'medium' ? 2 : 3
  return PASSES.slice(0, n)
}

function buildBrief(instructions: DeslopInstruction[], passes: typeof PASSES, level: DeslopLevel, protect: string[], chapters: number, totalHits: number): string {
  const lines: string[] = [
    '# 去 AI 味改写 brief',
    `- 范围：${chapters} 章，命中 ${totalHits} 处；建议强度 ${level.label}（${level.pass}，删除上限 ≤${level.maxDelete}%）。`,
    '- 命中是线索不是判决：逐条看原文语境，确属剧情需要可保留并说明理由。',
    '',
    '## 改写步骤（按顺序）',
    ...passes.map((p) => `${p.no}. ${p.name}：${p.rule}`),
    '',
    '## 逐条问题与最小改法',
  ]
  if (instructions.length === 0) lines.push('- 确定性预检无命中；仍需通读看表达/用笔/故事三层。')
  for (const [i, ins] of instructions.entries()) {
    lines.push(`${i + 1}. [${ins.label}] ${ins.evidence}`)
    if (ins.loss) lines.push(`   - 读感损失：${ins.loss}`)
    if (ins.fix) lines.push(`   - 最小改法：${ins.fix}`)
    if (ins.example) lines.push(`   - 范例：${ins.example}`)
  }
  lines.push('', '## 保护清单（改「怎么说」不改「说什么」）')
  for (const p of protect) lines.push(`- ${p}`)
  lines.push('', '改稿前先备份原稿；改后按同口径复扫，重点看是否引入新套式。')
  return lines.join('\n')
}

// 命中摘要可能经过省略和折行。只从可验证的偏移或原样摘取的模板句取原文。
function uniqueSentence(text: string, hit: FlavorHit): string | undefined {
  let at = hit.at
  if (at < 0) {
    if (!hit.text || !['template', 'deChain'].includes(hit.kind)) return
    at = text.indexOf(hit.text)
    if (at < 0 || text.indexOf(hit.text, at + 1) >= 0) return
  }
  if (at >= text.length) return
  let start = at
  let end = at
  while (start > 0 && !/[。！？!?\r\n]/.test(text[start - 1]) && at - start <= 300) start--
  while (end < text.length && !/[。！？!?\r\n]/.test(text[end]) && end - start <= 300) end++
  if (end - start > 300) return
  if (end < text.length && !/[\r\n]/.test(text[end])) end++
  const quote = text.slice(start, end).trim()
  if (!quote || quote.length > 300 || text.indexOf(quote) !== text.lastIndexOf(quote)) return
  return quote
}

export function compileDeslop(args: { chapters?: Array<{ id?: number; number?: number; title?: string; text?: string }>; characters?: unknown; level?: string; chapterId?: number } = {}): DeslopResult {
  const chapters = Array.isArray(args?.chapters) ? args.chapters : []
  const usable = chapters.filter((c) => c && typeof c.text === 'string' && c.text.length > 0)
  if (usable.length === 0) {
    return {
      ok: false, chapters: 0, families: {}, instructions: [], passes: PASSES,
      ...(args.chapterId != null ? { currentInstructions: [] } : {}),
      protect: PROTECT, level: LEVELS[1], brief: '',
      report: '没有可用的正文（需要 chapters[].text 非空）。',
    }
  }
  const characters = Array.isArray(args?.characters) ? args.characters : undefined
  const scanned = usable.map((c) => scanChapter(c, { characters }))
  const families = familySummary(scanned)
  // 收尾装置（device 家族）：单章扫不出「跨章复读同一种收尾」，靠 devices 的跨章 4-gram 文档频率
  const dev = crossChapterDevices(usable.map((c, i) => ({ number: Number(c.number) || i + 1, text: String(c.text ?? '') })))
  if (dev.devices.length > 0) {
    const chapterSet = new Set<number>()
    for (const d of dev.devices) for (const n of d.chapters) chapterSet.add(n)
    families.device = {
      count: dev.devices.length,
      hits: dev.devices.length,
      chapters: chapterSet.size,
      items: dev.devices.slice(0, 6).map((d) => `第 ${d.chapters.join('/')} 章 章尾复读（${d.df} 章同句）：「${d.text.replace(/\s+/g, ' ').slice(0, 40)}」`),
    }
  }
  const instructions: DeslopInstruction[] = []
  const currentInstructions: DeslopInstruction[] = []
  const target = args.chapterId == null ? -1 : usable.findIndex((c) => c.id === args.chapterId)
  for (const key of Object.keys(FAMILIES)) {
    const fam = families[key]
    if (!fam || fam.hits === 0) continue
    const play = PLAYBOOK[key] ?? { label: FAMILIES[key], loss: '', fix: '', example: '' }
    const base = {
      family: key,
      label: play.label,
      loss: play.loss,
      fix: play.fix,
      example: play.example,
      hits: Number(fam.hits ?? 0),
      chapters: Number(fam.chapters ?? 0),
    }
    const items: string[] = Array.isArray(fam.items) ? fam.items.slice(0, 6) : []
    if (items.length === 0) items.push(`第 ${fam.chapters} 章共 ${fam.hits} 处`)
    for (const evidence of items) instructions.push({ ...base, evidence: String(evidence) })
    // 全书示例只取各类前六条。本章单列，长篇后段也能找到本章原文，跨章统计始终只读。
    if (target >= 0 && key !== 'device') {
      const chapter = scanned[target]
      for (const hit of chapter.hits.filter((h) => h.family === key).slice(0, 6)) {
        if (currentInstructions.length >= 18) break
        const quote = uniqueSentence(usable[target].text ?? '', hit)
        currentInstructions.push({
          ...base, chapterId: args.chapterId, hits: Number(hit.count ?? 1), chapters: 1,
          evidence: `第${chapter.number}章 ${hit.evidence}`, ...(quote ? { quote } : {})
        })
      }
    }
  }
  const totalHits = Object.values(families).reduce((n, f) => n + Number(f.hits ?? 0), 0)
  const wanted = typeof args?.level === 'string' ? args.level : ''
  const level = LEVELS.find((l) => l.key === wanted) ?? (totalHits >= 30 ? LEVELS[2] : totalHits >= 10 ? LEVELS[1] : LEVELS[0])
  const brief = buildBrief(instructions, passesFor(level), level, PROTECT, usable.length, totalHits)
  return {
    ok: true,
    chapters: usable.length,
    families: Object.fromEntries(Object.entries(families).map(([k, f]) => [k, { hits: Number(f.hits ?? 0), chapters: Number(f.chapters ?? 0) }])),
    instructions,
    ...(args.chapterId != null ? { currentInstructions } : {}),
    passes: passesFor(level),
    protect: PROTECT,
    level,
    brief,
    report: [
      `去味工作台：${usable.length} 章，命中 ${totalHits} 处，建议${level.label}（删除上限 ≤${level.maxDelete}%）。`,
      ...instructions.slice(0, 6).map((i) => `· ${i.label}：${i.evidence}`),
      instructions.length > 6 ? `· …另有 ${instructions.length - 6} 条，见 instructions / brief` : '',
      'brief 可直接交给模型/写手照着改；只改表达不改事实。',
    ].filter((s) => s !== '').join('\n'),
  }
}

export type { FlavorHit }
