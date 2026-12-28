/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * craft/planner.ts —— 剧情推演引擎（多角色 GOAP + 计划干涉检测 + 反事实）。
 *
 * 把「角色想干什么、能干什么、谁的步子踩了谁」写成可执行事实与行动，前向 A* 搜每个角色最优计划，
 * 再检测计划间干涉（冲突是前提条件撞出来的，不是编的）。同一输入同结果，可 diff 可回放。
 * 搜索硬上限默认 2000 次扩展（不按时间截断，保证跨机可复现）。
 */

export type Cond = unknown
export type Effects = Record<string, unknown>

export interface PlannerAgent {
  id: string
  priority?: number
  goal?: Record<string, Cond>
  [k: string]: unknown
}

export interface PlannerAction {
  id: string
  by?: string
  label?: string
  cost?: number
  pre?: Record<string, Cond>
  eff?: Effects
  [k: string]: unknown
}

export interface PlannerInput {
  world?: Record<string, unknown>
  agents?: PlannerAgent[]
  actions?: PlannerAction[]
  rounds?: number
  maxExpansions?: number
  maxPlanSteps?: number
  variants?: Array<{ label?: string; set?: Record<string, unknown> }>
}

const CMP_KEYS = ['eq', 'gte', 'lte', 'gt', 'lt']

function isComparison(v: unknown): v is Record<string, number> {
  return v !== null && typeof v === 'object' && CMP_KEYS.some((k) => k in (v as object))
}

function isDelta(v: unknown): v is { inc: number } {
  return v !== null && typeof v === 'object' && 'inc' in (v as object)
}

/** 条件是否成立（数值比较只对 number 生效；闭世界假设）。 */
export function matchCond(state: Record<string, unknown>, key: string, cond: Cond): boolean {
  const cur = state[key]
  if (isComparison(cond)) {
    if (typeof cur !== 'number') return false
    if (cond.eq !== undefined && cur !== cond.eq) return false
    if (cond.gte !== undefined && !(cur >= cond.gte)) return false
    if (cond.lte !== undefined && !(cur <= cond.lte)) return false
    if (cond.gt !== undefined && !(cur > cond.gt)) return false
    if (cond.lt !== undefined && !(cur < cond.lt)) return false
    return true
  }
  return cur === cond
}

export function satisfies(state: Record<string, unknown>, conds: Record<string, Cond> = {}): boolean {
  for (const key of Object.keys(conds)) if (!matchCond(state, key, conds[key])) return false
  return true
}

function unmetCount(state: Record<string, unknown>, conds: Record<string, Cond> = {}): number {
  let n = 0
  for (const key of Object.keys(conds)) if (!matchCond(state, key, conds[key])) n += 1
  return n
}

/** 应用效果（返回新对象，不原地改）。 */
export function applyEffects(state: Record<string, unknown>, effects: Effects = {}): Record<string, unknown> {
  const next: Record<string, unknown> = { ...state }
  for (const key of Object.keys(effects)) {
    const eff = effects[key]
    if (isDelta(eff)) next[key] = (typeof next[key] === 'number' ? (next[key] as number) : 0) + eff.inc
    else next[key] = eff
  }
  return next
}

/** 状态指纹：键排序后拼接。 */
export function stateKey(state: Record<string, unknown>): string {
  return Object.keys(state).sort().map((k) => `${k}=${state[k]}`).join(',')
}

interface SearchNode {
  state: Record<string, unknown>
  g: number
  f: number
  seq: number
  path: PlannerAction[]
  via: PlannerAction | null
}

class Heap {
  items: SearchNode[] = []
  get size(): number { return this.items.length }
  push(node: SearchNode): void {
    const a = this.items
    a.push(node)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.before(a[i], a[p])) {
        const t = a[i]; a[i] = a[p]; a[p] = t
        i = p
      } else break
    }
  }
  pop(): SearchNode {
    const a = this.items
    const top = a[0]
    const last = a.pop() as SearchNode
    if (a.length && last) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let best = i
        if (l < a.length && this.before(a[l], a[best])) best = l
        if (r < a.length && this.before(a[r], a[best])) best = r
        if (best === i) break
        const t = a[i]; a[i] = a[best]; a[best] = t
        i = best
      }
    }
    return top
  }
  before(x: SearchNode, y: SearchNode): boolean {
    return x.f < y.f || (x.f === y.f && x.seq < y.seq)
  }
}

