/**
 * consistency/quality/pragmatics.ts —— 语用层六类机制的确定性细维度体检（零模型）。
 *
 * 对照调研报告《AI 写小说能力调研报告》「语用层——语境用词与言外之意」：
 *   ① 弱化/隐瞒（信息管理）  ② 试探/面子（hedging）  ③ 回避/转移
 *   ④ 反语/正话反说          ⑤ 关系权力驱动（语体/称谓） ⑥ 信息差驱动（说≠想）
 * 以及 ConStory 5 类 19 子类型中与对白/措辞/叙事风格相关的 #17 视角混淆、#18 语气不一致、#19 风格漂移。
 * 纪律：全部是启发式线索（P2 提示，不是判决）；命中带原文样本，只诊断不改写。
 * 判据为本地设计（调研报告只给了机制与示例，不给机审规则），刻意保守避免误伤正常叙述。
 */

export interface WoundIssue {
  level: 'P1' | 'P2'
  code: string
  message: string
  samples?: string[]
}

interface QuoteSpan {
  inner: string
  start: number
  end: number
}

function extractQuotes(text: string): QuoteSpan[] {
  const out: QuoteSpan[] = []
  const re = /“([^”]{1,500})”|「([^」]{1,500})」|『([^』]{1,500})』/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const inner = m[1] ?? m[2] ?? m[3] ?? ''
    if (!inner) continue
    out.push({ inner, start: m.index, end: m.index + m[0].length })
  }
  return out
}

function clip(s: string, n = 60): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

function contextAround(text: string, q: QuoteSpan, radius = 140): string {
  return `${text.slice(Math.max(0, q.start - radius), q.start)}\n${text.slice(q.end, Math.min(text.length, q.end + radius))}`
}

function afterQuote(text: string, q: QuoteSpan, radius = 100): string {
  return text.slice(q.end, Math.min(text.length, q.end + radius))
}

const MITIGATE = /(有点|稍微|略微|还好|没事|不要紧|没什么|不用管我|不用操心|小毛病|小问题|不碍事|没大碍|小伤|不严重)/
const STATUS = /(不舒服|疼|痛|受伤|伤病|发烧|咳嗽|撑不住|出事|不行|不好|亏|欠)/
const COUNTER = /(停顿|隔了|很久|没有立刻|沉默|半晌|迟疑|犹豫|反常|从来|第一次|手(在|却)?(抖|颤|攥)|声音(却)?(发|飘|哑|抖|低)|发飘|发哑|低声|眼(圈|眶)?红|脸白|苍白|喘|汗|咳|藏|瞒|药|病历|诊断|病房|绷带|血|虚弱|消瘦|强撑|笑了一下|避开|别开脸|低下头)/

const HEDGE = /(好像|可能|也许|大概|说不定|应该是|我觉得|大约|兴许)/
const SELF_ANALYSIS = /(但?我不确定|不确定|说不清|也可能是我看错|也可能|只是觉得|我不知道是不是|或许是我|我自己也说不清)/
const ACTION_CUE = /(红|抖|颤|攥|袖子|衣角|低(头|下头)|别开脸|别过脸|耳边|耳尖|耳根|声音(却)?(发|飘|小)|小声|蚊子|心跳|早餐|犹豫|抿|绞|扣|垂|躲|不敢看|半晌)/

const AVOID = /(先不说这个|以后再说|回头再说|再说吧|没什么大事|别问了|不说也罢|换个话题|说点别的|不谈这个|别问|算了|不想提|懒得说|没什么好说|别管|先别问|过两天再说|等会再说)/
const AVOID_DISPLACE = /(沉默|没接话|没说话|岔开|转了话题|转了话头|打断|起身|端起|低头|看向窗外|看窗外|别过脸|转移|不接|没回答|停了一下|顿了顿|笑了一下|摆摆手|拍了拍衣|收拾|要走|门外|喊)/

