/**
 * skills/router.ts —— 技能按需路由（渐进披露：description 常驻、body 命中才加载）。
 *
 * 触发两路：
 *  1. 角色常驻：按智能体角色默认挂载（agent_skill）+ 技能 tags 含「常驻」；
 *  2. 语境条件：本章任务单（标题+摘要+goal_json）命中技能 tags 里的关键词。
 * 输出：命中的技能（按优先级排序、去重、限量）→ renderSkillsBlock 拼成提示词块。
 *
 * 只读、确定性：同一输入同结果；不调用模型。
 */
import type { DatabaseSync } from 'node:sqlite'
import { compareChinese } from '../utils/compareChinese'

export interface SkillRow {
  id: number
  name: string
  description: string
  body_md: string
  tags: string
}

export interface ResolvedSkill {
  name: string
  description: string
  tags: string[]
  matchedBy: 'role' | 'context'
  score: number
}

export interface ResolveSkillsOptions {
  /** 智能体角色（如 editor/reviewer/style_advisor）——取该角色默认挂载的技能 */
  role?: string
  /** 本章任务单文本（标题+摘要+目标）——按 tags 关键词命中 */
  taskText?: string
  /** 技能名白名单（只在这些技能里挑；不传=全部） */
  only?: string[]
  /** 最多取几个技能（默认 3） */
  limit?: number
  /** 正文总字数预算（默认 3500） */
  charBudget?: number
  /** 当前书 id：该书的自定义技能（novel_id=书）优先于内置技能（novel_id=0） */
  novelId?: number
}

/** 角色 → 内置技能名（与 seedSkills 的挂载保持一致，用于 seed 后按角色回退匹配） */
export const ROLE_DEFAULT_SKILLS: Record<string, string[]> = {
  editor: ['章尾钩子十三式', '章节开头与节奏', '冲突与张力'],
  reviewer: ['网文章节审校清单', '写前一致性自查', '描写与去 AI 味'],
  character_advisor: ['人物塑造（侧面揭示）', '对话与潜台词'],
  world_advisor: ['写前一致性自查', '叙事视角与时间'],
  style_advisor: ['描写与去 AI 味', '章节开头与节奏'],
  architect: ['长程结构与卷纲', '黄金三章与开篇留存', '爽点节奏与期待感'],
  volume_planner: ['长程结构与卷纲', '爽点节奏与期待感'],
  outline_designer: ['章节开头与节奏', '章尾钩子十三式'],
  pacing_designer: ['爽点节奏与期待感', '节奏与张力核查'],
  foreshadow_keeper: ['伏笔与回收', '写前一致性自查'],
  consistency_reviewer: ['网文章节审校清单', '写前一致性自查', '信息披露核查'],
  deai_editor: ['描写与去 AI 味', '改稿最小修改法'],
  book_analyst: ['拆书与仿写方法', '长程结构与卷纲'],
  title_planner: ['黄金三章与开篇留存', '读者承诺核查'],
  genre_advisor: ['黄金三章与开篇留存', '爽点节奏与期待感']
}

