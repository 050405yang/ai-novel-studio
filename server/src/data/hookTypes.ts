// 战役七（D176）：章首/章尾钩子类型表（全部自写命名、强度与判定规则）
// 思路参考 oh-story story-long-write/references/flow-outline.md:52-62 与 flow-drafting（MIT，未复制文案/阈值）。
import { CONFLICT_PATTERN, DEADLINE_PATTERN } from './openingSignals'

export type HookSide = 'open' | 'close'
export interface HookTypeDef {
  id: string
  name: string
  side: HookSide
  strength: 1 | 2 | 3
  /** 章尾：兼容旧 classifyHook 的 kind 归并；章首：用 pattern 判定 */
  legacyKinds?: string[]
  pattern?: RegExp
  rule: string
  description: string
}

export const HOOK_TYPES: HookTypeDef[] = [
  // 章尾 8 类（含无钩子兜底）
  { id: 'crisis_interrupt', name: '危机打断', side: 'close', strength: 3, legacyKinds: ['crisis'], rule: '危险/警报/来不及等词命中', description: '行动或安全被突然打断，下一章必须处理。' },
  { id: 'reveal_reversal', name: '亮牌反转', side: 'close', strength: 3, legacyKinds: ['reveal', 'identity'], rule: '真相/原来/身份揭露等词命中', description: '信息或身份翻面，读者重新理解前文。' },
  { id: 'choice_pressure', name: '选择逼迫', side: 'close', strength: 2, legacyKinds: ['dilemma'], rule: '“要…还是…”/“要么”句式命中', description: '主角被迫在两个代价间选择。' },
  { id: 'countdown_pressure', name: '倒计时压迫', side: 'close', strength: 2, legacyKinds: ['deadline'], rule: '倒计时/只剩/期限等词命中', description: '时间窗收紧，制造追读压力。' },
  { id: 'clue_reveal', name: '线索揭示', side: 'close', strength: 2, legacyKinds: ['clue', 'vanish'], rule: '神秘物件/消失等词命中', description: '抛出关键物件或异常线索。' },
  { id: 'emotional_cliff', name: '情绪悬崖', side: 'close', strength: 3, legacyKinds: ['threat', 'subtext'], rule: '威胁/承诺/潜台词等词命中', description: '关系或情绪推到临界点，悬而未决。' },
  { id: 'unfinished_blank', name: '未完成/留白', side: 'close', strength: 1, legacyKinds: ['unfinished', 'blank', 'sudden', 'question'], rule: '未说完的动作、问句或转折命中', description: '动作或问题停在一半，轻牵引。' },
  { id: 'echo_image', name: '回声意象', side: 'close', strength: 1, legacyKinds: ['echo', 'image'], rule: '重复意象/回声句命中', description: '用意象或回声句收束，余味型钩子。' },
  { id: 'none', name: '无钩子', side: 'close', strength: 1, legacyKinds: ['none'], rule: '未命中上述规则', description: '章末没有可识别的牵引。' },
  // 章首 6 类
  { id: 'open_conflict', name: '开场冲突', side: 'open', strength: 3, pattern: CONFLICT_PATTERN, rule: '开篇出现对抗动作或冲突短语', description: '直接把人放进正在发生的冲突。' },
  { id: 'open_anomaly', name: '异常开场', side: 'open', strength: 2, pattern: /(不对劲|异常|古怪|诡异|不应该|竟然|凭空|突然|忽然|却见|怎么会)/, rule: '首段出现异常/反常判断词', description: '先给一个不合常理的发现。' },
  { id: 'open_deadline', name: '时限开场', side: 'open', strength: 2, pattern: DEADLINE_PATTERN, rule: '开篇出现明确时限或倒计时', description: '用时限立刻启动任务。' },
  { id: 'open_question', name: '悬念开场', side: 'open', strength: 2, pattern: /[？?]|(为什么|究竟|到底|谁|哪里|秘密)/, rule: '首段出现问句或疑问词', description: '抛一个必须读下去才能回答的问题。' },
  { id: 'open_character', name: '人物锚点开场', side: 'open', strength: 1, pattern: /(我叫|我的名字|他叫|她叫|作为|身为|是一名|是一名)/, rule: '首段交代人物身份或处境', description: '用主角的处境与欲望锚定读者。' },
  { id: 'open_scene', name: '场景氛围开场', side: 'open', strength: 1, pattern: /(雨|雪|风|雾|夜|黄昏|清晨|灯|街|山|城)[^。！？!?]{0,12}(下|落|亮|静|冷|起|漫)/, rule: '首段以环境氛围切入', description: '先立画面与基调，再进入事件。' }
]

const CLOSE_BY_LEGACY = new Map<string, HookTypeDef>()
for (const t of HOOK_TYPES) for (const k of t.legacyKinds ?? []) CLOSE_BY_LEGACY.set(k, t)

export function hookTypeForLegacyKind(kind: string): HookTypeDef {
  return CLOSE_BY_LEGACY.get(kind) ?? HOOK_TYPES.find((t) => t.id === 'none')!
}
export function listHookTypes(side?: HookSide): HookTypeDef[] {
  return side ? HOOK_TYPES.filter((t) => t.side === side) : HOOK_TYPES
}
export function classifyOpeningHookType(text: unknown, windowChars = 260): { hookType: string; name: string; strength: number; side: 'open'; excerpt: string } {
  const head = String(text ?? '').slice(0, windowChars).replace(/\s+/g, ' ').trim()
  const excerpt = head.slice(0, 80)
  const opens = HOOK_TYPES.filter((t) => t.side === 'open')
  for (const t of opens) if (t.pattern?.test(head)) return { hookType: t.id, name: t.name, strength: t.strength, side: 'open', excerpt }
  return { hookType: 'open_unknown', name: '未识别开场类型', strength: 0, side: 'open', excerpt }
}
export const HOOK_TYPE_LABELS: Record<string, string> = { ...Object.fromEntries(HOOK_TYPES.map((t) => [t.id, t.name])), open_unknown: '未识别开场类型' }