const IRONY = /(行啊|随便你|你忙你的|你开心就好|真厉害|真棒|好得很|真是好|了不起啊|无所谓|都行|呵呵|可以啊|厉害啊|你可真行|真行啊)/
const IRONY_CUE = /(冷笑|冷哼|冷声|语气|沉默|没回头|没抬头|摔|挂断|挂电话|盯着|扯(了|了扯)?(嘴角|笑)|讥|嘲|嗤|白眼|扭头|攥紧|握紧|脸色|声音(冷|淡|沉)|顿了顿|背对着|头也不回|啪|砰|摔门|放下|起身|走了|笑了笑[，,但])/
const IRONY_NARRATED = /(心里却|心里其实|心里(很|不)|心中(却|暗|一)|其实(很|并|是)|嘴上说|口是心非|言不由衷|讽刺(地|道)|讥讽(地|道)|分明(是|在)|摆明)/

const ADDRESS = /(陛下|殿下|大人|老爷|夫人|少爷|小姐|师父|师傅|师尊|前辈|老师|领导|主任|局长|科长|经理|掌柜|先生|公子|将军|主将|阁下)/
const HONORIFIC = /(您|请|劳驾|烦请|恭敬|卑职|属下|晚辈|在下|小人|不敢|承蒙)/
const OFFENSE = /(滚|闭嘴|少废话|放屁|蠢货|废物|给我(滚|跪下|闭嘴)|跪下|你算什么东西|放肆|老子|爷|你小子|你不配)/
const CLASH_CUE = /(冷笑|故意|反语|讽刺|讥|咬牙|恨|怒极|气急|偏偏|偏要|顶撞|豁出去|大声|吼)/
const TRAIT_SOFT = /(害羞|怯懦|胆小|内向|木讷|寡言|不善言辞|结巴|吞吞吐吐|腼腆|怕生)/
const FORCE_WORDS = /(一定|必须|肯定|绝对|听我的|少废话|闭嘴|我命令|我说了算|滚)/

const INFODIFF_NARRATED = /(心里(却|其实|暗|想|觉得|明白)|内心(却|其实|想|暗暗)|心底(却|其实)|嘴上(说|虽|答应)[^。！？\n]{0,20}(心里|其实|却)|口是心非|言不由衷|表里不一|说一套做一套)/

export interface PragmaticMechanism {
  key: 'mitigate' | 'hedge' | 'avoid' | 'irony' | 'power' | 'infodiff'
  label: string
  func: string
  words: string[]
  /** 更细的可机审维度（与 checkPragmatics 的 issue code 对应） */
  finer: string[]
  /** 对照 ConStory 19 子类型的相关编号（1 起；报告第二版枚举） */
  conStory: number[]
  skill: string
}

