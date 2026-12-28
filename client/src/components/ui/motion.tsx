import { useEffect, useRef, useState } from 'react'

/** 路由/面板入场（纯 CSS，不依赖 IntersectionObserver，jsdom 安全）。 */
export function FadeIn({ children, className = '', delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }): React.JSX.Element {
  return (
    <div className={`ui-fade-in ${className}`.trim()} style={{ animationDelay: `${delay}ms` }}>
      {children}
    </div>
  )
}

/** 列表错峰入场：子项按顺序延迟（最多 8 项，避免长列表拖沓）。 */
export function Stagger({ children, className = '' }: { children: React.ReactNode; className?: string }): React.JSX.Element {
  return <div className={`ui-stagger ${className}`.trim()}>{children}</div>
}

function prefersReduced(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

/** 数字滚动（reduced-motion 或非浏览器环境直接显示终值）。 */
export function CountUp({ value, duration = 520, className }: { value: number; duration?: number; className?: string }): React.JSX.Element {
  const [shown, setShown] = useState(value)
  const raf = useRef<number | null>(null)
  useEffect(() => {
    if (prefersReduced() || typeof requestAnimationFrame !== 'function' || !Number.isFinite(value)) {
      setShown(value)
      return undefined
    }
    const start = performance.now()
    const from = 0
    const tick = (now: number): void => {
      const p = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - p, 3)
      setShown(Math.round(from + (value - from) * eased))
      if (p < 1) raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => { if (raf.current !== null) cancelAnimationFrame(raf.current) }
  }, [value, duration])
  return <span className={className}>{shown.toLocaleString()}</span>
}

/** 卡片光晕（pointer 位置写入 CSS 变量；无 JS 也能正常显示）。 */
export function SpotlightCard({ children, className = '', ...rest }: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      className={`ui-spotlight ${className}`.trim()}
      onMouseMove={(e) => {
        const el = e.currentTarget
        const rect = el.getBoundingClientRect()
        el.style.setProperty('--spot-x', `${e.clientX - rect.left}px`)
        el.style.setProperty('--spot-y', `${e.clientY - rect.top}px`)
      }}
      {...rest}
    >
      {children}
    </div>
  )
}
