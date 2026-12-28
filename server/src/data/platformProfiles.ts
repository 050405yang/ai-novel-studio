// 战役五（D174）：平台 profile 数据（参考值，待平台核实）
// 机制参考：oh-story story-publish/references/fanqie.md:5,21-34（MIT，字段分类与书名/简介约束思路）；
// AI-Novel-Writing-Assistant officialWritingPlatformProfiles.ts:6-78（AGPL-3.0，仅参考「平台×五阶段」结构，未复制代码/文案）。
// 本文件全部自写；所有规则 status 默认 reference，正式发布前需按平台后台最新要求核对。
export type PlatformKey = 'generic' | 'fanqie' | 'qidian' | 'jinjiang' | 'zhihu'
export type RuleStatus = 'reference' | 'verified'
export type PlatformStage = 'positioning' | 'planning' | 'drafting' | 'auditing' | 'repairing'

export interface ConstraintRule<T> {
  value: T
  status: RuleStatus
  note: string
}

export interface PlatformProfile {
  key: PlatformKey
  name: string
  status: RuleStatus
  note: string
  narrativeForms: string[]
  guidance: Record<PlatformStage, string>
  titleMaxLen: ConstraintRule<number>
  titleAllowedPunct: ConstraintRule<string>
  blurbMin: ConstraintRule<number>
  blurbMax: ConstraintRule<number>
  protagonistNameMaxLen: ConstraintRule<number>
  defaultChapterWords: ConstraintRule<[number, number]>
  paragraphRules: ConstraintRule<{ maxChars: number; blankLineBetweenParas: boolean; maxConsecutiveBlankLines: number }>
  quoteStyle: ConstraintRule<'curly' | 'corner'>
  ellipsisStyle: ConstraintRule<'cn' | 'dots'>
  forbiddenChars: ConstraintRule<string[]>
  forbidEmoji: ConstraintRule<boolean>
  maxTags: ConstraintRule<number>
  tagMaxLen: ConstraintRule<number>
}

const ref = <T>(value: T, note: string): ConstraintRule<T> => ({ value, status: 'reference', note })
const REF_NOTE = '参考规则，待平台核实'

const GENERIC: PlatformProfile = {
  key: 'generic', name: '通用（未指定平台）', status: 'reference',
  note: '未选择平台时的宽松默认规则；只做基本书名与正文格式检查，不按具体平台拦截。',
  narrativeForms: ['长篇连载', '中短篇', '自由投稿'],
  guidance: {
    positioning: '尚未选择目标平台：按题材与卖点定位，保留平台选择空间；确定平台后在发布资料面板切换。',
    planning: '按通用长篇节奏排纲：每章约 2000–3000 字，章末留钩子；选定平台后按其章长档位与节奏倾向调整。',
    drafting: '段落清晰、对话自然、标点规范；不塞入表情符号与装饰字符。',
    auditing: '通用审读关注：一致性、人物、情节结构、设定、伏笔、时间线、文风与可读性。',
    repairing: '修稿只改问题句，不改变事实与专名；需要平台格式时在发布资料面板选择平台后一键规范化。'
  },
  titleMaxLen: ref(30, '通用宽松上限；具体平台以对应 profile 为准'),
  titleAllowedPunct: ref('，。！？：；、·《》“”‘’—…', '通用允许的常见中文标点'),
  blurbMin: ref(20, REF_NOTE),
  blurbMax: ref(800, REF_NOTE),
  protagonistNameMaxLen: ref(8, REF_NOTE),
  defaultChapterWords: ref([1000, 5000], '通用章长区间，不用于拦截'),
  paragraphRules: ref({ maxChars: 400, blankLineBetweenParas: true, maxConsecutiveBlankLines: 2 }, REF_NOTE),
  quoteStyle: ref('curly', '中文弯引号'),
  ellipsisStyle: ref('cn', '中文省略号……'),
  forbiddenChars: ref([], '通用不额外禁用字符'),
  forbidEmoji: ref(false, '通用不拦截 emoji'),
  maxTags: ref(10, REF_NOTE),
  tagMaxLen: ref(20, REF_NOTE)
}

