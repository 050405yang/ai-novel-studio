// 战役二（D168）：材料包十段聚合（把 manifest 段归入十段；缺段可补齐；支持作者补充材料）
export interface ManifestSegment {
  key: string
  label: string
  chars: number
  tokens: number
  source: string
  version: string
  completeness: 'full' | 'partial' | 'empty'
}

export interface SupplementRow {
  id: number
  sectionKey: string
  content: string
  source: string
  createdAt?: string
}

export interface MaterialSection {
  key: string
  index: number
  label: string
  segmentKeys: string[]
  completeness: 'full' | 'partial' | 'empty'
  chars: number
  tokens: number
  sources: string[]
  segments: ManifestSegment[]
  supplements: SupplementRow[]
  fillLabel: string
  fillAction: string
  fillHint: string
}

export const MATERIAL_SECTIONS: Array<{
  key: string
  label: string
  segmentKeys: string[]
  fillLabel: string
  fillAction: string
  fillHint: string
}> = [
  {
    key: 'task_outline', label: '本章任务与确认细纲', segmentKeys: ['system', 'length', 'task', 'skills'],
    fillLabel: '去细化本章', fillAction: 'refine', fillHint: '在工作台/卷规划点「细化」生成任务单，或补充手工材料'
  },
  {
    key: 'hard_constraints', label: '硬约束与禁区完成条件', segmentKeys: ['contract', 'guidance', 'writingRules', 'perCall', 'triple'],
    fillLabel: '去设定契约/约束', fillAction: 'open-workspace', fillHint: '在「书核契约 / 创作约束」填写硬约束、禁区与本书引导'
  },
  {
    key: 'facts_continuity', label: '当前事实与连续性', segmentKeys: ['continuity', 'facts', 'external', 'kb', 'kb-trigger', 'kb-style'],
    fillLabel: '状态回灌', fillAction: 'backfill', fillHint: '运行状态回灌或从世界书/知识库补充事实'
  },
  {
    key: 'cast_world_rules', label: '人物关系地点组织规则', segmentKeys: ['characters', 'spotlight', 'world', 'genre'],
    fillLabel: '去补世界书/角色', fillAction: 'open-workspace', fillHint: '在世界书与角色面板建立条目/角色/关系'
  },
  {
    key: 'time_info_boundary', label: '时间位置与信息边界', segmentKeys: ['location', 'timeline', 'knowledge'],
    fillLabel: '补时间线/信息边界', fillAction: 'open-workspace', fillHint: '补齐卷规划时间线或信息可见性规则'
  },
  {
    key: 'threads_promises', label: '故事线承诺线索', segmentKeys: ['hook', 'long-recap'],
    fillLabel: '生成钩子/续写', fillAction: 'open-workspace', fillHint: '上一章正文或卷纲线索存在后自动出现'
  },
  {
    key: 'recent_continuity', label: '近期正文衔接', segmentKeys: ['summary'],
    fillLabel: '补齐前文摘要', fillAction: 'open-workspace', fillHint: '已写章节摘要会自动注入；也可手工补充衔接材料'
  },
  {
    key: 'style_samples', label: '文风〔样本/写法/知识卡〕', segmentKeys: ['style', 'materials', 'style_samples', 'craft_cards'],
    fillLabel: '去写法引擎', fillAction: 'open-workspace', fillHint: '绑定写法规则/风格样本后自动注入'
  },
  {
    key: 'tentative_warnings', label: '暂定与警告', segmentKeys: ['memory'],
    fillLabel: '补充提醒', fillAction: 'supplement', fillHint: '长期记忆或作者补充提醒会进入本段'
  },
  {
    key: 'source_versions', label: '来源与版本清单', segmentKeys: [],
    fillLabel: '查看来源', fillAction: 'info', fillHint: '展示各段来源与版本；本段无需补料'
  }
]

export function sectionCompleteness(base: 'full' | 'partial' | 'empty', supplementCount: number): 'full' | 'partial' | 'empty' {
  if (base === 'partial') return 'partial'
  if (base === 'full') return 'full'
  return supplementCount > 0 ? 'full' : 'empty'
}

export function buildMaterialSections(
  segments: ManifestSegment[],
  supplements: SupplementRow[]
): { sections: MaterialSection[]; counts: { full: number; partial: number; empty: number } } {
  const byKey = new Map(segments.map((s) => [s.key, s]))
  const sections: MaterialSection[] = MATERIAL_SECTIONS.map((def, idx) => {
    const segs = def.segmentKeys.map((k) => byKey.get(k)).filter((s): s is ManifestSegment => Boolean(s))
    let base: 'full' | 'partial' | 'empty' = 'empty'
    if (segs.some((s) => s.completeness === 'partial')) base = 'partial'
    else if (segs.some((s) => s.completeness === 'full')) base = 'full'
    const sups = supplements.filter((s) => s.sectionKey === def.key)
    const completeness = sectionCompleteness(base, sups.length)
    const chars = segs.reduce((a, s) => a + s.chars, 0) + sups.reduce((a, s) => a + s.content.length, 0)
    const tokens = segs.reduce((a, s) => a + s.tokens, 0)
    const sources = [...new Set([...segs.filter((s) => s.chars > 0).map((s) => s.source), ...(sups.length ? ['author.supplement'] : [])])]
    if (def.key === 'source_versions') {
      const filled = segments.filter((s) => s.chars > 0)
      return {
        key: def.key, index: idx + 1, label: def.label, segmentKeys: [],
        completeness: filled.length > 0 ? 'full' : 'empty',
        chars: 0, tokens: 0,
        sources: [...new Set(filled.map((s) => s.source))].slice(0, 20),
        segments: filled, supplements: [],
        fillLabel: def.fillLabel, fillAction: def.fillAction, fillHint: def.fillHint
      }
    }
    return {
      key: def.key, index: idx + 1, label: def.label, segmentKeys: def.segmentKeys,
      completeness, chars, tokens, sources, segments: segs, supplements: sups,
      fillLabel: def.fillLabel, fillAction: def.fillAction, fillHint: def.fillHint
    }
  })
  const counts = { full: 0, partial: 0, empty: 0 }
  for (const s of sections) counts[s.completeness] += 1
  return { sections, counts }
}
