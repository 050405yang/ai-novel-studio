/**
 * consistency/quality/fillerPatterns.ts —— 番茄「注水套路」专项词表与确定性检测（零模型）。
 *
 * 对照调研报告第三版「番茄官方投稿前必查：告别注水、信息杂与套路重复」与网文去水经验：
 *   注水词（口水/废话套词）、无意义动作（万能动作描写）、重复心理活动、假冲突（台词原地打转）、
 * 万能过渡词、环境套话。与 wounds.ts 的 checkInfoDensity（连接副词密度/低信息段）互补：
 * 那边看信息停滞与套式副词，这边按套路类别分别计密度，给出可定位的样本。
 * 纪律：全部是启发式线索（P2 提示，不是判决）；阈值保守（高频才报），只诊断不改写。
 */

export interface FillerIssue {
  level: 'P1' | 'P2'
  code: string
  message: string
  samples?: string[]
}

export interface FillerCategory {
  key: string
  label: string
  code: string
  words: string[]
  /** 最少命中次数 + 每千汉字最少命中数（两者同时满足才报） */
  minCount: number
  per1k: number
  skill: string
}

export const FILLER_CATEGORIES: FillerCategory[] = [
  {
    key: 'fillerWords', label: '注水词（口水/废话套词）', code: 'PAD_FILLER_DENSE',
    words: [
      '说实话', '老实说', '老实讲', '怎么说呢', '也就是说', '换句话说', '事实上', '实际上', '某种意义上',
      '不得不承认', '不可否认', '显而易见', '值得一提的是', '不得不说', '顺便说一句', '总而言之', '综上所述',
      '简而言之', '归根结底', '说到底', '毫无疑问', '果不其然', '果然不出所料', '正如所料', '意料之中',
      '情理之中', '众所周知', '显而易见的是'
    ],
    minCount: 6, per1k: 8, skill: '内容扩充（防注水）'
  },
  {
    key: 'emptyAction', label: '无意义动作（万能动作）', code: 'PAD_EMPTY_ACTION',
    words: [
      '深吸一口气', '深吸了一口气', '揉了揉太阳穴', '揉了揉眉心', '摸了摸鼻子', '耸了耸肩', '摊了摊手',
      '清了清嗓子', '抿了抿唇', '抿了抿嘴', '扯了扯嘴角', '嘴角勾起', '嘴角微微上扬', '攥紧了拳头',
      '握紧了拳头', '眼神一凛', '目光一沉', '微微一愣', '愣了一下', '怔了怔', '脸色一变', '脸色微变',
      '叹了口气', '皱起了眉头', '眉头微皱', '挑了挑眉', '挑了挑眉梢', '点了点头', '摇了摇头', '咬了咬牙',
      '顿了顿', '勾唇一笑', '露出一抹', '闪过一丝'
    ],
    minCount: 4, per1k: 2.5, skill: '描写与去 AI 味'
  },
  {
    key: 'repeatPsych', label: '重复心理活动', code: 'PAD_REPEAT_PSYCH',
    words: [
      '心里明白', '心里清楚', '心里想', '心中暗道', '心中暗想', '内心却在想', '忍不住想', '又想起了',
      '脑海里浮现', '脑海中闪过', '心里一沉', '心中一凛', '心头一紧', '心中五味杂陈', '心下暗忖',
      '想着想着', '暗暗发誓', '暗暗决定', '心里盘算', '心中盘算'
    ],
    minCount: 4, per1k: 2.5, skill: '人物塑造（侧面揭示）'
  },
  {
    key: 'transition', label: '万能过渡词', code: 'PAD_TRANSITION',
    words: [
      '就在这时', '下一刻', '紧接着', '随后', '不知过了多久', '时间一分一秒地过去', '转眼间', '没过多久',
      '片刻之后', '不多时', '说时迟那时快', '电光火石之间', '光阴似箭', '日月如梭', '斗转星移', '一晃数月'
    ],
    minCount: 4, per1k: 2.5, skill: '章节开头与节奏'
  },
  {
    key: 'sceneryCliche', label: '环境套话', code: 'PAD_SCENERY_CLICHE',
    words: [
      '月光如水', '夜色如墨', '夜色深沉', '夜色渐深', '阳光透过窗户洒在', '微风拂过', '树叶沙沙作响',
      '空气中弥漫着', '天空乌云密布', '时间仿佛静止', '夕阳西下', '晚霞染红', '月明星稀', '万籁俱寂',
      '华灯初上', '灯火辉煌', '夜色笼罩', '晨光熹微', '白雪皑皑', '大雨滂沱'
    ],
    minCount: 2, per1k: 0.8, skill: '描写与去 AI 味'
  },
  {
    key: 'fakeConflict', label: '假冲突（吵架原地打转）', code: 'PAD_FAKE_CONFLICT',
    words: ['你竟然', '你居然', '凭什么', '少废话', '不可理喻', '无理取闹'],
    minCount: 3, per1k: 0, skill: '冲突与张力'
  }
]

