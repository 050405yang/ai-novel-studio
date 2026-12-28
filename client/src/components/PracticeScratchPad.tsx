import { useId, useState } from 'react'
import { scratchStats, usePracticeScratch, type PracticeScratchControl, type ScratchDraft } from './usePracticeScratch'

export interface PracticeScratchPadProps {
  /** 当前书 id：变化即视为换书，旧草稿立即作废，绝不串书 */
  novelId: number
  /** 当前练习 id：仅用于无障碍描述与换题提示，不参与清空判断 */
  exerciseId: string
  /** 卡片的例句：只在作者主动点击「填入卡片例句」时进入输入框，从不自动填入 */
  beforeHint?: string
  afterHint?: string
  /** 可选受控：父组件用 usePracticeScratch(novelId) 传入，可在收起/展开间保住草稿 */
  control?: PracticeScratchControl
  disabled?: boolean
}

export function PracticeScratchPad({
  novelId, exerciseId, beforeHint = '', afterHint = '', control, disabled = false
}: PracticeScratchPadProps): React.JSX.Element {
  const fallback = usePracticeScratch(novelId)
  const { draft, update, replace, clear } = control ?? fallback
  const [target, setTarget] = useState<{ draft: ScratchDraft; novelId: number; exerciseId: string } | null>(null)
  const confirming = target?.draft === draft && target.novelId === novelId && target.exerciseId === exerciseId
  const stats = scratchStats(draft)
  const hasText = draft.before.length > 0 || draft.after.length > 0
  const hint = useId()
  const bothFilled = draft.before.trim().length > 0 && draft.after.trim().length > 0

  const askClear = (): void => { if (hasText && !disabled) setTarget({ draft, novelId, exerciseId }) }
  const cancelClear = (): void => setTarget(null)
  const doClear = (): void => { if (confirming && !disabled) clear(); cancelClear() }

  return (
    <section
      className="practice-scratch" data-testid="practice-scratch"
      aria-label="小练笔（只在当前页面，不保存）"
      data-novel-id={novelId} data-exercise-id={exerciseId}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !confirming) return
        e.stopPropagation()
        if (!e.nativeEvent.isComposing) cancelClear()
      }}
    >
      <header className="practice-scratch-head">
        <strong>小练笔</strong>
        <span className="practice-scratch-badge">仅本页临时</span>
      </header>

      <div className="practice-scratch-fields">
        <label className="practice-scratch-field">
          <span>你的原句</span>
          <textarea
            data-testid="scratch-before"
            aria-label="你的原句"
            aria-describedby={hint}
            rows={2}
            value={draft.before}
            disabled={disabled}
            onChange={(e) => update({ before: e.target.value })}
            placeholder={beforeHint ? `例如：${beforeHint}` : '写下你想改的原句（不会从正文读取）'}
          />
        </label>
        <label className="practice-scratch-field">
          <span>你的试改</span>
          <textarea
            data-testid="scratch-after"
            aria-label="你的试改"
            aria-describedby={hint}
            rows={2}
            value={draft.after}
            disabled={disabled}
            onChange={(e) => update({ after: e.target.value })}
            placeholder={afterHint ? `例如：${afterHint}` : '按上面的改法重写这一句'}
          />
        </label>
      </div>

      <div className="practice-scratch-compare" role="status" aria-live="polite" data-testid="practice-scratch-compare">
        {!hasText && <p>两栏都填上后在这里对照字数。练习不会碰正文。</p>}
        {hasText && !bothFilled && (
          <p>原句 {stats.beforeChars} 字 · 试改 {stats.afterChars} 字。把另一栏也填上，就能看出字数差。</p>
        )}
        {bothFilled && (
          <p>
            原句 {stats.beforeChars} 字 → 试改 {stats.afterChars} 字（
            {stats.delta === 0 ? '字数相同' : `${stats.delta > 0 ? '多' : '少'} ${Math.abs(stats.delta)} 字`}）；
            {stats.changed ? ' 句子已改动。' : ' 与原句一样，还没动手改。'}
          </p>
        )}
      </div>

      <div className="practice-scratch-actions">
        <button
          type="button" className="sm" data-testid="scratch-fill"
          disabled={disabled || hasText || (!beforeHint && !afterHint)}
          title={hasText ? '已有草稿，先清空再填入' : '把上面卡片的原句和试改抄进输入框'}
          onClick={() => replace({ before: beforeHint, after: afterHint })}
        >填入卡片例句</button>
        {!confirming ? (
          <button
            type="button" className="sm practice-scratch-clear" data-testid="scratch-clear"
            disabled={disabled || !hasText}
            onClick={askClear}
          >清空</button>
        ) : (
          <>
            <button type="button" className="sm danger" data-testid="scratch-clear-confirm" disabled={disabled} onClick={doClear}>确认清空</button>
            <button type="button" className="sm" data-testid="scratch-clear-cancel" onClick={cancelClear} autoFocus>取消</button>
          </>
        )}
        <span className="practice-scratch-count" data-testid="scratch-count">
          {stats.beforeChars} → {stats.afterChars} 字
        </span>
      </div>

      <p className="practice-scratch-note" id={hint} data-testid="practice-scratch-note">
        收起卡片或换题会保留练笔。<strong>换书、离开本页或刷新即清空</strong>。练笔不会读取或替换正文。
      </p>
    </section>
  )
}

export default PracticeScratchPad
