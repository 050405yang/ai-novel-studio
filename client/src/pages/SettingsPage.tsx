// v0.23.1（批次 E2）：八个设置面板拆分至 ./settings/（本文件仅保留页骨架与 tab 编排）
// UI 优化（2026-12-22）：左侧子导航 + 内容区，外观主题卡在 AppearancePanel。
import { useState } from 'react'
import { Coins, Cpu, Palette, PenLine, RefreshCw, Settings, SlidersHorizontal } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { ProvidersPanel } from './settings/ProvidersPanel'
import { ModelRoutesPanel } from './settings/ModelRoutesPanel'
import { UsagePanel } from './settings/UsagePanel'
import { UpdatePanel } from './settings/UpdatePanel'
import { WritingPanel } from './settings/WritingPanel'
import { AppearancePanel } from './settings/AppearancePanel'
import { PageHeader } from '../components/ui'

type SettingsTab = 'providers' | 'routes' | 'usage' | 'appearance' | 'writing' | 'update'
const TABS: Array<{ key: SettingsTab; label: string; icon: LucideIcon }> = [
  { key: 'providers', label: '供应商', icon: SlidersHorizontal },
  { key: 'routes', label: '模型路由', icon: Cpu },
  { key: 'usage', label: '成本', icon: Coins },
  { key: 'writing', label: '写作', icon: PenLine },
  { key: 'appearance', label: '外观', icon: Palette },
  { key: 'update', label: '更新', icon: RefreshCw }
]

export function SettingsPage({ initialTab = 'providers' }: { initialTab?: SettingsTab }): React.JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  return (
    <div className="page settings-page">
      <PageHeader
        icon={Settings}
        eyebrow="Settings"
        title="设置"
        description="供应商与 API Key、模型路由、写作偏好、外观主题与更新——随时调整，立即生效。"
      />
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          <div className="workspace-side-title" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px 8px' }}>
            <Settings size={13} /> 设置分类
          </div>
          {TABS.map((t) => {
            const Icon = t.icon
            return (
              <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)} aria-current={tab === t.key ? 'page' : undefined}>
                <Icon size={14} />
                {t.label}
              </button>
            )
          })}
        </nav>
        <div className="settings-main">
          {tab === 'providers' && <ProvidersPanel />}
          {tab === 'routes' && <ModelRoutesPanel />}
          {tab === 'usage' && <UsagePanel />}
          {tab === 'writing' && <WritingPanel />}
          {tab === 'appearance' && <AppearancePanel />}
          {tab === 'update' && <UpdatePanel />}
        </div>
      </div>
    </div>
  )
}
