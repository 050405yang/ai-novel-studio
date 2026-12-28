import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CornerDownLeft, Search } from 'lucide-react'
import { novelApi } from '../api'

// ============================================================
// P27 2-7：Ctrl+K 命令面板——搜小说 + 跳页面
// ============================================================

const PAGES: Array<{ label: string; to: string; group: string }> = [
  { label: '小说列表', to: '/', group: '导航' },
  { label: '创造工坊', to: '/studio', group: '导航' },
  { label: '创作中枢', to: '/hub', group: '导航' },
  { label: '自动导演', to: '/director', group: '导航' },
  { label: '章节执行', to: '/chapters', group: '导航' },
  { label: '任务中心', to: '/tasks', group: '导航' },
  { label: '知识库', to: '/knowledge', group: '资产' },
  { label: '写法引擎', to: '/style-engine', group: '资产' },
  { label: '世界样本库', to: '/worlds', group: '资产' },
  { label: '推进模式库', to: '/story-modes', group: '资产' },
  { label: '流派管理', to: '/genres', group: '资产' },
  { label: '反 AI 规则', to: '/anti-ai', group: '资产' },
  { label: '标题工坊', to: '/titles', group: '资产' },
  { label: '基础角色库', to: '/base-characters', group: '资产' },
  { label: '拆书', to: '/book-analysis', group: '资产' },
  { label: '提示词工作台', to: '/prompt-workbench', group: '资产' },
  { label: '设置', to: '/settings', group: '系统' },
  { label: '帮助', to: '/help', group: '系统' }
]

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }): React.JSX.Element | null {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const novels = useQuery<{ novels: Array<{ id: number; title: string }> }>({
    queryKey: ['novels'],
    queryFn: novelApi.list,
    enabled: open
  })

  useEffect(() => {
    if (open) {
      setQuery('')
      setSel(0)
      setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [open])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const pages = PAGES.filter((p) => p.label.toLowerCase().includes(q)).map((p) => ({
      key: 'page:' + p.to,
      label: p.label,
      desc: '页面 · ' + p.group,
      to: p.to
    }))
    const books = (novels.data?.novels ?? [])
      .filter((n) => n.title.toLowerCase().includes(q))
      .map((n) => ({ key: 'novel:' + n.id, label: n.title || `#${n.id}`, desc: '小说', to: `/novels/${n.id}` }))
    return [...pages, ...books]
  }, [query, novels.data])

  if (!open) return null

  const go = (to: string): void => {
    onClose()
    navigate(to)
  }

  return (
    <div
      // v0.17.0（审查 C35）：补 dialog 语义——读屏器识别模态并聚焦
      role="dialog"
      aria-modal="true"
      aria-label="命令面板"
      className="command-overlay"
      onClick={onClose}
    >
      <div className="command-panel" onClick={(e) => e.stopPropagation()}>
        <div className="command-input-row">
          <Search size={16} className="command-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="command-input"
            aria-label="搜索小说或页面"
            placeholder="搜索小说或页面…（Esc 关闭）"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSel(0) }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              else if (e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, results.length - 1))
              else if (e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0))
              else if (e.key === 'Enter' && results[sel]) go(results[sel].to)
            }}
          />
          <kbd className="command-kbd">Esc</kbd>
        </div>
        <div className="command-results" role="listbox" aria-label="搜索结果">
          {results.length === 0 && (
            <div className="command-empty">
              <span className="command-empty-icon" aria-hidden="true"><Search size={18} /></span>
              <span>{query ? '无匹配结果' : '输入关键字搜索小说、页面与命令'}</span>
            </div>
          )}
          {results.map((r, i) => (
            <button
              key={r.key}
              role="option"
              aria-selected={i === sel}
              className={`command-result${i === sel ? ' active' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => go(r.to)}
            >
              <span className="command-result-main">
                <span className="command-result-label">{r.label}</span>
                <span className="command-result-desc">{r.desc}</span>
              </span>
              {i === sel && <CornerDownLeft size={13} className="command-result-enter" aria-hidden="true" />}
            </button>
          ))}
        </div>
        <div className="command-foot" aria-label="键盘操作提示">
          <span><kbd className="command-kbd">↑</kbd><kbd className="command-kbd">↓</kbd> 选择</span>
          <span><kbd className="command-kbd">Enter</kbd> 打开</span>
          <span><kbd className="command-kbd">Esc</kbd> 关闭</span>
          <span className="command-foot-brand">墨砚工作台 · 命令</span>
        </div>
      </div>
    </div>
  )
}
