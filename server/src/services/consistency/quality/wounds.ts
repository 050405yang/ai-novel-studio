/**
 * consistency/quality/wounds.ts —— 「文字硬伤」与「注水/信息密度」确定性体检（零模型）。
 *
 * 对照调研报告第三版：番茄官方「投稿前必查」9 门里的两类——
 *   · 「影响作品质量的 8 个文字硬伤 / 错误排版」→ checkTextWounds（半角标点、引号括号不成对、省略号/破折号不规范、汉字间空格、重复字、连续感叹问号）
 *   · 「告别注水、信息杂与套路重复」→ checkInfoDensity（低信息段、注水套式词密度）
 * 说明：该课程正文未抓取（仅课程列表与摘要），下列判据是「可机审的排版/文字项」本地设计，命中是线索不是判决。
 */

export interface WoundIssue {
  level: 'P1' | 'P2'
  code: string
  message: string
  samples?: string[]
}

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/

function around(text: string, at: number, len: number, pad = 10): string {
  const from = Math.max(0, at - pad)
  const to = Math.min(text.length, at + len + pad)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

/** 统计并取样：对每个 match 回调返回样本（空串不取）。 */
function collect(re: RegExp, text: string, sample: (m: RegExpExecArray) => string, limit = 4): string[] {
  const out: string[] = []
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const s = sample(m)
    if (s && out.length < limit) out.push(s)
    if (m[0].length === 0) re.lastIndex += 1
  }
  return out
}

export function checkTextWounds(text: unknown): WoundIssue[] {
  const src = String(text ?? '')
  const issues: WoundIssue[] = []
  if (!src.trim()) return issues

  // 1) 中文里混用半角标点（数字/英文上下文如 3.14、http:// 不算）
  const halfSamples: string[] = []
  let halfCount = 0
  const halfRe = /[,.?!:;()]/g
  let hm: RegExpExecArray | null
  while ((hm = halfRe.exec(src)) !== null) {
    const prev = src[hm.index - 1] ?? ''
    const next = src[hm.index + 1] ?? ''
    if (HAN.test(prev) || HAN.test(next)) {
      halfCount += 1
      if (halfSamples.length < 4) halfSamples.push(around(src, hm.index, 1))
    }
  }
  if (halfCount > 0) {
    issues.push({ level: 'P1', code: 'WOUND_HALFWIDTH', message: `中文里混用半角标点 ${halfCount} 处（，。？！：；（）应统一全角）`, samples: halfSamples })
  }

  // 2) 引号 / 中文括号不成对
  const pairs: Array<[string, string, string]> = [['“', '”', '双引号'], ['「', '」', '直角引号'], ['『', '』', '双直角引号'], ['（', '）', '圆括号']]
  for (const [open, close, label] of pairs) {
    const a = src.split(open).length - 1
    const b = src.split(close).length - 1
    if (a !== b) {
      issues.push({ level: 'P1', code: 'WOUND_QUOTE', message: `${label}不成对（${open}×${a} vs ${close}×${b}）` })
    }
  }

  // 3) 省略号写法不统一（…… 为标准；... / 单个 … / 。。 都是硬伤）
  const dots = (src.match(/\.{3,}/g) ?? []).length
  const singleEllipsis = (src.match(/(^|[^…])…([^…]|$)/g) ?? []).length
  const hollowDots = (src.match(/。{2,}/g) ?? []).length
  if (dots + singleEllipsis + hollowDots > 0) {
    issues.push({
      level: 'P2', code: 'WOUND_ELLIPSIS',
      message: `省略号不规范：英文点 ${dots} 处、单个「…」 ${singleEllipsis} 处、句号连点 ${hollowDots} 处（统一用「……」）`,
      samples: collect(/\.{3,}|。{2,}/g, src, (m) => around(src, m.index, m[0].length)),
    })
  }

  // 4) 破折号不规范（标准是 ——；-- 或单个 — 都是硬伤）
  const doubleHyphen = (src.match(/--/g) ?? []).length
  const singleDash = (src.match(/(^|[^—])—([^—]|$)/g) ?? []).length
  if (doubleHyphen + singleDash > 0) {
    issues.push({
      level: 'P2', code: 'WOUND_DASH',
      message: `破折号不规范：-- ${doubleHyphen} 处、单个 — ${singleDash} 处（统一用「——」）`,
      samples: collect(/(^|[^—])—([^—]|$)|--/g, src, (m) => around(src, m.index, m[0].length)),
    })
  }

  // 5) 汉字之间夹空格（AI 排版常见；中文之间不该有空格）
  const spaceSamples = collect(/[\u3400-\u4dbf\u4e00-\u9fff][ \u3000]+[\u3400-\u4dbf\u4e00-\u9fff]/g, src, (m) => around(src, m.index, m[0].length), 4)
  const spaceCount = (src.match(/[\u3400-\u4dbf\u4e00-\u9fff][ \u3000]+[\u3400-\u4dbf\u4e00-\u9fff]/g) ?? []).length
  if (spaceCount > 0) {
    issues.push({ level: 'P2', code: 'WOUND_SPACE', message: `汉字之间夹空格 ${spaceCount} 处`, samples: spaceSamples })
  }

  // 6) 虚词/代词连续重复（「的的」「他他」这类漏删）
  const dupeRe = /(的的|了了|他他|她她|我我|你你|是是|在在|和和|就就|这这|那那|们们|与与|及及|把把)/g
  const dupeSamples = collect(dupeRe, src, (m) => around(src, m.index, m[0].length), 4)
  const dupeCount = (src.match(dupeRe) ?? []).length
  if (dupeCount > 0) {
    issues.push({ level: 'P2', code: 'WOUND_DUPE', message: `相邻重复字 ${dupeCount} 处（疑为漏删）`, samples: dupeSamples })
  }

  // 7) 连续感叹号 / 问号（「！！」「？？」）
  const bangRe = /[!?！？]{2,}/g
  const bangSamples = collect(bangRe, src, (m) => around(src, m.index, m[0].length), 4)
  const bangCount = (src.match(bangRe) ?? []).length
  if (bangCount > 0) {
    issues.push({ level: 'P2', code: 'WOUND_PUNCT', message: `连续感叹号/问号 ${bangCount} 处（留一个即可）`, samples: bangSamples })
  }

  // 8) 写前预检：占位符残留（[待…] /（暂名）/（待补充）/（待定）/{占位}/【待…】）
  // clean-room 借鉴 webnovel-writer 占位符扫描：未填坑的草稿痕迹不得进入定稿
  const placeholderRe = /\[待[^\]]{0,24}\]|（(?:暂名|待补充|待定|待补)）|\{(?:占位|待[^{}\n]{0,12})\}|【待[^】]{0,24}】/g
  const placeholderSamples = collect(placeholderRe, src, (m) => around(src, m.index, m[0].length), 4)
  const placeholderCount = (src.match(placeholderRe) ?? []).length
  if (placeholderCount > 0) {
    issues.push({ level: 'P1', code: 'PLACEHOLDER_LEFT', message: `占位符残留 ${placeholderCount} 处（[待…]/（暂名）/（待补充）/{占位}，发布前必须补完）`, samples: placeholderSamples })
  }

  return issues
}

