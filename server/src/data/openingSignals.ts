/**
 * 开篇只记录文本证据。章首分类、首处位置和密度共用同一个非全局正则，
 * 避免同一条线索在三处得出相反结论。短语是线索，不代替对情节的判断。
 */
const conflictPhrases = [
  '抢走', '抢夺', '夺走', '拒绝', '冷笑', '怒斥', '怒吼', '怒喝', '暴怒', '质问',
  '争吵', '背叛', '对峙', '嘲讽', '呵斥', '破口大骂', '咒骂',
  '逼问', '逼迫', '逼婚', '相逼', '滚出去', '滚蛋', '逐出', '赶出家门', '断绝关系',
  '刺杀', '追杀', '追捕', '谋杀', '杀死', '逃命', '逃亡',
  '殴打', '毒打', '扭打', '厮打', '打斗', '打伤', '挥拳', '拔刀', '持刀', '刀架在',
  '撕扯', '砸碎', '拦住去路', '拦住了去路', '血泊', '鲜血', '流血', '死尸', '死亡'
]
// 排除明确否认或已经化解的情形，保留“不是没有危险”“没能逃脱”。
// 只看紧贴线索的短语，不跨标点处理整句，保证后续线索仍能被找到。
const notDenied = /(?<!(?<!不是|并非)(?:没(?:有)?|并无|并不|从未|并未|未曾|不存在|毫无)(?:发生|出现|受到|收到|遭到)?(?:过|了)?(?:任何|什么|一点|丝毫)?(?:生命|安全)?)/
function unresolved(words: RegExp): string {
  const avoided = /(?<!(?<!没有|没能|未能|未)(?:解除|排除|避开|避免|化解)(?:了)?(?:生命|安全)?)/
  const resolved = /(?!(?:早就|早已|已经|已)?(?:解除|过去|化解|消失|已过))/
  return avoided.source + '(?:' + words.source + ')' + resolved.source
}
export const CRISIS_PATTERN = new RegExp(
  notDenied.source + unresolved(/危险|危机|警报|杀意/) + '|迫在眉睫|来不及|龟裂|碎裂'
)

// 单字必须有动作对象、命令语境等证据。前后缀断言保留动词在原文中的位置。
const actions = [
  /杀了(?!菌)|一拳(?!大[小的])|(?<![水粥汤])滚开/,
  /打(?=(?:了|过)?[你我他她它](?!(?:的)?(?:一个|几个|半天的)?(?:电话|手机))|过来|上来|下去|向(?!球门|篮筐))/,
  /(?:杀|抢|逼|骂|踹)(?=(?:了|过)?[你我他她它]|过来|上来|下去|向)/,
  /追赶(?=着?[你我他她它]|逃犯|凶手|刺客|小偷)/,
  /骂(?=了|道|人|着|出声)|踹(?=开|上|倒|翻)|砸(?=向|在|下|过来)|喝(?=道|止|令)/,
  /(?<=握紧|握紧了|举起|举起了|挥起|抽出|拔出)(?:刀(?!叉)|拳头|匕首|长剑)/,
  /(?<=^|[“「『"‘，。！？、：\s!?]|给我)(?:滚|杀)(?=[！!。？?，、…」』”"\s]|$)/,
  /(?:别|不许|不准|休想)(?:再)?(?:进|回|踏进|踏入)(?:这(?:个)?|那(?:个)?|我|咱们)?家(?:门)?/,
  /(?:赶|撵|逐)(?:走|出|了)?(?:他|她|你|我)?(?:出|离开)(?:这(?:个)?)?家门/
]
const conflictSources = [
  unresolved(/威胁|冲突|危机|危险|杀意/),
  conflictPhrases.join('|'),
  ...actions.map((re) => re.source)
]
// 先筛短语，再检查前文，避免在整章的每个字前反复查找否定词。“没有逃脱”仍提示险境。
const conflictBody = '(?:' + conflictSources.join('|') + ')'
export const CONFLICT_PATTERN = new RegExp('逃脱|(?=' + conflictBody + ')' + notDenied.source + conflictBody)

export function countConflictSignals(text: string): number {
  return text.match(new RegExp(CONFLICT_PATTERN.source, 'g'))?.length ?? 0
}

// “还有一行字”“只剩钥匙”只表示数量。时间单位、显式期限或限时动作才标记倒计时。
export const DEADLINE_PATTERN = /倒计时|期限|来不及|(?:(?:只|还|仅)剩下?|还有)[零〇一二两三四五六七八九十百千万几半数\d]{1,8}(?:个)?(?:时辰|小时|分钟|秒钟|刻钟|星期|天(?!年假|假期)|年(?!级|假)|秒|日(?!记|报)|周|月(?!饼|票)|夜)|(?:今晚|明日|天黑前|天亮前)[^。！？!?\n]{0,8}(?:必须|截止|最后|否则|之前|为限)/

