// 战役五（D174）：发布格式检查（纯确定性、零模型）
// 机制参考：oh-story story-publish/scripts/check-publish-format.js:16-27,185-221（MIT，FAIL/WARN 分级与书名规则思路），自写实现。
import { isValidProfileKey, type PlatformProfile } from '../../data/platformProfiles'

export type CheckLevel = 'fail' | 'warn' | 'pass'

export interface CheckResult {
  level: CheckLevel
  field: string
  code: string
  message: string
  index?: number
  chapterId?: number
  chapterTitle?: string
}

export interface PublishCheckSummary { fail: number; warn: number; pass: number }
export interface PublishCheckOutput { results: CheckResult[]; summary: PublishCheckSummary }
export interface CheckChapterInput { id?: number; title?: string; content: string }
export interface FormatCheckInput {
  profile: PlatformProfile
  fields: Record<string, string>
  chapters?: CheckChapterInput[]
}

// 变体选择符 FE0F 为组合字符，放在字符类外做联合匹配（避免 no-misleading-character-class 告警）
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]|\uFE0F/u
const EMOJI_GLOBAL_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]|\uFE0F/gu
const PUNCT_OR_SYMBOL_RE = /[\p{P}\p{S}]/u

export function hasEmoji(text: string): boolean {
  return EMOJI_RE.test(text)
}
export function stripEmoji(text: string): string {
  return text.replace(EMOJI_GLOBAL_RE, '')
}
export function charLen(text: string): number {
  return Array.from(text).length
}
export function countCjk(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}
export function parseTags(raw: string): string[] {
  return String(raw ?? '').split(/[,，、;；\n]/).map((t) => t.trim()).filter(Boolean)
}

function checkTitle(profile: PlatformProfile, title: string, results: CheckResult[]): void {
  const t = title.trim()
  if (!t) { results.push({ level: 'fail', field: 'book_title', code: 'TITLE_EMPTY', message: '书名不能为空：请在发布资料中填写书名或先设置小说标题' }); return }
  let ok = true
  if (charLen(t) > profile.titleMaxLen.value) {
    ok = false
    results.push({ level: 'fail', field: 'book_title', code: 'TITLE_TOO_LONG', message: `书名 ${charLen(t)} 字，超过平台上限 ${profile.titleMaxLen.value} 字：请删减到上限以内` })
  }
  if (profile.forbidEmoji.value && hasEmoji(t)) {
    ok = false
    results.push({ level: 'fail', field: 'book_title', code: 'TITLE_EMOJI', message: '书名包含 emoji：请删除表情符号' })
  }
  const allowed = new Set(Array.from(profile.titleAllowedPunct.value))
  const bad = Array.from(t).filter((ch) => PUNCT_OR_SYMBOL_RE.test(ch) && !allowed.has(ch) && !EMOJI_RE.test(ch))
  if (bad.length > 0) {
    ok = false
    results.push({ level: 'fail', field: 'book_title', code: 'TITLE_PUNCT', message: `书名含平台不允许的符号「${[...new Set(bad)].join(' ')}」：仅可用 ${profile.titleAllowedPunct.value || '无标点'}（或改用文字）` })
  }
  if (ok) results.push({ level: 'pass', field: 'book_title', code: 'TITLE_OK', message: `书名 ${charLen(t)} 字，符合「${profile.name}」参考规则` })
}

function checkBlurb(profile: PlatformProfile, blurb: string, results: CheckResult[]): void {
  const specific = profile.key !== 'generic'
  const b = blurb.trim()
  if (!b) {
    if (specific) results.push({ level: 'fail', field: 'blurb', code: 'BLURB_MISSING', message: `缺少简介：请填写 ${profile.blurbMin.value}–${profile.blurbMax.value} 字简介` })
    return
  }
  const len = charLen(b)
  if (len < profile.blurbMin.value) {
    results.push({ level: 'fail', field: 'blurb', code: 'BLURB_TOO_SHORT', message: `简介 ${len} 字，少于平台下限 ${profile.blurbMin.value} 字：请补充卖点与主线` })
  } else if (len > profile.blurbMax.value) {
    results.push({ level: 'fail', field: 'blurb', code: 'BLURB_TOO_LONG', message: `简介 ${len} 字，超过平台上限 ${profile.blurbMax.value} 字：请精简到上限以内` })
  } else {
    results.push({ level: 'pass', field: 'blurb', code: 'BLURB_OK', message: `简介 ${len} 字，符合参考区间` })
  }
}

