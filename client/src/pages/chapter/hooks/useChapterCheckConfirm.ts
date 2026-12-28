import { useRef } from 'react'
import type { useConfirm } from '../../../components/useConfirm'
import { useChapterIdentity } from './useChapterIdentity'

const checks = {
  candidates: ['多候选分支生成', '将串行生成 2 份候选，消耗 2 次生成额度。每份存入版本历史，选定后才替换正文。'],
  solution: ['跑方案', '将使用已保存的本章内容和相关上下文运行所选方案，可能多次调用模型。'],
  produce: ['方案接力生产', '将先保存当前空章，再用所选方案接力生成正文并写入本章，可能多次调用模型。'],
  review: ['AI 审核', '将已保存的本章正文及相关上下文发送给模型审核。'],
  proofread: ['辅助校对', '将编辑器中的本章正文发送给模型校对，包括尚未保存的修改。'],
  fix: ['修复 + 重审', '将先保存本章，再把正文及相关上下文发送给模型修复并重审。结果可能替换当前正文。'],
  backfill: ['状态回灌', '将已保存的本章正文及相关上下文发送给模型。人物状态和新事实待确认，伏笔、势力状态和时间线可能直接更新。'],
  refine: ['细化任务单', '将本章标题、摘要和现有任务单发送给模型，结果会直接替换本章任务单。'],
  quote: ['让 AI 修这句', '将先保存本章，再把原句、修改要求及相关上下文发送给模型。结果会存入版本，待你采用。']
} as const

export function useChapterCheckConfirm(options: {
  novelId: number
  selectedChapter: number | null
  content: string | undefined
  blocked: boolean
  confirmFn: ReturnType<typeof useConfirm>[0]
  onError: (message: string) => void
  canRun?: () => boolean
  solutionId?: number | null
}) {
  const identity = useChapterIdentity(options.novelId, options.selectedChapter)
  const latest = useRef(options)
  latest.current = options
  return (kind: keyof typeof checks, run: () => void): void => {
    const forSolution = kind === 'solution' || kind === 'produce'
    const ready = () => !latest.current.blocked && latest.current.canRun?.() !== false &&
      (!forSolution || (!!options.solutionId && latest.current.solutionId === options.solutionId))
    if (!options.selectedChapter || !ready()) return
    if (kind === 'produce' && options.content !== '') return
    if (!['refine', 'candidates', 'produce'].includes(kind) && options.content !== undefined && !options.content.trim()) return
    const token = identity.capture()
    const [title, scope] = checks[kind]
    let used = false
    options.confirmFn({
      title, message: scope + '调用模型可能产生费用，是否继续？',
      confirmText: kind === 'candidates' ? '生成 2 份候选' : kind === 'produce' ? '生产' : title,
      danger: ['fix', 'refine', 'candidates', 'produce'].includes(kind),
      action: () => {
        if (used) return
        used = true
        if (!identity.isActive(token)) return
        if (!ready() || latest.current.content !== options.content) {
          latest.current.onError('正文或任务状态已变化，本次未调用模型，请重新发起操作。')
          return
        }
        run()
      }
    })
  }
}