const FANQIE: PlatformProfile = {
  key: 'fanqie', name: '番茄小说', status: 'reference',
  note: '免费网文平台，移动端短段快节奏；书名偏短、简介需快速亮出卖点。',
  narrativeForms: ['免费长篇连载', '快节奏爽文', '都市/玄幻/悬疑'],
  guidance: {
    positioning: '面向免费阅读的泛读者：一句话卖点要直给，书名短而能看出题材或金手指。',
    planning: '章长口径约 1800–2600 字（常见 2200 字左右）；开头三章内亮出核心矛盾与第一次小兑现，章末钩子密、换型勤。',
    drafting: '段落短、对话多、信息推进快；单章 1 个主戏 + 至多 1 个过场，避免大段设定说明与长景物描写。',
    auditing: '重点看首屏抓力、章末钩子是否有效、爽点/期待是否兑现、段落是否过长、有无拖沓解释。',
    repairing: '优先压缩解释段、前置冲突、补动作与对话；修稿不新增设定，保持章长档位不超上限。'
  },
  titleMaxLen: ref(15, REF_NOTE),
  titleAllowedPunct: ref('！，？：【】', REF_NOTE),
  blurbMin: ref(50, REF_NOTE),
  blurbMax: ref(500, REF_NOTE),
  protagonistNameMaxLen: ref(5, REF_NOTE),
  defaultChapterWords: ref([1800, 2600], '参考排纲刻度约 2200 字/章'),
  paragraphRules: ref({ maxChars: 140, blankLineBetweenParas: true, maxConsecutiveBlankLines: 1 }, '移动端阅读建议短段'),
  quoteStyle: ref('curly', '中文弯引号'),
  ellipsisStyle: ref('cn', '中文省略号……'),
  forbiddenChars: ref(['★', '☆', '◆', '◇', '※'], REF_NOTE),
  forbidEmoji: ref(true, REF_NOTE),
  maxTags: ref(5, REF_NOTE),
  tagMaxLen: ref(10, REF_NOTE)
}

const QIDIAN: PlatformProfile = {
  key: 'qidian', name: '起点中文网', status: 'reference',
  note: '男频付费连载为主，重视设定体系、长线主线与章节钩子；章长档位高于免费平台。',
  narrativeForms: ['男频长篇连载', '付费订阅', '玄幻/仙侠/都市/科幻'],
  guidance: {
    positioning: '定位核心读者与长期追读理由：卖点落在设定规则、成长路径与长期对立上，书名保留题材辨识度。',
    planning: '章长口径约 2400–3600 字（常见 3000 字左右）；卷内冲突逐级升级，每 3–5 章安排一次兑现或反转，卷末留大钩子。',
    drafting: '设定交代嵌入行动与对话；单章聚焦一个目标与一个转折，章首有牵引、章尾有未完成动作或新信息。',
    auditing: '重点看设定自洽与规则边界、主线推进、爽点兑现密度、人物动机、章末钩子与注水段落。',
    repairing: '先修逻辑与设定冲突，再压缩重复说明；保留设定细节与伏笔线索，修稿后章长仍落在档位内。'
  },
  titleMaxLen: ref(20, REF_NOTE),
  titleAllowedPunct: ref('，。！？：；、·《》“”', REF_NOTE),
  blurbMin: ref(50, REF_NOTE),
  blurbMax: ref(500, REF_NOTE),
  protagonistNameMaxLen: ref(5, REF_NOTE),
  defaultChapterWords: ref([2400, 3600], '参考排纲刻度约 3000 字/章'),
  paragraphRules: ref({ maxChars: 200, blankLineBetweenParas: true, maxConsecutiveBlankLines: 1 }, REF_NOTE),
  quoteStyle: ref('curly', '中文弯引号'),
  ellipsisStyle: ref('cn', '中文省略号……'),
  forbiddenChars: ref(['★', '☆', '◆', '◇', '※'], REF_NOTE),
  forbidEmoji: ref(true, REF_NOTE),
  maxTags: ref(6, REF_NOTE),
  tagMaxLen: ref(12, REF_NOTE)
}

const JINJIANG: PlatformProfile = {
  key: 'jinjiang', name: '晋江文学城', status: 'reference',
  note: '女频情感向连载为主，重视人物关系推进、情绪张力与章节留白。',
  narrativeForms: ['女频长篇连载', '情感向', '言情/纯爱/无CP'],
  guidance: {
    positioning: '定位情感主线与读者情绪诉求：书名与简介突出关系张力或人物处境，避免堆砌空泛标签。',
    planning: '章长口径约 2600–3800 字（常见 3000 字左右）；感情线分阶段推进，章末留情绪悬念或关系变化钩子。',
    drafting: '用动作、对白潜台词与细节承载情绪；角色反应区分性格，避免直贴情绪标签与全知总结腔。',
    auditing: '重点看人物动机与关系变化是否有事件支撑、情绪转折是否铺垫、对白是否像真人、有无冒犯性表达。',
    repairing: '优先补足情绪铺垫与关系动因，删去说教与总结句；不强行制造冲突，保持人物口吻一致。'
  },
  titleMaxLen: ref(20, REF_NOTE),
  titleAllowedPunct: ref('，。！？：；、·《》“”', REF_NOTE),
  blurbMin: ref(50, REF_NOTE),
  blurbMax: ref(500, REF_NOTE),
  protagonistNameMaxLen: ref(5, REF_NOTE),
  defaultChapterWords: ref([2600, 3800], '参考排纲刻度约 3000 字/章'),
  paragraphRules: ref({ maxChars: 180, blankLineBetweenParas: true, maxConsecutiveBlankLines: 1 }, REF_NOTE),
  quoteStyle: ref('curly', '中文弯引号'),
  ellipsisStyle: ref('cn', '中文省略号……'),
  forbiddenChars: ref(['★', '☆', '◆', '◇', '※'], REF_NOTE),
  forbidEmoji: ref(true, REF_NOTE),
  maxTags: ref(6, REF_NOTE),
  tagMaxLen: ref(12, REF_NOTE)
}