/** 注水/套式词（与 flavor 的 EMO/BAN 不同：这里是连接词与万能修饰，密度高＝注水） */
const FILLERS = [
  '就这样', '顿时', '瞬间', '刹那间', '此时此刻', '与此同时', '不禁', '不由得', '莫名', '不知为何',
  '不知不觉', '渐渐地', '慢慢地', '轻轻地', '缓缓地', '略显', '显得有些', '仿佛', '似乎', '好像'
]

function bigramsOf(text: string): number[] {
  const out: number[] = []
  let prev = -1
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (!((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf))) { prev = -1; continue }
    if (prev >= 0) out.push(prev * 65536 + c)
    prev = c
  }
  return out
}

/** 低信息段：段内汉字 bigram 在最近 400 个 bigram 里的新词率 < 12%（信息停滞/注水）。 */
function lowInfoParagraphs(paras: string[], window = 400, floor = 0.12): Array<{ index: number; rate: number; sample: string }> {
  const counts = new Map<number, number>()
  const queue: number[] = []
  let head = 0
  const low: Array<{ index: number; rate: number; sample: string }> = []
  for (let i = 0; i < paras.length; i++) {
    const tokens = bigramsOf(paras[i])
    if (tokens.length < 5) continue
    let fresh = 0
    for (const t of tokens) if (!counts.has(t)) fresh += 1
    const rate = fresh / tokens.length
    for (const t of tokens) {
      queue.push(t)
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    while (queue.length - head > window) {
      const out = queue[head]
      head += 1
      const c = (counts.get(out) ?? 1) - 1
      if (c <= 0) counts.delete(out)
      else counts.set(out, c)
    }
    if (head > 4096) { queue.splice(0, head); head = 0 }
    if (rate < floor) low.push({ index: i + 1, rate, sample: paras[i].slice(0, 40) })
  }
  return low
}

export function checkInfoDensity(text: unknown): WoundIssue[] {
  const src = String(text ?? '')
  const issues: WoundIssue[] = []
  const han = src.replace(/[^\u3400-\u4dbf\u4e00-\u9fff]/g, '').length
  if (!han) return issues
  const paras = src.split(/\n+/).map((p) => p.trim()).filter(Boolean)

  if (paras.length >= 5) {
    const low = lowInfoParagraphs(paras)
    if (low.length > 0) {
      issues.push({
        level: 'P2', code: 'LOW_INFO_PARAS',
        message: `信息停滞 ${low.length} 段（新词率 <12%，段内几乎没推进新信息）`,
        samples: low.slice(0, 3).map((l) => `第 ${l.index} 段（${(l.rate * 100).toFixed(0)}%）：${l.sample}`),
      })
    }
  }

  // 注水词：命中总数 ≥6 且每千字 >8 处才报（正常叙述会用「好像/仿佛」，不搞到见词就报）
  const found: string[] = []
  let fillerCount = 0
  for (const w of FILLERS) {
    let from = 0
    for (;;) {
      const at = src.indexOf(w, from)
      if (at < 0) break
      fillerCount += 1
      if (found.length < 6) found.push(`「${w}」`)
      from = at + w.length
    }
  }
  const per1k = (fillerCount * 1000) / han
  if (fillerCount >= 6 && per1k > 8) {
    issues.push({
      level: 'P2', code: 'FILLER_DENSE',
      message: `注水/套式词 ${fillerCount} 处（每千字 ${per1k.toFixed(1)} 处）：${found.join('、')}`,
    })
  }
  return issues
}
