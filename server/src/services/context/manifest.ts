// 上下文段清单（manifest，clean-room 借鉴 webnovel-writer 材料包分段清单）：
// 给写前上下文每一段标注 key/label/chars/tokens/source/version/completeness，
// 用于 context-preview 与作者自查（哪些段注入了、哪些为空/被裁剪、版本是否变化）。
import { estimateTokens, hashOf } from './hash'
import type { ContextSegment } from './types'

export interface ContextSegmentDef {
  key: string
  label: string
  markers: string[]
  source: string
  /** 可选段：未注入时也列入清单（completeness=empty），方便看到「缺段」 */
  optional?: boolean
}

export const CONTEXT_SEGMENT_DEFS: ContextSegmentDef[] = [
  { key: 'system', label: '系统提示', markers: [], source: 'prompt_asset:prose' },
  { key: 'contract', label: '书级合约/硬约束', markers: ['【不可变创作约束', '【创作偏好（尽量遵循）】', '【书级合约】'], source: 'constraint_engine+frozen', optional: true },
  { key: 'world', label: '世界观手册', markers: ['【世界观手册】'], source: 'world.manual/factions/map/timeline', optional: true },
  { key: 'characters', label: '角色账本', markers: ['【角色账本】'], source: 'character.roster', optional: true },
  { key: 'external', label: '外部资料直塞', markers: ['【外部资料】'], source: 'kb_doc.direct', optional: true },
  { key: 'guidance', label: '创作引导', markers: ['【创作引导】'], source: 'novel.guidance', optional: true },
  { key: 'writingRules', label: '写作要求', markers: ['【写作要求】'], source: 'novel.writingRules', optional: true },
  { key: 'perCall', label: '本次引导', markers: ['【本次引导】'], source: 'request.perCallGuidance', optional: true },
  { key: 'continuity', label: '未回收伏笔', markers: ['【未回收伏笔'], source: 'foreshadow.laid', optional: true },
  { key: 'facts', label: '已确认事实', markers: ['【已确认事实'], source: 'fact.confirmed', optional: true },
  { key: 'genre', label: '流派节奏与爽点', markers: ['【流派节奏模板', '【爽点兑现方式】'], source: 'genre_asset', optional: true },
  { key: 'triple', label: '三方会审约束', markers: ['【本章三方会审约束'], source: 'team.review', optional: true },
  { key: 'style', label: '绑定写法要求', markers: ['【绑定写法要求'], source: 'style_asset', optional: true },
  { key: 'spotlight', label: '本章角色特写', markers: ['【本章角色特写'], source: 'character.chapter', optional: true },
  { key: 'kb', label: '知识库检索', markers: ['【知识库检索'], source: 'kb_doc.tfidf', optional: true },
  { key: 'kb-trigger', label: '词条触发', markers: ['【词条触发（命中关键词）】'], source: 'kb_doc.keywords', optional: true },
  { key: 'kb-style', label: '已写章节参考', markers: ['【已写章节参考（相似片段）】'], source: 'chapter.prior.tfidf', optional: true },
  { key: 'skills', label: '写作技法路由', markers: ['【本章写作技法（按需加载）】'], source: 'skill.router', optional: true },
  { key: 'knowledge', label: '信息边界知识层', markers: ['【信息边界（章节写作必须遵守）】'], source: 'knowledge_ledger', optional: true },
  { key: 'materials', label: '素材召回（词料/热点）', markers: ['【素材参考'], source: 'lexicon+hotspot', optional: true },
  { key: 'hook', label: '上一章章尾钩子', markers: ['【上一章章尾钩子】'], source: 'hook_chain', optional: true },
  { key: 'location', label: '当前定位', markers: ['【当前定位】'], source: 'volume+beat+goal', optional: true },
  { key: 'timeline', label: '时间线最近事件', markers: ['【时间线（最近事件）】'], source: 'timeline_event', optional: true },
  { key: 'task', label: '本章任务单', markers: ['【本章任务单】'], source: 'chapter.goal_json' },
  { key: 'summary', label: '前文摘要/回顾', markers: ['【前文回顾】', '【书级智能上下文（必须遵守）】'], source: 'chapter.summary|smartContext', optional: true },
  { key: 'long-recap', label: '前文摘要检索（长篇）', markers: ['【前文摘要检索（按相关性）】'], source: 'long_range_recall', optional: true },
  { key: 'memory', label: '长期记忆', markers: ['【长期记忆（作者偏好与本书决定）】'], source: 'memory_entry', optional: true }
  ,{ key: 'supplement', label: '补充材料（作者手工）', markers: ['【补充材料（作者手工补充，必须参考）】'], source: 'chapter_material', optional: true }
  ,{ key: 'anti-ai', label: '反 AI 写作规则（全局默认）', markers: ['【反 AI 写作规则（默认全局生效）】'], source: 'prompt_asset:anti_ai', optional: true }
  ,{ key: 'style_samples', label: '风格样本（7 场景抽样）', markers: ['【风格样本（7 场景抽样，仅作语感参考）】'], source: 'style_sample', optional: true }
  ,{ key: 'craft_cards', label: '写作知识卡（TopK）', markers: ['【写作知识卡（按相关性 TopK）】'], source: 'craft_card', optional: true }
  ,{ key: 'length', label: '本章篇幅要求', markers: ['【本章篇幅要求】'], source: 'length_policy', optional: true }
  ,{ key: 'platform', label: '目标平台要求', markers: ['【目标平台要求（'], source: 'platform_profile', optional: true }
  ,{ key: 'promise', label: '前30章兑现承诺', markers: ['【本章承诺（前30章兑现契约）】'], source: 'first30_promise', optional: true }
]

