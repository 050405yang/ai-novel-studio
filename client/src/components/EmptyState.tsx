import type { LucideIcon } from 'lucide-react'
import { Inbox } from 'lucide-react'

// P16 P2 + P23 批0：统一空状态组件（UI 优化：类名驱动纸感空态）
export function EmptyState({
  icon: Icon = Inbox,
  title,
  desc,
  action
}: {
  icon?: LucideIcon
  title: string
  desc?: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="empty-state">
      <div className="empty-state-icon" aria-hidden="true">
        <Icon size={24} />
      </div>
      <div className="empty-state-title">{title}</div>
      {desc && <div className="empty-state-desc">{desc}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  )
}
