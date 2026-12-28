import type { DatabaseSync } from 'node:sqlite'

// 战役三（D169）：反 AI 规则默认对所有书生效（不依赖 style_asset 绑定）
export const ANTI_AI_BLOCK_HEADER = '【反 AI 写作规则（默认全局生效）】'

function parseWords(raw: unknown): string[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

export function getGlobalAntiAi(db: DatabaseSync): { words: string[]; templates: string[] } {
  const rows = db
    .prepare("SELECT task_type, template FROM prompt_asset WHERE task_type IN ('anti_ai_lexicon','anti_ai_template')")
    .all() as Array<{ task_type: string; template: string }>
  const words: string[] = []
  const templates: string[] = []
  for (const r of rows) {
    for (const w of parseWords(r.template)) {
      if (r.task_type === 'anti_ai_lexicon' && !words.includes(w)) words.push(w)
      if (r.task_type === 'anti_ai_template' && !templates.includes(w)) templates.push(w)
    }
  }
  return { words, templates }
}

export function getAntiAiForNovel(db: DatabaseSync, novelId: number): { words: string[]; templates: string[]; lines: string[] } {
  const global = getGlobalAntiAi(db)
  const words = [...global.words]
  const templates = [...global.templates]
  try {
    const assets = db.prepare('SELECT anti_ai_rules_json FROM style_asset WHERE novel_id = ? ORDER BY id DESC').all(novelId) as Array<{ anti_ai_rules_json: string }>
    for (const a of assets) {
      for (const w of parseWords(a.anti_ai_rules_json)) if (!words.includes(w)) words.push(w)
    }
  } catch { /* ignore */ }
  const lines: string[] = []
  if (words.length > 0) lines.push(`- 禁止腔词：${words.join('、')}`)
  if (templates.length > 0) lines.push(`- 禁止模板句：${templates.join('；')}`)
  if (lines.length > 0) {
    lines.push('- 写前预防优先于写后清洗：用具体动作/细节替代套式表达，不写上帝视角总结腔，不用均匀排比句。')
  }
  return { words, templates, lines }
}

export function antiAiBlockForNovel(db: DatabaseSync, novelId: number): string {
  const r = getAntiAiForNovel(db, novelId)
  if (r.lines.length === 0) return ''
  return `${ANTI_AI_BLOCK_HEADER}\n${r.lines.join('\n')}`
}

export function scanAntiAiHits(text: string, words: string[], templates: string[]): Array<{ term: string; count: number; sample: string }> {
  const src = String(text ?? '')
  const out: Array<{ term: string; count: number; sample: string }> = []
  for (const term of [...words, ...templates]) {
    if (!term) continue
    const idx = src.indexOf(term)
    if (idx < 0) continue
    let count = 0
    let from = 0
    for (;;) {
      const at = src.indexOf(term, from)
      if (at < 0) break
      count += 1
      from = at + term.length
    }
    out.push({ term, count, sample: src.slice(Math.max(0, idx - 8), idx + term.length + 8) })
  }
  return out.sort((a, b) => b.count - a.count)
}

// ---------- 战役八（D177）：去 AI 味句式级/结构级规则（自写规则族与名称） ----------
// 思路参考 humanizer / qu-ai-wei / chinese-novelist-skill（MIT，模式族概念）；规则名/正则/阈值/文案全部自写。
export interface AiPatternHit { code: string; label: string; severity: 'warn' | 'info'; count: number; samples: string[]; escalated: boolean }
export interface AiPatternRule { code: string; label: string; severity: 'warn' | 'info'; test: (text: string, sents: string[]) => string[] }

function splitSents(text: string): string[] {
  return text.split(/[。！？!?\n]+/).map((s) => s.trim()).filter((s) => s.length >= 2)
}
function clipSample(s: string): string { return s.replace(/\s+/g, ' ').trim().slice(0, 80) }
function charStart(s: string): string { return s.replace(/^[“”"'「」『』\s]+/, '').slice(0, 2) }

const QUALIFIERS = ['似乎', '仿佛', '好像', '大概', '也许', '或许', '可能', '隐约']
const ENGINEERING_TIER1 = ['细纲', '卷纲', '大纲', '钩子', '爽点', '人设', '读者', '伏笔', '章节', '剧情']
const ENGINEERING_TIER2 = ['主角', '配角', '反派', '世界观', '设定', '主线']
const EXEMPT_CONTEXT = /穿书|穿越|系统提示|剧本|游戏|作者|现实|台词|旁白/

export const AI_PATTERN_RULES: AiPatternRule[] = [
  {
    code: 'AIP_NEGATE_ELEVATE', label: '先否定后抬高', severity: 'warn',
    test: (t) => splitSents(t).filter((s) => /(?:不是|并非|不单是|不只是)[^，。！？]{1,18}[，,]\s*(?:而是|更是|简直是)/.test(s) || /不是[^，。！？]{1,18}，\s*是/.test(s))
  },
  {
    code: 'AIP_PARALLEL_CHAIN', label: '长排比链（四连以上同头短句）', severity: 'warn',
    test: (t) => splitSents(t).filter((s) => {
      const clauses = s.split(/[，,、；;]/).map((c) => c.trim()).filter(Boolean)
      if (clauses.length < 4 || !clauses.every((c) => c.length <= 10)) return false
      const heads = new Map<string, number>()
      for (const c of clauses) heads.set(c[0], (heads.get(c[0]) ?? 0) + 1)
      return Math.max(...heads.values()) >= 3
    })
  },
  {
    code: 'AIP_START_REPEAT', label: '句首连续重复', severity: 'info',
    test: (t) => {
      const sents = splitSents(t)
      const out: string[] = []
      for (let i = 2; i < sents.length; i++) {
        const a = charStart(sents[i - 2]); const b = charStart(sents[i - 1]); const c = charStart(sents[i])
        if (a.length >= 2 && a === b && b === c) out.push(`${a}……（连续三句同头）`)
      }
      return out
    }
  },
  {
    code: 'AIP_QUALIFIER_STACK', label: '模糊限定词叠用', severity: 'info',
    test: (t) => splitSents(t).filter((s) => QUALIFIERS.filter((q) => s.includes(q)).length >= 2)
  },
  {
    code: 'AIP_DASH_CONNECTOR', label: '破折号万能连接', severity: 'warn',
    test: (t) => splitSents(t).filter((s) => (s.match(/——/g) ?? []).length >= 2)
  },
  {
    code: 'AIP_VAGUE_ATTRIBUTION', label: '模糊归因', severity: 'warn',
    test: (t) => splitSents(t).filter((s) => /据说|有人说|大家都说|众所周知|传言说|听说/.test(s))
  },
  {
    code: 'AIP_FALSE_CONSENSUS', label: '假共识/总结腔', severity: 'warn',
    test: (t) => splitSents(t).filter((s) => /我们都知道|众所周知|不难看出|不难发现|显而易见|毋庸置疑|总而言之|综上所述/.test(s))
  },
  {
    code: 'AIP_ENGINEERING_WORD', label: '工程词泄漏（tier1/2，穿书/现实语境豁免）', severity: 'warn',
    test: (t) => {
      const out: string[] = []
      for (const s of splitSents(t)) {
        if (EXEMPT_CONTEXT.test(s)) continue
        const hit = [...ENGINEERING_TIER1, ...ENGINEERING_TIER2].find((w) => s.includes(w) && !new RegExp(`[「『“"']${w}[」』”"']`).test(s))
        if (hit) out.push(`${hit}：${clipSample(s)}`)
      }
      return out
    }
  }
]

export function scanAiPatterns(text: string): { hits: AiPatternHit[]; total: number; escalated: boolean } {
  const src = String(text ?? '')
  const sents = splitSents(src)
  const hits: AiPatternHit[] = []
  for (const rule of AI_PATTERN_RULES) {
    const found = rule.test(src, sents)
    if (found.length === 0) continue
    // 按章聚集：warn 规则单类 ≥3 或总命中 ≥8 升级（escalated=true → 由审读落为 block 级 finding）
    const escalated = found.length >= 3
    hits.push({ code: rule.code, label: rule.label, severity: rule.severity, count: found.length, samples: found.slice(0, 3).map(clipSample), escalated })
  }
  const total = hits.reduce((a, h) => a + h.count, 0)
  const escalated = hits.some((h) => h.severity === 'warn' && h.escalated) || total >= 8
  return { hits, total, escalated }
}