interface FoundSegment {
  def: ContextSegmentDef
  start: number
  text: string
}

function findSegments(finalText: string): FoundSegment[] {
  const found: FoundSegment[] = []
  for (const def of CONTEXT_SEGMENT_DEFS) {
    if (def.markers.length === 0) {
      found.push({ def, start: 0, text: '' })
      continue
    }
    let best = -1
    for (const m of def.markers) {
      const idx = finalText.indexOf(m)
      if (idx >= 0 && (best < 0 || idx < best)) best = idx
    }
    if (best >= 0) found.push({ def, start: best, text: '' })
  }
  const starts = found.map((f) => f.start)
  for (const f of found) {
    if (f.def.markers.length === 0) {
      // 系统提示：到第一个其他段标记或尾部指令前
      const firstOther = starts.filter((s) => s > 0).sort((a, b) => a - b)[0]
      const end = firstOther !== undefined ? firstOther : finalText.length
      f.text = finalText.slice(0, end).trimEnd()
      continue
    }
    const next = starts.filter((s) => s > f.start).sort((a, b) => a - b)[0]
    const end = next !== undefined ? next : finalText.length
    f.text = finalText.slice(f.start, end).trimEnd()
  }
  return found
}

export function buildContextManifest(
  finalText: string,
  ranking?: Array<{ key: string; score: number; parts: Record<string, number> }>
): ContextSegment[] {
  const found = findSegments(finalText)
  const present = new Map(found.map((f) => [f.def.key, f]))
  const rankByKey = new Map((ranking ?? []).map((r) => [r.key, { score: r.score, parts: r.parts }]))
  const segments: ContextSegment[] = []
  for (const def of CONTEXT_SEGMENT_DEFS) {
    const hit = present.get(def.key)
    if (hit && hit.text) {
      const partial = hit.text.includes('…[已截断]')
      segments.push({
        key: def.key,
        label: def.label,
        chars: hit.text.length,
        tokens: estimateTokens(hit.text),
        source: def.source,
        version: hashOf(hit.text).slice(0, 8),
        completeness: partial ? 'partial' : 'full',
        ...(rankByKey.has(def.key) ? { rank: rankByKey.get(def.key) } : {})
      })
      continue
    }
    if (def.optional || def.key === 'system') {
      segments.push({
        key: def.key,
        label: def.label,
        chars: 0,
        tokens: 0,
        source: def.source,
        version: '',
        completeness: 'empty'
      })
    }
  }
  return segments
}
