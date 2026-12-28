import { useId, useLayoutEffect, useRef, useState } from 'react'

export type Side = 'chapters' | 'assistant'
type Layout = 'wide' | 'split' | 'compact'

/** 布局由容器查询唯一决定。换章和工作区缩放都可能让原来的按钮消失。 */
export function useWorkspaceDrawers(requested: Side | null, setPanel: (panel: Side | null) => void, hidden: boolean) {
  const root = useRef<HTMLDivElement>(null)
  const prefix = useId()
  const [layout, setLayout] = useState<Layout>('wide')
  const previous = useRef<{ side: Side; trigger: HTMLElement | null } | null>(null)
  const panel = !hidden && (layout === 'compact' || (layout === 'split' && requested === 'chapters')) ? requested : null

  useLayoutEffect(() => {
    const host = root.current
    const indicator = host?.querySelector<HTMLElement>('.workspace-backdrop')
    if (!host || !indicator) return
    const measure = (): void => {
      const mode = getComputedStyle(indicator).getPropertyValue('--workspace-layout').trim()
      setLayout(mode === 'compact' || mode === 'split' ? mode : 'wide')
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    // 宽屏上检查正文也会请求助手，不保留这个意图到下次窗口缩小。
    if (requested && !panel) setPanel(null)
    const host = root.current
    if (!host) return
    const focused = host.ownerDocument.activeElement
    if (panel) {
      if (previous.current?.side === panel) return
      previous.current = { side: panel, trigger: focused instanceof HTMLElement && host.contains(focused) ? focused : null }
      host.querySelector<HTMLElement>('[data-side="' + panel + '"] .workspace-drawer-close')?.focus()
    } else if (previous.current) {
      const { trigger, side } = previous.current
      previous.current = null
      if (focused !== host.ownerDocument.body && !host.contains(focused)) return
      const toggle = host.querySelector<HTMLElement>('[data-open-side="' + side + '"]')
      const target = [trigger, toggle, host.querySelector<HTMLElement>('.cm-content, .chapter-toolbar-title > button')]
        .find(el => el?.isConnected && !el.matches(':disabled') && el.getClientRects().length)
      target?.focus({ preventScroll: true })
    }
  }, [panel, requested, setPanel])

  return { root, prefix, panel, close: () => setPanel(null) }
}
