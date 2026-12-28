import { useEffect } from 'react'
import type { LucideIcon } from 'lucide-react'

/** 统一页头：标题 + 说明 + 右侧操作。 */
export function PageHeader({
  title,
  description,
  icon: Icon,
  eyebrow,
  actions
}: {
  title: string
  description?: React.ReactNode
  icon?: LucideIcon
  eyebrow?: string
  actions?: React.ReactNode
}): React.JSX.Element {
  return (
    <header className="page-header">
      <div className="page-header-main">
        {Icon && (
          <span className="page-header-icon" aria-hidden="true">
            <Icon size={20} />
          </span>
        )}
        <div className="page-header-text">
          {eyebrow && <div className="page-header-eyebrow">{eyebrow}</div>}
          <h1 className="page-header-title">{title}</h1>
          {description && <div className="page-header-desc">{description}</div>}
        </div>
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  )
}

export function StatCard({
  label,
  value,
  sub,
  icon: Icon,
  tone = 'accent'
}: {
  label: string
  value: React.ReactNode
  sub?: React.ReactNode
  icon?: LucideIcon
  tone?: 'accent' | 'ok' | 'warn' | 'danger'
}): React.JSX.Element {
  return (
    <div className={`stat-card tone-${tone}`}>
      <div className="stat-head">
        {Icon && <span className="stat-icon" aria-hidden="true"><Icon size={15} /></span>}
        <span className="stat-label">{label}</span>
      </div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  )
}

export function StatusBadge({
  children,
  tone = 'neutral',
  title
}: {
  children: React.ReactNode
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger'
  title?: string
}): React.JSX.Element {
  return (
    <span className={`ui-badge tone-${tone}`} title={title}>
      {children}
    </span>
  )
}

export interface SegmentOption<T extends string> {
  key: T
  label: React.ReactNode
  count?: number
}

export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel
}: {
  options: Array<SegmentOption<T>>
  value: T
  onChange: (key: T) => void
  ariaLabel?: string
}): React.JSX.Element {
  return (
    <div className="segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.key}
          role="tab"
          aria-selected={value === o.key}
          className={value === o.key ? 'active' : ''}
          onClick={() => onChange(o.key)}
        >
          {o.label}
          {typeof o.count === 'number' && <span className="segmented-count">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
  width = 420
}: {
  open: boolean
  onClose: () => void
  title: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  width?: number
}): React.JSX.Element | null {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="ui-drawer-layer">
      <div className="ui-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="ui-drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : '详情'} style={{ width: `min(${width}px, 92vw)` }}>
        <div className="ui-drawer-head">
          <strong>{title}</strong>
          <button className="ghost sm" onClick={onClose} aria-label="关闭">关闭</button>
        </div>
        <div className="ui-drawer-body">{children}</div>
        {footer && <div className="ui-drawer-foot">{footer}</div>}
      </aside>
    </div>
  )
}