const ZHIHU: PlatformProfile = {
  key: 'zhihu', name: '知乎盐选', status: 'reference',
  note: '短中篇故事/盐选专栏，首屏悬念与信息密度优先，单章可较长。',
  narrativeForms: ['短中篇故事', '第一人称/强悬念', '盐选专栏'],
  guidance: {
    positioning: '定位一句强悬念或反常识钩子：标题与开头要让读者立刻想知道「后来怎么了」。',
    planning: '章长口径约 1500–4000 字，可按故事节拍分段；前 150 字内抛出异常或冲突，段落转折密。',
    drafting: '开头直入事件，少铺垫；叙述者视角稳定，信息逐步揭示，段尾常留悬念。',
    auditing: '重点看首屏留存、悬念是否持续、信息释放节奏、逻辑自洽与结尾余味。',
    repairing: '把最抓人的冲突前置，删去慢热背景说明；保持叙述者口吻，不把悬念解释得过早。'
  },
  titleMaxLen: ref(30, REF_NOTE),
  titleAllowedPunct: ref('，。！？：；、·《》“”', REF_NOTE),
  blurbMin: ref(50, REF_NOTE),
  blurbMax: ref(500, REF_NOTE),
  protagonistNameMaxLen: ref(5, REF_NOTE),
  defaultChapterWords: ref([1500, 4000], REF_NOTE),
  paragraphRules: ref({ maxChars: 220, blankLineBetweenParas: true, maxConsecutiveBlankLines: 2 }, REF_NOTE),
  quoteStyle: ref('curly', '中文弯引号'),
  ellipsisStyle: ref('cn', '中文省略号……'),
  forbiddenChars: ref([], REF_NOTE),
  forbidEmoji: ref(true, REF_NOTE),
  maxTags: ref(5, REF_NOTE),
  tagMaxLen: ref(12, REF_NOTE)
}

export const PLATFORM_PROFILES: Record<PlatformKey, PlatformProfile> = {
  generic: GENERIC, fanqie: FANQIE, qidian: QIDIAN, jinjiang: JINJIANG, zhihu: ZHIHU
}
export const PLATFORM_KEYS: PlatformKey[] = ['generic', 'fanqie', 'qidian', 'jinjiang', 'zhihu']
export const PLATFORM_RULE_NOTICE = '参考规则，正式发布前请按平台后台最新要求核对'

export function isValidProfileKey(value: unknown): value is PlatformKey {
  return typeof value === 'string' && (PLATFORM_KEYS as string[]).includes(value)
}

export function getPlatformProfile(key: unknown): PlatformProfile {
  return isValidProfileKey(key) ? PLATFORM_PROFILES[key] : GENERIC
}

export function listPlatformProfiles(): Array<{
  key: PlatformKey; name: string; status: RuleStatus; note: string
  chapterWords: [number, number]; forms: string[]; ruleNotice: string
}> {
  return PLATFORM_KEYS.map((k) => {
    const p = PLATFORM_PROFILES[k]
    return { key: p.key, name: p.name, status: p.status, note: p.note, chapterWords: p.defaultChapterWords.value, forms: p.narrativeForms, ruleNotice: PLATFORM_RULE_NOTICE }
  })
}

export function platformBriefVars(profile: PlatformProfile): Record<string, string> {
  const words = profile.defaultChapterWords.value
  const target = Math.round((words[0] + words[1]) / 2)
  return {
    profileName: profile.name,
    profileKey: profile.key,
    chapterMin: String(words[0]),
    chapterMax: String(words[1]),
    chapterTarget: String(target),
    positioning: profile.guidance.positioning,
    planning: profile.guidance.planning,
    drafting: profile.guidance.drafting,
    auditing: profile.guidance.auditing,
    repairing: profile.guidance.repairing,
    titleRule: `书名不超过 ${profile.titleMaxLen.value} 字，可用标点：${profile.titleAllowedPunct.value || '无'}，${profile.forbidEmoji.value ? '不含 emoji；' : ''}不得为空`,
    blurbRule: `简介 ${profile.blurbMin.value}–${profile.blurbMax.value} 字；主角名不超过 ${profile.protagonistNameMaxLen.value} 字`,
    tagRule: `标签最多 ${profile.maxTags.value} 个、每个不超过 ${profile.tagMaxLen.value} 字`,
    paragraphRule: `段落建议不超过 ${profile.paragraphRules.value.maxChars} 字，段间${profile.paragraphRules.value.blankLineBetweenParas ? '空一行' : '不空行'}，连续空行不超过 ${profile.paragraphRules.value.maxConsecutiveBlankLines} 行`,
    quoteRule: profile.quoteStyle.value === 'corner' ? '引号用「」' : '引号用中文弯引号“”',
    ellipsisRule: profile.ellipsisStyle.value === 'dots' ? '省略号用 ...' : '省略号用……',
    forms: profile.narrativeForms.join('、'),
    ruleNotice: PLATFORM_RULE_NOTICE
  }
}