const CONFLICT_TRIGGER = /(你竟然|你居然|你怎么能|你怎么敢|你凭什么|凭什么|你再说一遍|少废话|你什么意思|不可理喻|无理取闹|你给我(?:滚|记住|等着)|你疯了|你做梦|吵死了)/g
const STAKES = /(刀|剑|血|死|伤|离婚|分手|报警|动手|证据|钱|欠条|合同|孩子|房契|地契|摔门)/
const PSYCH_MARKERS = /(心里|心中|内心|心底|脑海|心下|暗暗|暗想|暗道)/

function hanCount(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}

function scanWords(text: string, words: string[]): { count: number; found: string[] } {
  let count = 0
  const found: string[] = []
  for (const w of words) {
    let from = 0
    for (;;) {
      const at = text.indexOf(w, from)
      if (at < 0) break
      count += 1
      if (found.length < 6 && !found.includes(w)) found.push(w)
      from = at + w.length
    }
  }
  return { count, found }
}

/** 假冲突：同一句指责/顶撞在 600 字窗口重复 ≥3 次，或窗口内冲突话术 ≥5 次且没有实质筹码/后果词。 */
function detectFakeConflict(text: string): { count: number; samples: string[] } {
  const hits: Array<{ text: string; at: number }> = []
  CONFLICT_TRIGGER.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CONFLICT_TRIGGER.exec(text)) !== null) hits.push({ text: m[0], at: m.index })
  if (hits.length === 0) return { count: 0, samples: [] }
  const samples: string[] = []
  let flagged = 0
  const window = 600
  for (let i = 0; i < hits.length; i++) {
    const from = hits[i].at
    const inWin = hits.filter((h) => h.at >= from && h.at <= from + window)
    if (inWin.length < 3) continue
    const freq = new Map<string, number>()
    for (const h of inWin) freq.set(h.text, (freq.get(h.text) ?? 0) + 1)
    const repeated = [...freq.entries()].find(([, n]) => n >= 3)
    const slice = text.slice(from, Math.min(text.length, from + window))
    const noStakes = !STAKES.test(slice)
    if (repeated || (inWin.length >= 5 && noStakes)) {
      flagged += 1
      const sample = slice.slice(0, 50).replace(/\s+/g, ' ')
      if (samples.length < 3) samples.push(repeated ? `「${repeated[0]}」×${repeated[1]}：${sample}` : sample)
      i += inWin.length - 1
    }
  }
  return { count: flagged, samples }
}

/** 重复心理活动：套话密度 + 相同心理句重复。 */
function detectRepeatPsych(text: string, cat: FillerCategory, han: number): { hit: boolean; count: number; found: string[]; samples: string[] } {
  const { count, found } = scanWords(text, cat.words)
  const samples: string[] = []
  let dupCount = 0
  const sents = text.split(/[。！？!?\n]+/).map((s) => s.trim()).filter((s) => s.length >= 6 && PSYCH_MARKERS.test(s))
  const seen = new Map<string, number>()
  for (const s of sents) {
    const key = s.replace(/[\s，,、；;：:“”"「」『』（）()]/g, '')
    if (key.length < 6) continue
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    if (n === 2) {
      dupCount += 1
      if (samples.length < 3) samples.push(s.slice(0, 40))
    }
  }
  const per1k = han ? (count * 1000) / han : 0
  const dense = count >= cat.minCount && per1k > cat.per1k
  if (!dense && dupCount === 0) return { hit: false, count, found, samples }
  return { hit: true, count: count + dupCount, found, samples }
}

/** 番茄「注水套路」专项检测（单章；返回 P2 级线索）。 */
export function checkFillerPatterns(text: unknown): FillerIssue[] {
  const src = String(text ?? '')
  const issues: FillerIssue[] = []
  const han = hanCount(src)
  if (!han) return issues

  for (const cat of FILLER_CATEGORIES) {
    if (cat.key === 'repeatPsych') {
      const r = detectRepeatPsych(src, cat, han)
      if (r.hit) {
        issues.push({
          level: 'P2', code: cat.code,
          message: `${cat.label} ${r.count} 处：${r.found.slice(0, 5).join('、') || '相同心理句重复'}${r.samples.length ? `；样本：${r.samples.join(' / ')}` : ''}（删掉重复心理句，改写成动作/选择/对话）`,
          samples: r.samples.length ? r.samples : r.found
        })
      }
      continue
    }
    if (cat.key === 'fakeConflict') continue
    const { count, found } = scanWords(src, cat.words)
    if (count >= cat.minCount && (count * 1000) / han > cat.per1k) {
      issues.push({
        level: 'P2', code: cat.code,
        message: `${cat.label} ${count} 处（每千字 ${((count * 1000) / han).toFixed(1)} 处）：${found.slice(0, 5).join('、')}`,
        samples: found
      })
    }
  }

  // 假冲突（台词原地打转）：单独走窗口触发
  const fc = detectFakeConflict(src)
  if (fc.count > 0) {
    issues.push({
      level: 'P2', code: 'PAD_FAKE_CONFLICT',
      message: `假冲突/吵架原地打转 ${fc.count} 处（同一指责重复或只有情绪话术没有筹码/后果推进）；把冲突落到具体选择与代价上`,
      samples: fc.samples
    })
  }

  return issues
}
