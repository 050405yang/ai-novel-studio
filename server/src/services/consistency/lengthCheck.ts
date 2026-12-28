// 战役三（D169）：篇幅确定性检查（目标/下限/上限来自 lengthPolicy；主审读立即产出 P1/告警）
export interface LengthIssue {
  code: 'LENGTH_LOW' | 'LENGTH_HIGH'
  level: 'block' | 'warn'
  message: string
}
export function hanCountText(text: string): number {
  return (String(text ?? '').match(/[\u4e00-\u9fff]/g) ?? []).length
}
export function checkLengthIssues(chars: number, policy: { target: number; min: number; max: number }): LengthIssue[] {
  const out: LengthIssue[] = []
  const n = Math.max(0, Math.floor(Number(chars) || 0))
  if (n < policy.min) {
    out.push({
      code: 'LENGTH_LOW', level: 'block',
      message: `本章 ${n} 字，低于下限 ${policy.min}（目标 ${policy.target}）`
    })
  } else if (n > policy.max) {
    out.push({
      code: 'LENGTH_HIGH', level: 'warn',
      message: `本章 ${n} 字，高于上限 ${policy.max}（目标 ${policy.target}）`
    })
  }
  return out
}
