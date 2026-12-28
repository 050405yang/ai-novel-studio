// 写前预检展示已保存的阶段与待补项，编写、保存、检查由编辑器统一引导。
import { useQuery } from '@tanstack/react-query'
import { settleApi } from '../../api'

const LEVEL_META: Record<string, { label: string; color: string }> = {
  block: { label: '阻断', color: 'var(--danger)' },
  warn: { label: '注意', color: 'var(--warn)' },
  info: { label: '提示', color: 'var(--accent-bright)' }
}
const STAGE_LABEL: Record<string, string> = {
  planned: '已规划', outlined: '已细化', drafted: '已写正文', reviewed: '已审读', polished: '已润色', settled: '已沉淀'
}

export function PrewritePanel({ novelId, chapterId }: {
  novelId: number
  chapterId: number | null
}): React.JSX.Element | null {
  const q = useQuery({
    queryKey: ['prewrite', novelId, chapterId],
    queryFn: () => settleApi.prewrite(novelId, chapterId as number),
    enabled: novelId > 0 && chapterId != null
  })
  if (chapterId == null) return null
  const data = q.data
  return (
    <section className="workspace-section" data-testid="prewrite-panel">
      <div className="row justify-between" style={{ gap: 6 }}>
        <strong className="t-small">写前预检</strong>
        {data && (
          <span className="badge plain" title={`当前阶段：${STAGE_LABEL[data.stage] ?? data.stage}`}>
            阶段：{STAGE_LABEL[data.stage] ?? data.stage}
          </span>
        )}
      </div>
      {q.isLoading && <p className="muted t-small" style={{ marginTop: 4 }}>预检中…</p>}
      {q.isError && <p className="t-small" style={{ color: 'var(--danger)' }}>预检失败：{String(q.error)}</p>}
      {data && (
        <>
          <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            <span className="badge" style={{ color: data.precheck.blockers > 0 ? 'var(--danger)' : 'var(--ok)' }}>
              {data.precheck.blockers > 0 ? `阻断 ${data.precheck.blockers}` : '无阻断'}
            </span>
            <span className="badge" style={{ color: data.precheck.warnings > 0 ? 'var(--warn)' : 'var(--ok)' }}>
              {data.precheck.warnings > 0 ? `注意 ${data.precheck.warnings}` : '无警告'}
            </span>
          </div>
          {data.precheck.items.length > 0 && (
            <details><summary className="muted t-small">查看预检建议（不影响手写）</summary>
            <ul className="col" style={{ gap: 4, marginTop: 8, paddingLeft: 0, listStyle: 'none' }}>
              {data.precheck.items.map((it) => (
                <li key={it.code} className="t-small" style={{ lineHeight: 1.55 }}>
                  <span className="badge plain" style={{ color: LEVEL_META[it.level]?.color ?? 'var(--text-dim)' }}>
                    {LEVEL_META[it.level]?.label ?? it.level}
                  </span>{' '}
                  {it.message}
                  <div className="muted" style={{ fontSize: 11 }}>修复：{it.fixHint}</div>
                </li>
              ))}
            </ul></details>
          )}
          {data.precheck.items.length === 0 && <p className="muted t-small" style={{ marginTop: 6 }}>预检通过：无缺段/占位/歧义/阻断。</p>}
        </>
      )}
    </section>
  )
}