function checkNameAndTags(profile: PlatformProfile, fields: Record<string, string>, results: CheckResult[]): void {
  const specific = profile.key !== 'generic'
  const name = (fields.protagonist_name ?? '').trim()
  if (!name) {
    if (specific) results.push({ level: 'fail', field: 'protagonist_name', code: 'NAME_MISSING', message: '缺少主角名：请填写主角名（用于平台资料与封面文案）' })
  } else if (charLen(name) > profile.protagonistNameMaxLen.value) {
    results.push({ level: 'fail', field: 'protagonist_name', code: 'NAME_TOO_LONG', message: `主角名 ${charLen(name)} 字，超过平台上限 ${profile.protagonistNameMaxLen.value} 字：请缩短或使用常用称呼` })
  } else {
    results.push({ level: 'pass', field: 'protagonist_name', code: 'NAME_OK', message: `主角名 ${charLen(name)} 字，符合参考规则` })
  }
  const tags = parseTags(fields.tags ?? '')
  if (tags.length === 0) {
    if (specific) results.push({ level: 'fail', field: 'tags', code: 'TAGS_MISSING', message: '缺少标签：请填写 1–' + profile.maxTags.value + ' 个题材/卖点标签（用逗号或顿号分隔）' })
  } else {
    let ok = true
    if (tags.length > profile.maxTags.value) {
      ok = false
      results.push({ level: 'fail', field: 'tags', code: 'TAGS_TOO_MANY', message: `标签 ${tags.length} 个，超过平台上限 ${profile.maxTags.value} 个：请合并或删减` })
    }
    tags.forEach((tag, i) => {
      if (charLen(tag) > profile.tagMaxLen.value) {
        ok = false
        results.push({ level: 'fail', field: 'tags', code: 'TAG_TOO_LONG', message: `第 ${i + 1} 个标签「${tag}」${charLen(tag)} 字，超过上限 ${profile.tagMaxLen.value} 字`, index: i })
      }
    })
    if (ok) results.push({ level: 'pass', field: 'tags', code: 'TAGS_OK', message: `标签 ${tags.length} 个，符合参考规则` })
  }
}

