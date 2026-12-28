import { useId, useState } from 'react'
import { Check, GitBranch, X } from 'lucide-react'
import type { CandidateDraft } from './types'

// v1.0 后续（A1 多候选分支生成）：候选并排对比面板——串行生成的 N 份候选逐份预览，
// 用户选定一份"采用为正文"（复制走版本恢复），其余候选保留在版本历史（note=「候选 N」）。
// 纯展示 + 采纳回调；唯一本地状态是"查看全文"展开集合，不预选、不自动采用。

interface CandidatesPanelProps {
  candidates: CandidateDraft[]
  busy: boolean
  onAdopt: (candidate: CandidateDraft) => void
  onClose: () => void
}

const PREVIEW_HEAD = 600
const PREVIEW_TAIL = 200

function labelOf(candidate: CandidateDraft): string {
  const note = candidate.note?.trim()
  return note ? note : `候选 ${candidate.index + 1}`
}

export function CandidatesPanel({ candidates, busy, onAdopt, onClose }: CandidatesPanelProps): React.JSX.Element {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())
  const baseId = useId()

  const toggleFull = (versionId: number): void => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(versionId)) next.delete(versionId)
      else next.add(versionId)
      return next
    })
  }

  return (
    <section className="cp-candidates panel" aria-label="候选对比" aria-busy={busy}>
      <div className="cp-candidates__header">
        <h3 className="cp-candidates__title t3">
          <GitBranch size={14} aria-hidden="true" />
          <span>候选对比（{candidates.length} 份）</span>
        </h3>
        <button
          type="button"
          className="cp-candidates__close"
          onClick={onClose}
          title="关闭"
          aria-label="关闭候选对比"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <p className="cp-candidates__note muted t-small">
        每份候选已存入版本历史。采用前会保留当前正文，之后也可以找回其他候选。
      </p>
      <div className="cp-candidates__list">
        {candidates.map((c) => {
          const label = labelOf(c)
          const content = c.content ?? ''
          const isEmpty = content.trim().length === 0
          const isExpanded = expanded.has(c.versionId)
          const bodyId = `${baseId}-candidate-${c.versionId}`
          const chars = !isExpanded && !isEmpty ? Array.from(content) : []
          const hasTail = chars.length > PREVIEW_HEAD + PREVIEW_TAIL
          return (
            <article
              key={c.versionId}
              className="cp-candidates__card"
              aria-label={`${label}，${c.wordCount.toLocaleString()} 字`}
            >
              <div className="cp-candidates__card-head">
                <strong className="cp-candidates__meta t3">{label} · {c.wordCount.toLocaleString()} 字</strong>
                <div className="cp-candidates__actions">
                  <button
                    type="button"
                    className="cp-candidates__btn cp-candidates__toggle"
                    onClick={() => toggleFull(c.versionId)}
                    aria-expanded={isExpanded}
                    aria-controls={bodyId}
                    disabled={isEmpty}
                    title={isEmpty ? '暂无正文可展开' : isExpanded ? '收起全文' : '查看全文'}
                  >
                    {isExpanded ? '收起全文' : '查看全文'}
                  </button>
                  <button
                    type="button"
                    className="cp-candidates__btn cp-candidates__adopt sm primary"
                    disabled={busy || isEmpty}
                    onClick={() => onAdopt(c)}
                    title="把这份候选设为当前正文（当前内容先存版本快照）"
                  >
                    <Check size={12} className="icon-gap" aria-hidden="true" />采用为正文
                  </button>
                </div>
              </div>
              <div
                id={bodyId}
                className="cp-candidates__body"
                data-expanded={isExpanded ? 'true' : 'false'}
              >
                {isEmpty ? (
                  <div className="cp-candidates__empty muted">（此候选暂无正文）</div>
                ) : isExpanded ? (
                  <div className="cp-candidates__full muted">{content}</div>
                ) : (
                  <>
                    <div className="cp-candidates__block">
                      <span className="cp-candidates__label muted">开头</span>
                      <div className="cp-candidates__excerpt muted">
                        {chars.slice(0, PREVIEW_HEAD).join('')}
                        {chars.length > PREVIEW_HEAD ? ' …' : ''}
                      </div>
                    </div>
                    {hasTail && (
                      <div className="cp-candidates__block">
                        <span className="cp-candidates__label muted">收尾</span>
                        <div className="cp-candidates__excerpt muted">… {chars.slice(-PREVIEW_TAIL).join('')}</div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