export interface PlanResult {
  plan: PlannerAction[]
  nodes: number
  reason: string
}

/** 单个角色的前向 A* 规划。 */
export function planFor(
  state: Record<string, unknown>,
  agent: PlannerAgent,
  actions: PlannerAction[],
  { maxExpansions = 2000, maxSteps = 10 }: { maxExpansions?: number; maxSteps?: number } = {}
): PlanResult {
  const goal = agent?.goal ?? null
  if (!goal || Object.keys(goal).length === 0) return { plan: [], nodes: 0, reason: 'no-goal' }
  const mine = actions.filter((a) => !a.by || a.by === agent.id)
  if (!mine.length) return { plan: [], nodes: 0, reason: 'unreachable' }

  let seq = 0
  let expansions = 0
  const open = new Heap()
  const best = new Map<string, number>([[stateKey(state), 0]])
  open.push({ state, g: 0, f: unmetCount(state, goal), seq: seq++, path: [], via: null })

  while (open.size) {
    const node = open.pop()
    if (satisfies(node.state, goal)) return { plan: node.path, nodes: expansions, reason: 'ok' }
    if (++expansions > maxExpansions) return { plan: [], nodes: expansions, reason: 'budget' }
    if (node.path.length >= maxSteps) continue
    const key = stateKey(node.state)
    if (node.g > (best.get(key) ?? Infinity)) continue
    for (const action of mine) {
      if (!satisfies(node.state, action.pre ?? {})) continue
      const nextState = applyEffects(node.state, action.eff ?? {})
      const g = node.g + (Number(action.cost) || 1)
      const nk = stateKey(nextState)
      if (g >= (best.get(nk) ?? Infinity)) continue
      best.set(nk, g)
      open.push({ state: nextState, g, f: g + unmetCount(nextState, goal), seq: seq++, path: [...node.path, action], via: action })
    }
  }
  return { plan: [], nodes: expansions, reason: 'unreachable' }
}

function breaksPreconds(effects: Effects, conds: Record<string, Cond>): string[] {
  const hits: string[] = []
  for (const key of Object.keys(conds)) {
    if (!(key in effects)) continue
    const eff = effects[key]
    if (!isDelta(eff) || isComparison(conds[key])) hits.push(key)
  }
  return hits
}

export interface Collision {
  kind: string
  attacker: string
  victim: string
  byAction: string
  againstAction: string
  vars: string[]
  atStep: { attacker: number; victim: number }
}

export function detectCollisions(plans: Array<{ id: string; goal?: Record<string, Cond>; plan: PlannerAction[] }>): Collision[] {
  const out: Collision[] = []
  for (let a = 0; a < plans.length; a++) {
    for (let b = 0; b < plans.length; b++) {
      if (a === b) continue
      const A = plans[a]
      const B = plans[b]
      if (!A?.plan?.length || !B?.plan?.length) continue
      for (let i = 0; i < A.plan.length; i++) {
        for (let j = i; j < B.plan.length; j++) {
          const broken = breaksPreconds(A.plan[i].eff ?? {}, B.plan[j].pre ?? {})
          if (!broken.length) continue
          out.push({
            kind: broken.some((k) => isDelta(A.plan[i].eff?.[k])) ? '数值争夺' : '前提破坏',
            attacker: A.id,
            victim: B.id,
            byAction: A.plan[i].id,
            againstAction: B.plan[j].id,
            vars: broken,
            atStep: { attacker: i + 1, victim: j + 1 }
          })
        }
      }
      const ga = A.goal ?? {}
      const gb = B.goal ?? {}
      for (const key of Object.keys(ga)) {
        if (!(key in gb)) continue
        if (!isComparison(ga[key]) && !isComparison(gb[key]) && ga[key] !== gb[key]) {
          out.push({
            kind: '目标互斥', attacker: A.id, victim: B.id,
            byAction: `goal:${key}`, againstAction: `goal:${key}`,
            vars: [key], atStep: { attacker: 0, victim: 0 }
          })
        }
      }
    }
  }
  return out.sort((x, y) =>
    x.atStep.attacker - y.atStep.attacker ||
    (x.attacker < y.attacker ? -1 : x.attacker > y.attacker ? 1 : 0) ||
    (x.byAction < y.byAction ? -1 : 1)
  )
}

