// 战役三（D169）：润色三批 + 确定性窄规则（不发明新散文；只做可预期规范化）
// 战役五（D174）：platform 批改为平台 profile 驱动（引号/省略号/禁用字符/段间距）；generic 保留旧行为
// 机制参考：oh-story story-deslop/scripts/normalize-punctuation.js:115-236（MIT，quote-mode/段间距思路），自写实现。
import { getPlatformProfile, type PlatformProfile } from '../../data/platformProfiles'
import { hasEmoji, stripEmoji } from '../publish/formatCheck'
export const POLISH_BATCHES = ['expression', 'rhythm', 'platform'] as const
export type PolishBatch = (typeof POLISH_BATCHES)[number]
export const POLISH_BATCH_LABELS: Record<PolishBatch, string> = {
  expression: '表达清理', rhythm: '节奏重塑', platform: '平台格式'
}
export interface PolishChange { batch: PolishBatch; rule: string; from: string; to: string }
export interface PolishResult { text: string; changes: PolishChange[] }

const AI_WORD_MAP: Array<[string, string]> = [
  ['缓缓', '慢慢'], ['不由得', '忍不住'], ['微微一怔', '愣了一下'], ['若有所思', '想了想'],
  ['喃喃自语', '低声说'], ['嘴角勾起', '笑了笑'], ['眼神一凛', '眼神一冷'], ['心中暗道', '心里想'],
  ['轻叹一声', '叹了口气'], ['沉默片刻', '沉默了一会儿'], ['定睛一看', '仔细一看'], ['瞳孔猛地一缩', '瞳孔一缩'],
  ['空气仿佛凝固', '屋里一下静了'], ['仿佛', '像'], ['仿佛在诉说着什么', '']
]
const CLICHE_PHRASES = ['值得注意的是', '不难发现', '综上所述', '总而言之', '换句话说', '与此同时，', '一时间，']
const HALF_TO_FULL: Array<[RegExp, string]> = [
  [/([\u4e00-\u9fff])\s*,\s*(?=[\u4e00-\u9fff“”"「」])/g, '$1，'],
  [/([\u4e00-\u9fff])\s*!\s*/g, '$1！'],
  [/([\u4e00-\u9fff])\s*\?\s*/g, '$1？'],
  [/([\u4e00-\u9fff])\s*:\s*/g, '$1：'],
  [/([\u4e00-\u9fff])\s*;\s*/g, '$1；'],
  [/([\u4e00-\u9fff])\.\s*(?=[\u4e00-\u9fff]|$)/g, '$1。']
]

function replaceAllWithChanges(
  text: string, batch: PolishBatch, rule: string, regex: RegExp, replacer: (m: string, ...args: string[]) => string
): { text: string; changes: PolishChange[] } {
  const changes: PolishChange[] = []
  const out = text.replace(regex, (m: string, ...args: string[]) => {
    const to = replacer(m, ...args)
    if (to !== m) changes.push({ batch, rule, from: m, to })
    return to
  })
  return { text: out, changes }
}

function cleanExpression(input: string): PolishResult {
  let text = input
  const changes: PolishChange[] = []
  // 1) 段首/句首套话删除
  for (const phrase of CLICHE_PHRASES) {
    if (!text.includes(phrase)) continue
    const r = replaceAllWithChanges(text, 'expression', `删除套话「${phrase}」`, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), () => '')
    text = r.text
    changes.push(...r.changes)
  }
  // 2) AI 腔词替换/删除（只做等价替换）
  for (const [from, to] of AI_WORD_MAP) {
    if (!text.includes(from)) continue
    const r = replaceAllWithChanges(text, 'expression', `AI 腔词「${from}」→「${to || '删除'}」`, new RegExp(from, 'g'), () => to)
    text = r.text
    changes.push(...r.changes)
  }
  // 3) 叠字误写
  const dup = replaceAllWithChanges(text, 'expression', '重复「的」', /的的/g, () => '的')
  text = dup.text
  changes.push(...dup.changes)
  return { text, changes }
}

function reshapeRhythm(input: string): PolishResult {
  let text = input
  const changes: PolishChange[] = []
  // 1) 长句按逗号拆分（>80 字句子在 50-70 字处最近逗号改句号）
  const lines = text.split('\n')
  const outLines = lines.map((line) => {
    const matches = line.match(/[^。！？!?…]+[。！？!?…]*/g) ?? [line]
    const rebuilt = matches.map((sent) => {
      let s = sent
      while (s.length > 80) {
        const head = s.slice(0, 80)
        let cut = -1
        for (let i = Math.min(head.length - 1, 70); i >= 45; i--) {
          if (s[i] === '，') { cut = i; break }
        }
        if (cut < 0) break
        changes.push({ batch: 'rhythm', rule: '长句拆分（逗号改句号）', from: s.slice(0, 90), to: `${s.slice(0, cut)}。` })
        s = `${s.slice(0, cut)}。${s.slice(cut + 1)}`
      }
      return s
    }).join('')
    return rebuilt
  })
  text = outLines.join('\n')
  // 2) 标点规范化（连续感叹/问号/省略号/破折号）
  const punctRules: Array<[string, RegExp, string, string]> = [
    ['连续感叹号合并', /！{2,}/g, '！', '合并连续感叹号'],
    ['连续问号合并', /？{2,}/g, '？', '合并连续问号'],
    ['省略号规范', /(\.{3,}|。{3,}|…{2,})/g, '……', '省略号规范为……'],
    ['破折号规范', /—{2,3}/g, '——', '破折号规范为——']
  ]
  for (const [, re, to, rule] of punctRules) {
    const r = replaceAllWithChanges(text, 'rhythm', rule, re, () => to)
    text = r.text
    changes.push(...r.changes)
  }
  return { text, changes }
}

function formatPlatform(input: string, profile: PlatformProfile = getPlatformProfile('generic')): PolishResult {
  let text = input
  const changes: PolishChange[] = []
  // 1) 中文语境半角标点转全角
  for (const [re, to] of HALF_TO_FULL) {
    const r = replaceAllWithChanges(text, 'platform', '中文半角标点转全角', re, (_m: string, p1 = '') => to.replace('$1', p1))
    text = r.text
    changes.push(...r.changes)
  }
  // 2) 引号风格（profile.quoteStyle：curly → “”；corner → 「」）；只改成对引号，不改引号内文字
  if (profile.quoteStyle.value === 'corner') {
    const curly = replaceAllWithChanges(text, 'platform', '弯引号转直角引号「」', /“([^”]*)”/g, (_m: string, inner = '') => `「${inner}」`)
    text = curly.text; changes.push(...curly.changes)
    let open = true
    const straight = replaceAllWithChanges(text, 'platform', '直引号转直角引号「」', /"/g, () => { const q = open ? '「' : '」'; open = !open; return q })
    text = straight.text; changes.push(...straight.changes)
  } else {
    const corner = replaceAllWithChanges(text, 'platform', '直角引号转中文弯引号', /「([^」]*)」/g, (_m: string, inner = '') => `“${inner}”`)
    text = corner.text; changes.push(...corner.changes)
    let open = true
    const quoteRule = replaceAllWithChanges(text, 'platform', '直引号转中文引号', /"/g, () => {
      const q = open ? '“' : '”'
      open = !open
      return q
    })
    text = quoteRule.text
    changes.push(...quoteRule.changes)
  }
  // 3) 省略号风格（cn → ……；dots → ...）
  if (profile.ellipsisStyle.value === 'dots') {
    const dots = replaceAllWithChanges(text, 'platform', '省略号转 ...', /…{1,2}|。{3,}|\.{4,}/g, () => '...')
    text = dots.text; changes.push(...dots.changes)
  } else {
    const single = replaceAllWithChanges(text, 'platform', '省略号规范为……', /(?<!…)…(?!…)|。{2,}|\.{3,}/g, () => '……')
    text = single.text; changes.push(...single.changes)
  }
  // 4) 去禁用字符 / emoji（profile 约束；先删显式禁用字符，避免符号被 emoji 类吞掉而丢改动说明）
  const forbidden = profile.forbiddenChars.value.filter((ch) => ch && text.includes(ch))
  if (forbidden.length > 0) {
    let cleaned = text
    for (const ch of forbidden) cleaned = cleaned.split(ch).join('')
    changes.push({ batch: 'platform', rule: `移除平台禁用字符「${forbidden.join('')}」`, from: text.slice(0, 24), to: cleaned.slice(0, 24) })
    text = cleaned
  }
  if (profile.forbidEmoji.value && hasEmoji(text)) {
    const cleaned = stripEmoji(text)
    changes.push({ batch: 'platform', rule: '移除 emoji（平台禁止）', from: text.slice(0, 24), to: cleaned.slice(0, 24) })
    text = cleaned
  }
  // 5) 段落规范：去行尾空白 + 段间空行（profile 控制）/压缩多余空行
  const paras = text.split(/\n+/).map((p) => p.replace(/[\s\u3000]+$/g, '').replace(/^[\s\u3000]+/g, '')).filter((p) => p.trim())
  const sep = profile.paragraphRules.value.blankLineBetweenParas ? '\n\n' : '\n'
  const normalized = paras.join(sep)
  if (normalized !== text) {
    changes.push({ batch: 'platform', rule: '段落规范化（段间空行/去首尾空白）', from: text.slice(0, 40), to: normalized.slice(0, 40) })
  }
  text = normalized
  return { text, changes }
}

export function applyPolishBatch(text: string, batch: PolishBatch, profile?: PlatformProfile): PolishResult {
  if (batch === 'expression') return cleanExpression(text)
  if (batch === 'rhythm') return reshapeRhythm(text)
  return formatPlatform(text, profile ?? getPlatformProfile('generic'))
}

export function applyPolishBatches(text: string, batches: PolishBatch[] = [...POLISH_BATCHES], profile?: PlatformProfile): PolishResult {
  let cur = text
  const changes: PolishChange[] = []
  for (const b of POLISH_BATCHES) {
    if (!batches.includes(b)) continue
    const r = applyPolishBatch(cur, b, profile)
    cur = r.text
    changes.push(...r.changes)
  }
  return { text: cur, changes }
}