/** 任务单关键词 → 触发技能（关键词用 tags 同义；这里给出「文本特征 → 技能名」的显式映射，便于测试与调参） */
export const CONTEXT_TRIGGERS: Array<{ re: RegExp; skills: string[] }> = [
  { re: /对话|对白|交谈|说|问|答|喊|道[：:]|「|“|"/, skills: ['对话与潜台词'] },
  { re: /冲突|对峙|打斗|战斗|争吵|交手|厮杀|追杀|对峙|挑衅|反击|大战/, skills: ['冲突与张力'] },
  { re: /伏笔|回收|埋设|呼应|铺垫/, skills: ['伏笔与回收'] },
  { re: /闪回|回忆|倒叙|往事|想起|印象/, skills: ['叙事视角与时间'] },
  { re: /扩写|扩充|字数|加长/, skills: ['内容扩充（防注水）'] },
  { re: /开场|开头|开篇|第一幕/, skills: ['章节开头与节奏'] },
  { re: /人物|角色|性格|成长|变化|转变/, skills: ['人物塑造（侧面揭示）'] },
  { re: /黄金三章|前三章|开书|新书开篇/, skills: ['黄金三章与开篇留存'] },
  { re: /爽点|打脸|高潮|连载节奏|虐/, skills: ['爽点节奏与期待感'] },
  { re: /悬疑|谜|线索|反转|命案/, skills: ['悬疑与对比'] },
  { re: /卷纲|长线|三线|支线|换地图/, skills: ['长程结构与卷纲'] },
  { re: /审校|审稿|审核|改稿|问题清单|审读/, skills: ['网文章节审校清单'] },
  { re: /拆书|参考|仿写|拆解|对标/, skills: ['拆书与仿写方法'] },
  { re: /改稿|修复|修订|润色|最小修改/, skills: ['改稿最小修改法'] },
  { re: /承诺|期待|追读|爽点|欠账/, skills: ['读者承诺核查'] },
  { re: /信息披露|信息边界|泄露|剧透|揭秘|视角/, skills: ['信息披露核查'] },
  { re: /节奏|张力|拖拍|水章|平推/, skills: ['节奏与张力核查'] }
]

function splitTags(tags: string): string[] {
  return String(tags ?? '')
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
}

/**
 * 读取技能表（含按书自定义覆盖）：
 * - 内置技能 novel_id=0；某书的自定义技能 novel_id=书 id；
 * - 同名时「书自定义」覆盖「内置」（正文/描述/tags 用书自定义；仅该书生效，不影响其他书）；
 * - 书自定义独有（内置没有的同名也没有）→ 也进入候选（只在该书路由时出现）。
 */
function listSkills(db: DatabaseSync, novelId?: number): SkillRow[] {
  try {
    const rows = db
      .prepare('SELECT id, name, description, body_md, tags, novel_id FROM skill ORDER BY novel_id, id')
      .all() as unknown as Array<SkillRow & { novel_id?: number }>
    const base = new Map<string, SkillRow>()
    for (const r of rows) {
      const nid = Number(r.novel_id ?? 0)
      // 只收「内置(novel_id=0)」或「当前书(novel_id=bookId)」的技能行；其他书的行不参与
      if (nid !== 0 && (novelId === undefined || nid !== Number(novelId))) continue
      const prev = base.get(r.name)
      if (!prev) {
        base.set(r.name, r)
        continue
      }
      // 同名：书自定义（nid=当前书）覆盖内置（nid=0）
      const prevNid = Number((prev as SkillRow & { novel_id?: number }).novel_id ?? 0)
      if (nid !== 0 && prevNid === 0) base.set(r.name, r)
    }
    return [...base.values()]
  } catch {
    return []
  }
}

/** 按角色取挂载技能名（agent_skill 挂载 ∪ agent.skills_json） */
export function skillsForRole(db: DatabaseSync, role: string): string[] {
  const out: string[] = []
  const defaults = ROLE_DEFAULT_SKILLS[role] ?? []
  for (const n of defaults) out.push(n)
  try {
    const agent = db.prepare('SELECT id, skills_json FROM agent WHERE role = ? ORDER BY id LIMIT 1').get(role) as
      | { id: number; skills_json: string }
      | undefined
    if (agent) {
      const linked = db
        .prepare('SELECT s.name FROM agent_skill a JOIN skill s ON s.id = a.skill_id WHERE a.agent_id = ?')
        .all(agent.id) as Array<{ name: string }>
      for (const l of linked) out.push(l.name)
      try {
        const names = JSON.parse(agent.skills_json || '[]') as unknown
        if (Array.isArray(names)) for (const n of names) if (typeof n === 'string') out.push(n)
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return [...new Set(out)]
}

/** 解析本章应加载的技能（角色常驻 + 任务单条件），按得分排序、去重、限量与字数预算。 */
export function resolveSkills(db: DatabaseSync, opts: ResolveSkillsOptions = {}): ResolvedSkill[] {
  const all = listSkills(db, opts.novelId)
  if (all.length === 0) return []
  const limit = opts.limit ?? 3
  const byName = new Map(all.map((s) => [s.name, s]))
  const picked = new Map<string, ResolvedSkill>()
  const only = opts.only ? new Set(opts.only) : null

  const add = (name: string, matchedBy: 'role' | 'context', score: number): void => {
    const s = byName.get(name)
    if (!s) return
    if (only && !only.has(name)) return
    const prev = picked.get(name)
    if (prev) {
      prev.score = Math.max(prev.score, score) + (prev.matchedBy === 'role' && matchedBy === 'context' ? 1 : 0)
      return
    }
    picked.set(name, { name: s.name, description: s.description, tags: splitTags(s.tags), matchedBy, score })
  }

  // 1) 角色常驻
  if (opts.role) {
    for (const n of skillsForRole(db, opts.role)) add(n, 'role', 2)
  }
  // 2) tags 含「常驻」的技能（如钩子/节奏），但仅在给了任务文本/角色/白名单时启用
  if (opts.taskText || opts.role || opts.only) {
    for (const s of all) {
      if (splitTags(s.tags).includes('常驻')) add(s.name, 'role', 1)
    }
  }
  // 2b) 白名单 only 中未命中的技能仍可被显式点名加载（如按书覆盖验证）
  if (opts.only) {
    for (const n of opts.only) add(n, 'role', 1)
  }
  // 3) 任务单关键词条件触发（显式映射 + tags 词命中）
  const task = (opts.taskText ?? '').trim()
  if (task) {
    for (const trig of CONTEXT_TRIGGERS) {
      if (trig.re.test(task)) for (const n of trig.skills) add(n, 'context', 3)
    }
    for (const s of all) {
      const tags = splitTags(s.tags)
      if (tags.some((t) => t !== '常驻' && task.includes(t))) add(s.name, 'context', 2)
    }
  }

  const ranked = [...picked.values()].sort((a, b) => b.score - a.score || compareChinese(a.name, b.name))
  return ranked.slice(0, Math.max(0, limit))
}

/** 把技能正文拼成提示词块（渐进披露的「加载」步骤）；无命中返回空串。 */
export function renderSkillsBlock(db: DatabaseSync, opts: ResolveSkillsOptions = {}): string {
  const picked = resolveSkills(db, opts)
  if (picked.length === 0) return ''
  const budget = opts.charBudget ?? 3500
  const bodyByName = new Map<string, string>()
  for (const name of picked.map((p) => p.name)) {
    const row = db
      .prepare(
        'SELECT body_md FROM skill WHERE name = ? AND (novel_id = ? OR novel_id = 0) ORDER BY CASE WHEN novel_id = ? THEN 0 ELSE 1 END, id LIMIT 1'
      )
      .get(name, opts.novelId ?? 0, opts.novelId ?? 0) as { body_md: string } | undefined
    bodyByName.set(name, String(row?.body_md ?? '').trim())
  }
  const parts: string[] = []
  let used = 0
  for (const p of picked) {
    const body = bodyByName.get(p.name) ?? ''
    if (!body) continue
    if (used + body.length > budget && parts.length > 0) break
    const clipped = body.length > budget - used && parts.length === 0 ? body.slice(0, budget) + '…' : body
    parts.push(`### ${p.name}\n${clipped}`)
    used += clipped.length
  }
  if (parts.length === 0) return ''
  return `【本章写作技法（按需加载）】\n${parts.join('\n\n')}`
}

/** 对外：按技能名取正文（Issue/Skill 联动、技能详情用）。 */
export function getSkillByName(db: DatabaseSync, name: string): SkillRow | null {
  try {
    return (
      (db.prepare('SELECT id, name, description, body_md, tags FROM skill WHERE name = ? ORDER BY id LIMIT 1').get(name) as
        | SkillRow
        | undefined) ?? null
    )
  } catch {
    return null
  }
}