/** 六类机制与更细维度清单（文档/测试/UI 提示共用）。 */
export const PRAGMATIC_MECHANISMS: PragmaticMechanism[] = [
  {
    key: 'mitigate', label: '弱化/隐瞒（信息管理）', func: '管理对方情绪、隐藏真实严重性',
    words: ['有点', '一点', '还好', '没事', '不要紧', '不用管我', '小毛病'],
    finer: ['PRAG_MITIGATE_EXPLAINED 角色自己说破（字面化）', 'PRAG_MITIGATE_NO_COUNTER 缺反差/反常证据'],
    conStory: [8, 18], skill: '对话与潜台词'
  },
  {
    key: 'hedge', label: '试探/面子（hedging）', func: '保全自己面子、降低承诺、试探反应',
    words: ['好像', '可能', '也许', '我觉得', '大概'],
    finer: ['PRAG_HEDGE_SELF_ANALYSIS 自我分析说破', 'PRAG_HEDGE_STACK_NO_ACTION 叠用缺行动反差', 'PRAG_VOICE_MISMATCH 性格基线×措辞失真'],
    conStory: [18, 19], skill: '对话与潜台词'
  },
  {
    key: 'avoid', label: '回避/转移', func: '拒绝话题但不撕破脸',
    words: ['先不说这个', '以后再说', '没什么大事', '换个话题'],
    finer: ['PRAG_AVOID_BARE 只有回避词、无错位/动作', 'PRAG_AVOID_REPEAT 同章回避话术反复'],
    conStory: [18], skill: '对话与潜台词'
  },
  {
    key: 'irony', label: '反语/正话反说', func: '字面同意实际不满，靠读者推断',
    words: ['行啊', '随便你', '真厉害啊', '你忙你的'],
    finer: ['PRAG_IRONY_BARE 反语缺语气/动作铺垫', 'PRAG_IRONY_NARRATED 反语被旁白说破'],
    conStory: [18, 19], skill: '对话与潜台词'
  },
  {
    key: 'power', label: '关系权力驱动', func: '同一词因关系而异（报喜不报忧/试探/委婉）',
    words: ['您', '请', '大人', '师父'],
    finer: ['PRAG_REGISTER_CLASH 敬称×冒犯命令语体冲突', 'PRAG_REGISTER_MIX 敬语×俚俗命令混用'],
    conStory: [12, 18], skill: '对话与潜台词'
  },
  {
    key: 'infodiff', label: '信息差驱动', func: '说≠想；台词一层、内心一层',
    words: ['嘴上说', '心里却', '其实'],
    finer: ['PRAG_INFODIFF_NARRATED 潜台词被旁白说破', 'PRAG_SUBTEXT_NONE 整章对白全是字面信息交换'],
    conStory: [17, 18], skill: '对话与潜台词'
  }
]