export interface SimAct {
  round: number
  agent: string
  action: string | null
  label: string | null
  reason: string
  interrupted: boolean
  remaining?: number
}

export interface SimRound {
  round: number
  acts: SimAct[]
  collisions: Collision[]
  tension: number
  done: string[]
}

export interface SimulationResult {
  state: Record<string, unknown>
  rounds: SimRound[]
  collisions: Array<Collision & { round: number }>
  searches: number
  tension: number
  variants: Array<{ label: string; set: Record<string, unknown>; diverge: Array<{ agent: string; before: string | null; after: string | null; changed: boolean }> }>
  report?: string
}

export function simulate(input: PlannerInput = {}): SimulationResult {
  const world = { ...(input.world ?? {}) }
  const agents: PlannerAgent[] = (input.agents ?? [])
    .map((a) => ({ ...a, goal: a.goal ?? {} }))
    .sort((x, y) => (Number(y.priority) || 0) - (Number(x.priority) || 0) || (x.id < y.id ? -1 : 1))
  const actions: PlannerAction[] = (input.actions ?? []).map((a, i) => ({ ...a, id: a.id || `a${i + 1}`, cost: Number(a.cost) || 1 }))
  const rounds = Math.max(1, Math.min(20, Number(input.rounds) || 4))
  const maxExpansions = Math.max(50, Math.min(20000, Number(input.maxExpansions) || 2000))
  const maxSteps = Math.max(1, Math.min(40, Number(input.maxPlanSteps) || 10))

  const result = run(world)
  const variants = (input.variants ?? []).map((v) => {
    const patched = { ...world, ...(v.set ?? {}) }
    const alt = run(patched)
    return {
      label: v.label ?? stateKey(v.set ?? {}),
      set: v.set ?? {},
      diverge: agents.map((a) => {
        const was = result.rounds[0]?.acts.find((x) => x.agent === a.id)?.action ?? null
        const now = alt.rounds[0]?.acts.find((x) => x.agent === a.id)?.action ?? null
        return { agent: a.id, before: was, after: now, changed: was !== now }
      })
    }
  })
  return { ...result, variants }

  function run(state0: Record<string, unknown>): Omit<SimulationResult, 'variants'> {
    let state = state0
    const trace: SimRound[] = []
    const allCollisions: Array<Collision & { round: number }> = []
    const cur = new Map<string, { plan: PlannerAction[]; reason: string }>(agents.map((a) => [a.id, { plan: [], reason: 'init' }]))
    let searches = 0
    for (let r = 1; r <= rounds; r++) {
      for (const a of agents) {
        const slot = cur.get(a.id)!
        if (!Object.keys(a.goal ?? {}).length) {
          slot.plan = []
          slot.reason = 'no-goal'
          continue
        }
        if (satisfies(state, a.goal)) {
          slot.plan = []
          slot.reason = 'done'
          continue
        }
        const headOk = slot.plan.length > 0 && satisfies(state, slot.plan[0].pre ?? {})
        if (!headOk) {
          searches += 1
          const p = planFor(state, a, actions, { maxExpansions, maxSteps })
          slot.plan = p.plan
          slot.reason = p.reason
        }
      }
      const plans = agents.map((a) => ({ id: a.id, agent: a, goal: a.goal, plan: cur.get(a.id)!.plan, reason: cur.get(a.id)!.reason }))
      const collisions = detectCollisions(plans)
      allCollisions.push(...collisions.map((c) => ({ ...c, round: r })))
      const acts: SimAct[] = []
      for (const p of plans) {
        const slot = cur.get(p.id)!
        const step = slot.plan[0]
        if (!step) {
          acts.push({ round: r, agent: p.id, action: null, label: null, reason: slot.reason, interrupted: false })
          continue
        }
        if (!satisfies(state, step.pre ?? {})) {
          slot.plan = []
          slot.reason = 'interrupted'
          acts.push({ round: r, agent: p.id, action: step.id, label: step.label ?? step.id, reason: 'interrupted', interrupted: true })
          continue
        }
        state = applyEffects(state, step.eff ?? {})
        slot.plan = slot.plan.slice(1)
        acts.push({ round: r, agent: p.id, action: step.id, label: step.label ?? step.id, reason: 'ok', interrupted: false, remaining: slot.plan.length })
      }
      const done = agents.filter((a) => satisfies(state, a.goal)).map((a) => a.id)
      trace.push({ round: r, acts, collisions, tension: tensionOf(acts, collisions), done })
      if (done.length === agents.length) break
      if (acts.every((a) => !a.action || a.interrupted)) break
    }
    return { state, rounds: trace, collisions: allCollisions, searches, tension: round2avg(trace.map((t) => t.tension)) }
  }

  function tensionOf(acts: SimAct[], collisions: Collision[]): number {
    const acted = acts.filter((a) => a.action && !a.interrupted).length
    const blocked = acts.filter((a) => a.interrupted).length
    const stuck = acts.filter((a) => !a.action).length
    const raw = acted * 0.4 + blocked * 0.8 + collisions.length * 1.0
    const denom = Math.max(1, agents.length)
    return Math.max(0, Math.min(1, raw / denom / 1.6 - stuck * 0.15 + 0.1))
  }
}

