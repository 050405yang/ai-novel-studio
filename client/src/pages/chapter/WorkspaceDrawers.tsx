import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { Side, useWorkspaceDrawers } from './hooks/useWorkspaceDrawers'

const focusable = 'button, a[href], input, textarea, select, summary, [contenteditable], [tabindex]'
function handleKeys(event: KeyboardEvent<HTMLDivElement>, close: () => void): void {
  const host = event.currentTarget
  if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof Element)) return
  if (event.target.closest('[role="dialog"], [role="alertdialog"], dialog') !== host) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  } else if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    // Chromium 可能仍为收起的 details 内容保留矩形，实际只能聚焦 summary。
    const stops = Array.from(host.querySelectorAll<HTMLElement>(focusable)).filter(el =>
      el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[hidden], [inert], [aria-hidden="true"], details:not([open]) > :not(summary)') &&
      el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
    const first = stops[0]
    const last = stops[stops.length - 1]
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next?.focus()
    }
  }
}

/** 始终保留面板实例和未发送的对话，在覆盖布局下才启用抽屉语义。 */
export function WorkspaceSide({ drawer, side, children }: {
  drawer: ReturnType<typeof useWorkspaceDrawers>
  side: Side
  children: ReactNode
}): React.JSX.Element {
  const label = side === 'chapters' ? '章节与资料' : '写作助手'
  const open = drawer.panel === side
  const modalTrigger = useRef<HTMLElement | null>(null)
  // 新建章节先禁用按钮，再打开同级对话框。禁用时没有 blur，记录最后聚焦的控件以便取消后恢复。
  useLayoutEffect(() => {
    const trigger = modalTrigger.current
    if (!trigger) return
    if (!open || !trigger.isConnected) modalTrigger.current = null
    else if (!trigger.matches(':disabled') && trigger.ownerDocument.activeElement === trigger.ownerDocument.body) {
      modalTrigger.current = null
      trigger.focus({ preventScroll: true })
    }
  })
  return <div className="workspace-side" data-side={side} id={drawer.prefix + '-' + side}
    onFocusCapture={open ? event => { modalTrigger.current = event.target } : undefined}
    onBlurCapture={open ? event => {
      const next = event.relatedTarget
      if (next instanceof Element && !event.currentTarget.contains(next) && !next.closest('[role="dialog"], [role="alertdialog"], dialog')) {
        modalTrigger.current = null
      }
    } : undefined}
    inert={!!drawer.panel && !open} role={open ? 'dialog' : undefined} aria-modal={open || undefined}
    aria-label={open ? label : undefined} onKeyDown={open ? event => handleKeys(event, drawer.close) : undefined}>
    {open && <div className="workspace-drawer-head">
      <strong>{label}</strong>
      <button className="sm workspace-drawer-close" onClick={drawer.close} aria-label={'关闭' + label}>收起</button>
    </div>}
    {children}
  </div>
}