// 信息可见性知识层面板：写前知识包（信息边界）+ 冲突/审计 + 规则/认知行编辑
import { useState } from 'react'
import { novelApi } from '../api'

interface KnowledgeData {
  chapter: number
  rules: Array<Record<string, unknown>>
  groups: Record<string, string[]>
  problems: Array<{ code: string; row: number; message: string }>
  cognition: number
  derived: { rows: Array<{ character: string; info: string; scope: string; verdict: string; state: string }>; conflicts: Array<{ message?: string }> }
  audit: { ok: boolean; issues: Array<{ code: string; severity: string; message: string }> }
  pack: { lines: string[]; text: string; restricted: number }
  scan: { ok: boolean; hits: Array<{ info: string; term: string; snippet: string; mustNotKnow: string[] }> }
}

export function KnowledgePanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<KnowledgeData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [rulesText, setRulesText] = useState('')
  const [cogText, setCogText] = useState('')

  const load = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const r = await novelApi.knowledgeReport(novelId)
      setData(r)
      setRulesText(JSON.stringify({ groups: r.groups, rules: r.rules }, null, 2))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const saveRules = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    setMsg(null)
    try {
      const parsed = JSON.parse(rulesText || '{}') as { groups?: Record<string, string[]>; rules?: Array<Record<string, unknown>> }
      const res = await novelApi.knowledgeSaveRules(novelId, { groups: parsed.groups ?? {}, rules: parsed.rules ?? [] })
      setMsg(`已保存规则 ${res.rules} 条（群组 ${res.groups} 个）`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const addCognition = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    setMsg(null)
    try {
      const parsed = JSON.parse(cogText || '[]') as unknown
      const items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
      if (items.length === 0) throw new Error('认知行 JSON 需为非空数组')
      const res = await novelApi.knowledgeAddCognition(novelId, items)
      setMsg(`已追加认知行 ${res.added} 条`)
      setCogText('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <strong className="t-small">信息边界（知识层：谁知道什么）</strong>
        <button className="btn" disabled={busy || novelId <= 0} onClick={() => void load()}>
          {busy ? '加载中…' : data ? '刷新知识层' : '加载知识层'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        规则声明「谁可以知道」（档位/受众/揭底章），认知行记「实际谁知道」；写正文时按本章出场角色自动注入【信息边界】防泄底，冲突与逾期只点名不拦写。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {msg && <p className="t-small" style={{ color: 'var(--ok)', marginTop: 6 }}>{msg}</p>}
      {!data && <p className="muted t-small">点击「加载知识层」查看当前书的信息边界（无受限规则时不算泄底风险）。</p>}
      {data && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <div className="row gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge">第 {data.chapter} 章</span>
            <span className="muted t-small">受限规则 {data.pack.restricted} 条 / 共 {data.rules.length} 条 · 认知行 {data.cognition} 条</span>
            {data.audit.ok ? <span className="badge" style={{ color: 'var(--ok)' }}>审计通过</span> : <span className="badge" style={{ color: 'var(--warn)' }}>审计 {data.audit.issues.length} 项</span>}
          </div>
          {data.pack.text && (
            <div className="panel" style={{ padding: 8, background: 'var(--bg-panel)' }}>
              <strong className="t-small">本章信息边界</strong>
              <pre className="t-small" style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', maxHeight: 200, overflow: 'auto' }}>{data.pack.text}</pre>
            </div>
          )}
          {data.audit.issues.length > 0 && (
            <div className="col" style={{ gap: 3 }}>
              {data.audit.issues.slice(0, 12).map((i, idx) => (
                <div key={idx} className="t-small">
                  <span className="badge" style={{ color: i.severity === 'warn' ? 'var(--warn)' : 'var(--accent-bright)' }}>{i.code}</span> {i.message}
                </div>
              ))}
            </div>
          )}
          {data.scan.hits.length > 0 && (
            <div className="col" style={{ gap: 3 }}>
              <strong className="t-small">正文命中（疑似提前泄露）</strong>
              {data.scan.hits.slice(0, 6).map((h, idx) => (
                <div key={idx} className="t-small">「{h.term}」×{h.mustNotKnow.length ? ` 受众外：${h.mustNotKnow.join('、')}` : ''} — {h.snippet}</div>
              ))}
            </div>
          )}
          <details className="panel" style={{ padding: 8 }}>
            <summary className="t-small" style={{ cursor: 'pointer' }}>编辑可见性规则（JSON）</summary>
            <textarea
              className="sm"
              style={{ width: '100%', minHeight: 110, fontSize: 11, marginTop: 6, fontFamily: 'monospace' }}
              value={rulesText}
              onChange={(e) => setRulesText(e.target.value)}
              aria-label="可见性规则JSON"
            />
            <button className="sm" style={{ marginTop: 4 }} disabled={busy} onClick={() => void saveRules()}>
              保存规则
            </button>
          </details>
          <details className="panel" style={{ padding: 8 }}>
            <summary className="t-small" style={{ cursor: 'pointer' }}>追加认知行（JSON 数组）</summary>
            <textarea
              className="sm"
              style={{ width: '100%', minHeight: 80, fontSize: 11, marginTop: 6, fontFamily: 'monospace' }}
              placeholder='[{"subject":"苏晚","info":"圣女是魔教卧底","verb":"knows","chapter":5}]'
              value={cogText}
              onChange={(e) => setCogText(e.target.value)}
              aria-label="认知行JSON"
            />
            <button className="sm" style={{ marginTop: 4 }} disabled={busy} onClick={() => void addCognition()}>
              追加认知行
            </button>
          </details>
        </div>
      )}
    </div>
  )
}
