/**
 * consistency/gate.ts —— 确定性写前门禁引擎（零依赖、纯本地、结果可复现）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/quality/gate.mjs
 * 与 modules/quality/pipeline.mjs（管道声明 + 顺序断言）。只搬引擎与判定，
 * 不搬 DSH 宿主工具/路由协议。
 *
 * 五道闸门：must 契约项 / timeline 双时间线防剧透（block）；wordGate 字数 /
 * cast 角色出场 / degenerate 退化检测（warn）。缺字段的闸门一律 SKIP。
 * WARN 不能静默放行：applyAcks 要求逐条给「ruleId + 具体理由」才认可。
 */

const CJK_RE = /[\u4e00-\u9fff]/

export function hanCount(text: string): number {
  return String(text ?? '').replace(/[^\u4e00-\u9fff]/g, '').length
}

/** 归一化：去空白与常见标点，仅用于匹配。 */
function norm(text: string): string {
  return String(text ?? '')
    .replace(/[\s\u3000]/g, '')
    .replace(/[，。！？、；：""''「」『』（）()《》〈〉—…·\-~～]/g, '')
}

/** 在原文里找归一化后的 needle，返回首个命中的原文 offset；找不到返回 -1。 */
function findNorm(haystack: string, needle: string): number {
  const h = norm(haystack)
  const n = norm(needle)
  if (!n) return -1
  const at = h.indexOf(n)
  if (at < 0) return -1
  return Math.round((at / Math.max(1, h.length)) * String(haystack).length)
}

function excerpt(text: string, offset: number, span: number): string {
  const at = Math.max(0, Math.min(offset, String(text).length - 1))
  return String(text).slice(Math.max(0, at - 10), at + span + 10)
}

export type GateStatus = 'PASS' | 'BLOCK' | 'WARN' | 'SKIP' | 'ACKNOWLEDGED'
export interface GateOut {
  id: string
  label: string
  status: GateStatus
  message: string
  remedy?: string
  [k: string]: unknown
}

const gate = (id: string, label: string, status: GateStatus, message: string, extra: Record<string, unknown> = {}): GateOut =>
  ({ id, label, status, message, ...extra })

export interface MustItem {
  id?: string
  label?: string
  kind?: string
  value?: string
  aliases?: string[]
}

/** 1. must 契约项核对。 */
export function checkMust(text: string, musts: unknown): GateOut {
  if (!Array.isArray(musts) || musts.length === 0) {
    return gate('must', '契约项核对', 'SKIP', '契约里没有 must 项，跳过')
  }
  const items = musts.map((m, i) => {
    if (typeof m === 'string') return { id: `m${i + 1}`, label: m, kind: 'keyword', value: m, aliases: [] as string[] }
    const mm = m as MustItem
    return {
      id: mm.id || `m${i + 1}`,
      label: mm.label || mm.value || '',
      kind: mm.kind || 'keyword',
      value: mm.value ?? '',
      aliases: Array.isArray(mm.aliases) ? mm.aliases : [],
    }
  })
  const missing: Array<(typeof items)[number] & { reason: string }> = []
  const hit: Array<{ id: string; label: string; offset: number; matchedBy: string }> = []
  for (const item of items) {
    let found = false
    let offset = -1
    let matchedBy = item.value
    if (item.kind === 'regex') {
      // P1-3 修复（OWASP WSTG-INJT-25）：不再执行用户自供正则（ReDoS 风险）——
      // 按字面关键词匹配（与 keyword 同口径）。
      offset = findNorm(text, item.value)
      if (offset >= 0) { found = true; matchedBy = item.value }
    } else {
      for (const v of [item.value, ...item.aliases]) {
        offset = findNorm(text, v)
        if (offset >= 0) { found = true; matchedBy = v; break }
      }
    }
    if (found) hit.push({ id: item.id, label: item.label, offset, matchedBy })
    else missing.push({ ...item, reason: 'not-found' })
  }
  const status: GateStatus = missing.length === 0 ? 'PASS' : 'BLOCK'
  return gate('must', '契约项核对', status,
    missing.length === 0
      ? `${items.length} 项契约全部命中`
      : `${missing.length}/${items.length} 项契约未出现：${missing.map((m) => m.label).join('、')}`,
    {
      total: items.length, hit, missing, covered: hit, missed: missing,
      remedy: missing.length
        ? `在正文补写缺失项：${missing.map((m) => m.label).join('、')}；若是有意留到后文，补 aliases 或走复核确认给理由`
        : '',
    })
}