function round2avg(list: number[]): number {
  if (!list.length) return 0
  return Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 1000) / 1000
}

/** 把推演结果排成可读文本。 */
export function summarizeSimulation(sim: SimulationResult): string {
  const lines: string[] = []
  for (const r of sim.rounds) {
    lines.push(`第 ${r.round} 幕（张力 ${r.tension.toFixed(2)}）`)
    for (const a of r.acts) {
      if (!a.action) {
        const why = a.reason === 'done' ? '已达目标，无动作'
          : a.reason === 'no-goal' ? '没有目标'
            : a.reason === 'budget' ? '搜索超预算'
              : '目标不可达（缺行动或前提写死）'
        lines.push(`  ${a.agent}：${why}`)
      } else if (a.interrupted) {
        lines.push(`  ${a.agent}：想「${a.label ?? a.action}」，前提已被破坏，改主意`)
      } else {
        lines.push(`  ${a.agent}：${a.label ?? a.action}${a.remaining ? `（还差 ${a.remaining} 步）` : '（目标达成）'}`)
      }
    }
    for (const c of r.collisions) {
      if (c.kind === '目标互斥') lines.push(`  ⚔ ${c.attacker} 与 ${c.victim} 要的东西相反（${c.vars.join('、')}）`)
      else lines.push(`  ⚔ [${c.kind}] ${c.attacker} 的「${c.byAction}」废掉 ${c.victim} 的「${c.againstAction}」（${c.vars.join('、')}）`)
    }
    if (r.done.length) lines.push(`  已达成：${r.done.join('、')}`)
  }
  lines.push(`全剧张力均值 ${sim.tension.toFixed(2)}｜冲突 ${sim.collisions.length} 条`)
  if (sim.collisions.length === 0) lines.push('没有冲突：所有人的计划互不干涉——这不是好剧本，需要给角色互斥的目标。')
  for (const v of sim.variants) {
    const moved = v.diverge.filter((d) => d.changed)
    lines.push(`反事实「${v.label}」：${moved.length} 个角色首步改变` +
      (moved.length ? `（${moved.map((d) => `${d.agent}: ${d.before ?? '无'} → ${d.after ?? '无'}`).join('；')}）` : ''))
  }
  return lines.join('\n')
}
