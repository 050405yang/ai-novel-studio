import { useEffect, useId, useState } from 'react'
import type { VersionDiffInfo } from '../../types'
import type { ChapterVersion } from './types'

// v0.25.0（审查 S1）：从 ChapterExecutionPage 拆出的版本历史面板。
// 数据操作（查看/恢复/对比）由主页面以 actions 注入，本组件只负责呈现与交互编排。
// CP-1506：长列表（>= 8 份）提供编号/备注本地查找；不改版本顺序、不改动作与空状态。

// 传入完整版本对象而非仅 id——「查看」需要 note/createdAt 组装详情标题
export interface VersionActions {
  view: (v: ChapterVersion) => void
  restore: (v: ChapterVersion) => void
  diff: (v: ChapterVersion) => void
}

export const VERSION_SEARCH_THRESHOLD = 8

function filterVersions(versions: ChapterVersion[], query: string): ChapterVersion[] {
  const raw = query.trim().toLowerCase()
  if (!raw) return versions
  const q = raw.replace(/^#+/, '')
  if (!q) return versions
  return versions.filter((v) => {
    const id = String(v.id).toLowerCase()
    const note = (v.note ?? '').toLowerCase()
    return id.includes(q) || note.includes(q) || note.includes(raw)
  })
}

export function VersionHistoryPanel({
  versions,
  versionDiff,
  busy,
  streaming,
  actions,
  onClose,
  scopeKey
}: {
  versions: ChapterVersion[] | null
  versionDiff: VersionDiffInfo | null
  busy: boolean
  streaming: boolean
  actions: VersionActions
  onClose: () => void
  scopeKey?: string | number | null
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const searchId = useId()
  const total = versions?.length ?? 0
  const showSearch = total >= VERSION_SEARCH_THRESHOLD
  const normalizedQuery = query.trim()
  const filtering = showSearch && normalizedQuery.length > 0
  const visibleVersions = filtering ? filterVersions(versions ?? [], query) : versions
  const noResults = filtering && (visibleVersions?.length ?? 0) === 0

  useEffect(() => {
    setQuery('')
  }, [scopeKey])

  useEffect(() => {
    if (!showSearch) setQuery('')
  }, [showSearch])

  return (
    <div className="panel vh-panel" style={{ marginTop: 12, background: 'var(--bg-card)' }}>
      <div className="row justify-between vh-head">
        <strong>版本历史</strong>
        <button type="button" onClick={onClose} style={{ fontSize: 12, padding: '2px 6px' }}>
          关闭
        </button>
      </div>
      {versions && versions.length === 0 && (
        <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
          暂无版本（生成正文时会自动存快照）
        </p>
      )}
      {showSearch && (
        <div className="vh-search" role="search" aria-label="查找版本">
          <label className="vh-search__label" htmlFor={searchId}>
            查找
          </label>
          <input
            id={searchId}
            className="vh-search__input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                if (e.nativeEvent.isComposing) return
                e.preventDefault()
                setQuery('')
              }
            }}
            placeholder="编号或备注"
            aria-label="按编号或备注查找版本"
            autoComplete="off"
          />
          <button
            type="button"
            className="sm vh-search__clear"
            onClick={() => setQuery('')}
            disabled={query.length === 0}
            aria-label="清空查找"
          >
            清空
          </button>
          <span className="vh-search__count muted t-small" role="status" aria-live="polite">
            {filtering ? `显示 ${visibleVersions?.length ?? 0} / 共 ${total} 份` : `共 ${total} 份`}
          </span>
        </div>
      )}
      {noResults && (
        <p className="vh-search__empty muted">
          没有找到匹配「{normalizedQuery}」的版本，共 {total} 份。可点「清空」查看全部。
        </p>
      )}
      <div className="vh-list" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
        {visibleVersions?.map((v) => (
          <div
            key={v.id}
            className="vh-card"
            style={{ fontSize: 12, padding: '6px 10px', background: 'var(--bg-panel)', borderRadius: 6 }}
          >
            <div className="row vh-card__head" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
              <span className="row" style={{ gap: 4 }}>
                <span className="badge">#{v.id}</span>
                {v.role === 'candidate' && <span className="badge" title="草稿区：候选稿/修订提案">草稿</span>}
                {v.role === 'selected' && <span className="badge" style={{ color: 'var(--ok)' }}>选定稿</span>}
                {v.pinned && <span className="badge" title="保留策略不会自动清理">置顶</span>}
              </span>
              <span className="muted t-small vh-meta">
                {v.note} · {v.createdAt} · {v.wordCount} 字
              </span>
            </div>
            <div
              className="muted vh-preview"
              style={{
                fontSize: 11,
                marginTop: 4,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}
            >
              {v.preview}
            </div>
            {/* P20（U1）：查看全文 + 恢复此版本（版本历史可用了） */}
            <div className="row vh-actions" style={{ gap: 6, marginTop: 6 }}>
              <button className="sm" disabled={busy} onClick={() => actions.view(v)}>
                查看
              </button>
              <button
                className="sm"
                style={{ color: 'var(--accent-bright)', borderColor: 'var(--accent)' }}
                disabled={busy || streaming}
                onClick={() => actions.restore(v)}
              >
                恢复
              </button>
              {/* v0.24.2（F3）：对比当前——恢复前检视差异 */}
              <button className="sm" disabled={busy} onClick={() => actions.diff(v)}>
                对比当前
              </button>
            </div>
            {versionDiff?.versionId === v.id && (
              <div
                style={{
                  marginTop: 6,
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  maxHeight: 280,
                  overflow: 'auto',
                  fontSize: 11,
                  lineHeight: 1.6,
                  background: 'var(--bg)'
                }}
              >
                <div
                  className="muted t-small"
                  style={{
                    padding: '4px 8px',
                    position: 'sticky',
                    top: 0,
                    background: 'var(--bg-card)',
                    borderBottom: '1px solid var(--border)'
                  }}
                >
                  v{v.id} vs 当前：+{versionDiff.added} / -{versionDiff.removed}
                  {versionDiff.degraded ? '（差异过大，仅逐行对照）' : ''}
                </div>
                {versionDiff.lines.map((l, i) => (
                  <div
                    key={i}
                    style={{
                      padding: '1px 8px',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-all',
                      background:
                        l.type === 'add'
                          ? 'var(--ok-soft)'
                          : l.type === 'del'
                            ? 'var(--danger-soft)'
                            : undefined,
                      color:
                        l.type === 'add'
                          ? 'var(--ok)'
                          : l.type === 'del'
                            ? 'var(--danger)'
                            : 'var(--text-dim)'
                    }}
                  >
                    {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}
                    {l.text || ' '}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