/** 2. 字数闸门。 */
export function checkWordGate(text: string, spec: { target?: number; tolerance?: number } | undefined): GateOut {
  if (!spec || typeof spec.target !== 'number' || spec.target <= 0) {
    return gate('wordGate', '字数闸门', 'SKIP', '契约没有设定本章目标字数，跳过')
  }
  const tol = typeof spec.tolerance === 'number' ? spec.tolerance : 0.2
  const chars = hanCount(text)
  const lo = Math.round(spec.target * (1 - tol))
  const hi = Math.round(spec.target * (1 + tol))
  const verdict = chars < lo ? 'short' : chars > hi ? 'long' : 'ok'
  const paras = String(text).split(/\n+/).map((s) => s.trim()).filter(Boolean)
  const status: GateStatus = verdict === 'ok' ? 'PASS' : 'WARN'
  const message = verdict === 'ok'
    ? `汉字 ${chars} 落在 ${lo}–${hi} 区间`
    : verdict === 'short'
      ? `汉字 ${chars} 低于下限 ${lo}（目标 ${spec.target} ±${Math.round(tol * 100)}%），需扩写约 ${lo - chars} 字`
      : `汉字 ${chars} 高于上限 ${hi}（目标 ${spec.target} ±${Math.round(tol * 100)}%），需压缩约 ${chars - hi} 字`
  return gate('wordGate', '字数闸门', status, message, {
    chars, target: spec.target, lo, hi, verdict,
    longest: paras.slice().sort((a, b) => b.length - a.length).slice(0, 3).map((p) => p.slice(0, 40)),
    shortest: paras.slice().sort((a, b) => a.length - b.length).slice(0, 3).map((p) => p.slice(0, 40)),
    remedy: verdict === 'short'
      ? `优先扩最短的段落（见 shortest）：补一个具体动作或物件细节，约 ${lo - chars} 字`
      : verdict === 'long'
        ? `优先压最长的段落（见 longest）：砍掉重复的修饰与解释，约 ${chars - hi} 字`
        : '',
  })
}

/** 3. 双时间线防剧透。 */
export function checkTimeline(text: string, spec: { authorTruth?: string[] } | undefined): GateOut {
  const truth = Array.isArray(spec?.authorTruth) ? spec!.authorTruth! : []
  if (truth.length === 0) {
    return gate('timeline', '双时间线防剧透', 'SKIP', '契约没有声明作者真相词，跳过')
  }
  const leaks: Array<{ word: string; offset: number; excerpt: string }> = []
  for (const word of truth) {
    const at = findNorm(text, word)
    if (at >= 0) leaks.push({ word, offset: at, excerpt: excerpt(text, at, String(word).length) })
  }
  const status: GateStatus = leaks.length === 0 ? 'PASS' : 'BLOCK'
  return gate('timeline', '双时间线防剧透', status,
    leaks.length === 0
      ? `${truth.length} 个作者真相词均未泄漏`
      : `正文提前泄漏 ${leaks.length} 个作者真相词：${leaks.map((l) => l.word).join('、')}`,
    {
      checked: truth.length, leaks,
      remedy: leaks.length
        ? `删掉或改写泄漏词：${leaks.map((l) => l.word).join('、')}；用只给读者看的表面信息替代，真相留到揭示章`
        : '',
    })
}

/** 4. 角色出场对账。 */
export function checkCast(text: string, spec: { expected?: string[]; forbidden?: string[] } | undefined): GateOut {
  const expected = Array.isArray(spec?.expected) ? spec!.expected! : []
  const forbidden = Array.isArray(spec?.forbidden) ? spec!.forbidden! : []
  if (expected.length === 0 && forbidden.length === 0) {
    return gate('cast', '角色出场对账', 'SKIP', '契约没有声明出场名单，跳过')
  }
  const missing = expected.filter((n) => findNorm(text, n) < 0)
  const unwanted = forbidden.filter((n) => findNorm(text, n) >= 0)
  const status: GateStatus = missing.length || unwanted.length ? 'WARN' : 'PASS'
  const parts: string[] = []
  if (missing.length) parts.push(`计划出场却没写：${missing.join('、')}`)
  if (unwanted.length) parts.push(`不该出现却写了：${unwanted.join('、')}`)
  return gate('cast', '角色出场对账', status,
    parts.length ? parts.join('；') : `出场名单对账通过（${expected.length} 应出 / ${forbidden.length} 禁出）`,
    {
      expected, forbidden, missing, unwanted,
      remedy: parts.length
        ? `${missing.length ? `补写 ${missing.join('、')} 的出场动作` : ''}${missing.length && unwanted.length ? '；' : ''}`
          + `${unwanted.length ? `让 ${unwanted.join('、')} 退出本章场景或改作侧面提及` : ''}`
          + '；若是有意安排，走复核确认给理由'
        : '',
    })
}