function checkChapter(profile: PlatformProfile, chapter: CheckChapterInput, index: number, results: CheckResult[]): void {
  const content = String(chapter.content ?? '')
  const base = { field: 'chapter', chapterId: chapter.id, chapterTitle: chapter.title, index }
  const start = results.length
  let hasIssue = false
  const push = (r: CheckResult): void => { results.push(r); if (r.level !== 'pass') hasIssue = true }
  if (profile.forbidEmoji.value && hasEmoji(content)) {
    push({ ...base, level: 'fail', code: 'CHAPTER_EMOJI', message: `第 ${index + 1} 章正文包含 emoji：平台不允许表情符号，请用一键修复移除或改写为文字` })
  }
  const forbidden = profile.forbiddenChars.value.filter((ch) => ch && content.includes(ch))
  if (forbidden.length > 0) {
    push({ ...base, level: 'fail', code: 'CHAPTER_FORBIDDEN_CHAR', message: `第 ${index + 1} 章正文含平台禁用字符「${forbidden.join(' ')}」：请删除或改为普通文字` })
  }
  const words = countCjk(content)
  const [minWords, maxWords] = profile.defaultChapterWords.value
  if (words > 0 && words < minWords) {
    push({ ...base, level: 'warn', code: 'CHAPTER_WORDS_LOW', message: `第 ${index + 1} 章 ${words} 字，低于平台参考档位 ${minWords}–${maxWords} 字：可扩写冲突/动作或确认平台短章政策` })
  } else if (words > maxWords) {
    push({ ...base, level: 'warn', code: 'CHAPTER_WORDS_HIGH', message: `第 ${index + 1} 章 ${words} 字，高于平台参考档位 ${minWords}–${maxWords} 字：可拆章或压缩过场` })
  }
  const paragraphs = content.split(/\n+/).map((p) => p.trim()).filter(Boolean)
  const longPara = paragraphs.find((p) => charLen(p) > profile.paragraphRules.value.maxChars)
  if (longPara) {
    push({ ...base, level: 'warn', code: 'PARAGRAPH_TOO_LONG', message: `第 ${index + 1} 章存在超过 ${profile.paragraphRules.value.maxChars} 字的段落（${charLen(longPara)} 字）：建议在动作/对话处拆段` })
  }
  const lines = content.split(/\r?\n/)
  let run = 0
  let maxRun = 0
  for (const line of lines) {
    if (line.trim() === '') { run += 1; if (run > maxRun) maxRun = run } else run = 0
  }
  const maxBlank = profile.paragraphRules.value.maxConsecutiveBlankLines
  if (maxRun > maxBlank + 1) {
    push({ ...base, level: 'warn', code: 'PARAGRAPH_BLANK_ABUSE', message: `第 ${index + 1} 章连续空行过多（最多允许 ${maxBlank} 个空行）：可用格式修复整理段间距` })
  }
  if (profile.quoteStyle.value === 'curly' && /["「」『』]/.test(content)) {
    push({ ...base, level: 'warn', code: 'QUOTE_STYLE', message: `第 ${index + 1} 章存在非弯引号（直引号/直角引号）：平台参考规则建议统一为中文弯引号“”` })
  } else if (profile.quoteStyle.value === 'corner' && /["“”]/.test(content)) {
    push({ ...base, level: 'warn', code: 'QUOTE_STYLE', message: `第 ${index + 1} 章引号风格不符：平台参考规则建议统一为「」` })
  }
  if (profile.ellipsisStyle.value === 'cn' && (/(?<!…)…(?!…)/.test(content) || /\.{3,}/.test(content) || /。{3,}/.test(content))) {
    push({ ...base, level: 'warn', code: 'ELLIPSIS_STYLE', message: `第 ${index + 1} 章省略号风格不符：平台参考规则建议统一为……` })
  } else if (profile.ellipsisStyle.value === 'dots' && /…/.test(content)) {
    push({ ...base, level: 'warn', code: 'ELLIPSIS_STYLE', message: `第 ${index + 1} 章省略号风格不符：平台参考规则建议统一为 ...` })
  }
  if (!hasIssue) {
    results.splice(start, 0, { ...base, level: 'pass', code: 'CHAPTER_OK', message: `第 ${index + 1} 章格式检查通过（${words} 字）` })
  }
}

export function formatCheck(input: FormatCheckInput): PublishCheckOutput {
  const { profile, fields } = input
  const results: CheckResult[] = []
  const platformVal = (fields.platform ?? '').trim()
  if (platformVal && !isValidProfileKey(platformVal)) {
    results.push({ level: 'fail', field: 'platform', code: 'PLATFORM_INVALID', message: `未知平台「${platformVal}」：可选 generic/fanqie/qidian/jinjiang/zhihu` })
  } else {
    results.push({ level: 'pass', field: 'platform', code: 'PLATFORM_OK', message: `平台：${profile.name}` })
  }
  checkTitle(profile, fields.book_title ?? '', results)
  checkBlurb(profile, fields.blurb ?? '', results)
  checkNameAndTags(profile, fields, results)
  // 通用 profile 不做正文严格检查（未选平台时不拦截导出）；具体平台逐章检查
  if (profile.key !== 'generic') {
    for (const [i, ch] of (input.chapters ?? []).entries()) checkChapter(profile, ch, i, results)
  }
  const summary: PublishCheckSummary = {
    fail: results.filter((r) => r.level === 'fail').length,
    warn: results.filter((r) => r.level === 'warn').length,
    pass: results.filter((r) => r.level === 'pass').length
  }
  return { results, summary }
}