export const GOLDEN_FINGER_KEYWORDS = [
  '金手指', '系统', '面板', '签到', '重生', '穿越', '觉醒', '异能', '天赋', '功法', '神器', '外挂', '技能'
]
const powerPattern = new RegExp(GOLDEN_FINGER_KEYWORDS.join('|'), 'g')
const mundaneSystem = /(?:供暖|供水|供电|管理|操作|导航|办公|监控|支付|门禁|安全|医疗|教育|排水|交通|电脑|手机|报警|空调|消防|信息|登录|控制|公司|企业|考勤|业务|后台)(?:的)?$/
const deniedPower = /(?:没(?:有|能)?|并无|并非|并未|未能|未|不是|从未|哪有|未曾|毫无|既无|也无)(?:任何|什么|所谓的)?(?:获得|拥有|激活|绑定|觉醒|解锁)?(?:过|了)?(?:任何|什么|所谓的|特殊)?(?:系统|属性|任务|技能|天赋)?$/

function isPower(keyword: string, left: string, right: string): boolean {
  if (deniedPower.test(left)) return false
  switch (keyword) {
    case '金手指':
      return true
    case '功法':
      return !(left.endsWith('成') && /^(?:则|宝|门)/.test(right))
    case '异能':
      return !left.endsWith('差') && !/^(?:源|力测试)/.test(right)
    case '系统':
      if (mundaneSystem.test(left)) return false
      return /(?:签到|宿主|抽奖|任务|修仙|逆袭|攻略|绑定(?:了)?|激活(?:了)?|觉醒(?:了)?)$/.test(left)
        || /^(?:面板|提示音|[，：: ]*宿主|(?:已|成功)?(?:激活|绑定|觉醒|降临|发放奖励))/.test(right)
    case '面板':
      return /(?:属性|任务|角色|修炼|技能|天赋|等级|状态)$/.test(left)
        || /(?:眼前|脑海|识海|虚空)[^，,。！？\n]{0,8}(?:浮现|出现|浮出|弹出)[^，,。！？\n]{0,4}$/.test(left)
    case '签到':
      return /^(?:成功)?[，,：: ]*(?:奖励|获得|解锁)(?:功法|法力|修为|灵石|神器|异能)/.test(right)
    case '重生':
      if (/(?:看|注|尊|侧|着)$/.test(left) && /^(?:意|计|物|态|源|理)/.test(right)) return false
      return !/(?:浴火|涅槃|获得|迎来|劫后)$/.test(left) && !/^(?:活|命|日|产|父母)/.test(right)
    case '穿越':
      return /^(?:了)?(?:(?:到|回|至)了?)?(?:异界|异世|古代|过去|未来|时空|朝代|大唐|修真界|[一二三四五六七八九十百千\d]+年前)/.test(right)
        || /^(?:者|成了|到书中)/.test(right)
    case '觉醒':
      return /^(?:了|出)?(?:血脉|武魂|异能|天赋|灵根|能力|技能|系统|魔力|前世记忆)/.test(right)
        || /(?:血脉|武魂|灵根|魔力|异能|前世记忆)$/.test(left)
    case '外挂':
      return /(?:开启|绑定|激活|获得|解锁)(?:了)?$/.test(left)
    case '神器':
      return /(?:上古|远古|传说中的|认主的|召唤(?:出)?|获得(?:了)?)$/.test(left) || /^(?:认主|现世|出世)/.test(right)
    case '天赋':
    case '技能':
      return /(?:觉醒|激活|解锁|抽取|复制|掠夺|吞噬)(?:了|出|新)?$/.test(left)
        || /^(?:栏|树|点|面板|觉醒|[：: ]*(?:SSS|神级|传说级))/.test(right)
    default:
      return false
  }
}

/** 按出现顺序扫描，被排除的日常词不妨碍命中后面的有效线索。 */
export function findGoldenFinger(text: string): { keyword: string; excerpt: string } | null {
  for (const match of text.matchAll(powerPattern)) {
    const index = match.index!
    const keyword = match[0]
    const left = text.slice(Math.max(0, index - 16), index)
    const right = text.slice(index + keyword.length, index + keyword.length + 18)
    if (isPower(keyword, left, right)) return { keyword, excerpt: (left.slice(-12) + keyword + right).replace(/\s+/g, ' ') }
  }
  return null
}