/** 5. 退化检测（自我重复塌缩）。 */
export function checkDegenerate(text: string, rules: { paraStartRepeat?: number; sentStartRepeat?: number } = {}): GateOut {
  const paras = String(text).split(/\n+/).map((s) => s.trim()).filter(Boolean)
  const sents = String(text).split(/[。！？!?…]+/).map((s) => s.trim()).filter(Boolean)
  if (paras.length < 3 || sents.length < 5) {
    return gate('degenerate', '退化检测', 'SKIP', '正文太短（不足 3 段 / 5 句），不做退化检测')
  }
  const head = (s: string, n: number): string => norm(s).slice(0, n)
  const countTop = (arr: string[], n: number): Array<[string, number]> => {
    const map = new Map<string, number>()
    for (const s of arr) {
      const k = head(s, n)
      if (k.length >= n) map.set(k, (map.get(k) ?? 0) + 1)
    }
    return [...map.entries()].filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1])
  }
  const paraRep = countTop(paras, 4)
  const sentRep = countTop(sents, 3)
  const paraLimit = rules.paraStartRepeat ?? 3
  const sentLimit = rules.sentStartRepeat ?? 5
  const hits: Array<{ kind: string; items: Array<[string, number]> }> = []
  if (paraRep.some(([, c]) => c >= paraLimit)) hits.push({ kind: 'paraStart', items: paraRep.slice(0, 3) })
  if (sentRep.some(([, c]) => c >= sentLimit)) hits.push({ kind: 'sentStart', items: sentRep.slice(0, 3) })
  const status: GateStatus = hits.length ? 'WARN' : 'PASS'
  return gate('degenerate', '退化检测', status,
    hits.length
      ? `检测到自我重复：${hits.map((h) => (h.kind === 'paraStart' ? '段首' : '句首') + '雷同').join('、')}`
      : '段首/句首无高频雷同',
    {
      paragraphs: paras.length, sentences: sents.length, hits,
      paraTop: paraRep.slice(0, 3), sentTop: sentRep.slice(0, 3),
      remedy: hits.length
        ? `变换起手：${hits.map((h) => (h.kind === 'paraStart' ? '段首' : '句首') + '改用动作/物象/对话开头').join('；')}；排比最多三连`
        : '',
    })
}

/* 管道（数组序 = 执行序 = 依赖序；block 全跑完才跑 warn） */
export interface GateStep { code: string; level: 'block' | 'warn'; label: string; run: (text: string, spec: never, rules: never) => GateOut }
const PIPELINE: Array<{ code: string; level: 'block' | 'warn'; label: string }> = [
  { code: 'must', level: 'block', label: '契约项核对' },
  { code: 'timeline', level: 'block', label: '双时间线防剧透' },
  { code: 'wordGate', level: 'warn', label: '字数闸门' },
  { code: 'cast', level: 'warn', label: '角色出场对账' },
  { code: 'degenerate', level: 'warn', label: '退化检测' },
]
{
  const codes = PIPELINE.map((s) => s.code)
  if (new Set(codes).size !== codes.length) throw new Error('闸门管道顺序违规：code 重复')
}

export interface GateSummary {
  total: number
  pass: number
  warn: number
  block: number
  skip: number
  acknowledged?: number
}
export interface GatesResult {
  pass: boolean
  status: string
  gates: GateOut[]
  summary: GateSummary
}

/** 跑全部闸门。contract 形状：{musts, wordTarget, timeline, cast, degenerate}。 */
export function checkGates(text: string, contract: Record<string, unknown> = {}, rules: Record<string, unknown> = {}): GatesResult {
  const run = (code: string): GateOut => {
    switch (code) {
      case 'must': return checkMust(text, contract.musts)
      case 'timeline': return checkTimeline(text, contract.timeline as { authorTruth?: string[] } | undefined)
      case 'wordGate': return checkWordGate(text, contract.wordTarget as { target?: number; tolerance?: number } | undefined)
      case 'cast': return checkCast(text, contract.cast as { expected?: string[]; forbidden?: string[] } | undefined)
      case 'degenerate': return checkDegenerate(text, (contract.degenerate ?? rules.degenerate ?? {}) as { paraStartRepeat?: number; sentStartRepeat?: number })
      default: throw new Error(`未知闸门：${code}`)
    }
  }
  const gates = PIPELINE.map((step) => run(step.code))
  const blocking = gates.filter((g) => g.status === 'BLOCK')
  const warning = gates.filter((g) => g.status === 'WARN')
  const skipped = gates.filter((g) => g.status === 'SKIP')
  const status = blocking.length ? 'BLOCK' : warning.length ? 'WARN' : skipped.length === gates.length ? 'SKIP' : 'PASS'
  return {
    pass: blocking.length === 0,
    status,
    gates,
    summary: {
      total: gates.length,
      pass: gates.filter((g) => g.status === 'PASS').length,
      warn: warning.length,
      block: blocking.length,
      skip: skipped.length,
    },
  }
}