/** 语用层细维度体检（输入单章正文；返回 P2 级 issue 线索）。 */
export function checkPragmatics(text: unknown): WoundIssue[] {
  const src = String(text ?? '')
  const issues: WoundIssue[] = []
  if (!src.trim()) return issues
  const quotes = extractQuotes(src)
  if (quotes.length === 0) return issues

  const mitigateExplained: string[] = []
  const mitigateBare: string[] = []
  const hedgeAnalysis: string[] = []
  const hedgeStack: string[] = []
  const voiceMismatch: string[] = []
  const avoidBare: string[] = []
  const avoidQuotes: string[] = []
  const ironyBare: string[] = []
  const ironyNarrated: string[] = []
  const registerClash: string[] = []
  const registerMix: string[] = []
  const infodiffNarrated: string[] = []
  let markerQuotes = 0

  for (const q of quotes) {
    const inner = q.inner
    const ctx = contextAround(src, q)
    const after = afterQuote(src, q)
    const hasMitigate = MITIGATE.test(inner)
    const hasHedge = HEDGE.test(inner)
    const hasAvoid = AVOID.test(inner)
    const hasIrony = IRONY.test(inner)
    const hasHonorific = HONORIFIC.test(inner)
    const hasAddress = ADDRESS.test(inner)
    const hasOffense = OFFENSE.test(inner)

    if (hasMitigate || hasHedge || hasAvoid || hasIrony || hasHonorific || hasAddress || hasOffense) markerQuotes += 1
    if (hasMitigate && /(轻微|不用担心|别担心|不严重|不碍事|没什么大碍|小毛病|小感冒|小事|别多想|不用在意|没什么事)/.test(inner)) {
      mitigateExplained.push(clip(inner))
    } else if (hasMitigate && STATUS.test(inner) && !COUNTER.test(ctx)) {
      mitigateBare.push(clip(inner))
    }
    if (hasHedge && SELF_ANALYSIS.test(inner)) hedgeAnalysis.push(clip(inner))
    if (hasHedge && (inner.match(new RegExp(HEDGE.source, 'g')) ?? []).length >= 2 && !ACTION_CUE.test(ctx)) {
      hedgeStack.push(clip(inner))
    }
    if (TRAIT_SOFT.test(ctx) && FORCE_WORDS.test(inner)) voiceMismatch.push(clip(inner))
    if (hasAvoid) {
      avoidQuotes.push(clip(inner))
      if (!AVOID_DISPLACE.test(ctx)) avoidBare.push(clip(inner))
    }
    if (hasIrony) {
      if (IRONY_NARRATED.test(ctx)) ironyNarrated.push(clip(inner))
      else if (!IRONY_CUE.test(ctx)) ironyBare.push(clip(inner))
    }
    if (!CLASH_CUE.test(ctx)) {
      if (hasAddress && hasOffense) registerClash.push(clip(inner))
      else if (hasHonorific && OFFENSE.test(inner)) registerMix.push(clip(inner))
    }
    if (!hasIrony && INFODIFF_NARRATED.test(after)) infodiffNarrated.push(clip(inner))
  }

  const push = (code: string, message: string, samples: string[]): void => {
    if (samples.length === 0) return
    issues.push({ level: 'P2', code, message, samples: samples.slice(0, 3) })
  }

  push('PRAG_MITIGATE_EXPLAINED', '弱化/隐瞒被角色自己说破（字面化）：潜台词被解释掉，读者没有推理空间；删掉解释句，用反常细节/动作让读者自己推', mitigateExplained)
  push('PRAG_MITIGATE_NO_COUNTER', '弱化词（信息管理）缺少行为/反常反差证据，容易被读成字面；补动作或异常细节（嘴上轻、事实重）', mitigateBare)
  push('PRAG_HEDGE_SELF_ANALYSIS', '试探/面子词被自我分析说破（字面版）：保留不确定措辞、删掉解释，用行动反差证明确定', hedgeAnalysis)
  push('PRAG_HEDGE_STACK_NO_ACTION', '试探/面子词叠用但缺少行动反差（嘴上越不确定、行动越确定才是戏眼）', hedgeStack)
  push('PRAG_VOICE_MISMATCH', '角色性格基线（害羞/寡言…）与笃定措辞失真；若不是刻意反差/成长转折，调整用词或补转折', voiceMismatch)
  push('PRAG_AVOID_BARE', '回避/转移停在字面台词：补沉默/岔话/答非所问/动作转移，别让角色直接说「不聊这个」', avoidBare)
  if (avoidQuotes.length >= 3) push('PRAG_AVOID_REPEAT', `同章回避话术出现 ${avoidQuotes.length} 次，显得刻意；改用话题转移或答非所问`, avoidQuotes)
  push('PRAG_IRONY_BARE', '反语标记缺少语气/动作铺垫，容易被读成字面同意；加冷笑/停顿/动作反差或让上下文带出不满', ironyBare)
  push('PRAG_IRONY_NARRATED', '反语/言外之意被旁白直接说破（「其实/心里却…」）；保留台词+动作让读者自己推', ironyNarrated)
  push('PRAG_REGISTER_CLASH', '敬称与冒犯/命令口气同句混用（关系权力语体错位）；若是刻意顶撞/反语请补冲突语境', registerClash)
  push('PRAG_REGISTER_MIX', '敬语与俚俗/命令口气混用（同一句对白语体失配，关系与权力分寸不清）', registerMix)
  push('PRAG_INFODIFF_NARRATED', '潜台词被旁白直接说破（「嘴上说…心里却…」）；用动作/细节代替内心解说', infodiffNarrated)
  if (quotes.length >= 8 && markerQuotes === 0) {
    issues.push({
      level: 'P2',
      code: 'PRAG_SUBTEXT_NONE',
      message: `本章 ${quotes.length} 句对白没有任何潜台词标记（弱化/试探/回避/反语/语体/说≠想）——全是字面信息交换，对话可能像说明文`,
      samples: [clip(quotes[0]?.inner ?? '')]
    })
  }
  return issues
}