export interface AckInput { ruleId?: string; id?: string; reason?: string }

/** Review-and-Ack：每条 WARN 必须给「ruleId + 理由」才认可；BLOCK 确认也救不了。
 * P1-3 修复：理由须具体（≥4 字）；ackAll 不再一键放行（仍须逐项 ack）。 */
export function applyAcks(result: GatesResult, acks: AckInput[] = [], ackAll: string | null = null): {
  accepted: boolean
  unacknowledged: string[]
  acknowledged: Array<{ ruleId: string; reason: string; label: string }>
  result: GatesResult & { gates: GateOut[] }
  hint?: string
} {
  void ackAll
  const warnGates = result.gates.filter((g) => g.status === 'WARN')
  const ackMap = new Map<string, string>()
  for (const a of acks) {
    const ruleId = String(a?.ruleId ?? a?.id ?? '').trim()
    const reason = String(a?.reason ?? '').trim()
    if (!ruleId || reason.length < 4) {
      throw Object.assign(new Error('ack 需要非空 ruleId 与具体 reason（≥4 字）'), { code: 'ACK_MALFORMED' })
    }
    ackMap.set(ruleId, reason)
  }
  const unacknowledged = warnGates.map((g) => g.id).filter((id) => !ackMap.has(id))
  if (unacknowledged.length) {
    return {
      accepted: false,
      unacknowledged,
      acknowledged: [],
      result,
      hint: `有 ${unacknowledged.length} 项待复核确认（${unacknowledged.join('、')}）；`
        + `确认保留请给 {ruleId, reason}，理由要具体（如"悬疑留白，故意不写"）`,
    }
  }
  const gates = result.gates.map((g) => {
    if (g.status !== 'WARN') return g
    const reason = ackMap.get(g.id) as string
    return { ...g, status: 'ACKNOWLEDGED' as GateStatus, ackReason: reason }
  })
  const blocking = gates.filter((g) => g.status === 'BLOCK')
  const status = blocking.length ? 'BLOCK' : 'ACCEPTED'
  const next: GatesResult & { gates: GateOut[] } = {
    ...result,
    gates,
    status,
    pass: blocking.length === 0,
    summary: { ...result.summary, warn: 0, acknowledged: warnGates.length },
  }
  return {
    accepted: next.pass,
    unacknowledged: [],
    acknowledged: warnGates.map((g) => ({ ruleId: g.id, reason: ackMap.get(g.id) as string, label: g.label })),
    result: next,
  }
}

/** 可读回执。 */
export function summarizeGates(result: GatesResult): string {
  const { status, gates, summary } = result
  const verdict = status === 'BLOCK' ? '未过闸（有 BLOCK）'
    : status === 'WARN' ? '过闸但有警告（需复核确认才可定稿）'
      : status === 'ACCEPTED' ? '已复核确认放行'
        : status === 'PASS' ? '全部通过' : '无可执行闸门'
  const head = `闸门 ${verdict}｜通过 ${summary.pass} · 警告 ${summary.warn ?? 0} · 已确认 ${summary.acknowledged ?? 0} · 拦截 ${summary.block} · 跳过 ${summary.skip}`
  const lines: string[] = []
  for (const g of gates) {
    const mark = g.status === 'PASS' ? '✓' : g.status === 'BLOCK' ? '✗'
      : g.status === 'WARN' ? '!' : g.status === 'ACKNOWLEDGED' ? '≈' : '–'
    const ack = g.ackReason ? `（已确认：${g.ackReason}）` : ''
    lines.push(`${mark} ${g.label}：${g.message}${ack}`)
    if (g.remedy && g.status !== 'ACKNOWLEDGED' && g.status !== 'PASS') {
      lines.push(`   ↳ 改法：${g.remedy}`)
    }
  }
  return [head, ...lines].join('\n')
}

export { CJK_RE }
