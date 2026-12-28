import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { novelApi, styleApi, settleApi } from '../../api'
import { useToast } from '../../components/toastGlobal'
import { ErrorMsg } from '../../components/ErrorMsg'

// 战役二（D168）：章节页「规则」= 写作红线（创作约束 must/should）与写法规则（style_asset）两个概念分开
export function ResourceRules({ novelId }: { novelId: number }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [redText, setRedText] = useState('')
  const [redLevel, setRedLevel] = useState<'must' | 'should'>('must')
  const [ruleName, setRuleName] = useState('')
  const [ruleDesc, setRuleDesc] = useState('')

  const detail = useQuery({ queryKey: ['novel', novelId], queryFn: () => novelApi.detail(novelId), enabled: true })
  const styles = useQuery({ queryKey: ['style', novelId], queryFn: () => styleApi.list(novelId), enabled: true })
  const constraints = detail.data?.novel.constraints ?? []

  const inval = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['novel', novelId] })
    void queryClient.invalidateQueries({ queryKey: ['style', novelId] })
  }

  const saveConstraints = async (next: Array<Record<string, unknown>>): Promise<void> => {
    setBusy(true); setError(null)
    try {
      await novelApi.patch(novelId, { constraints: next })
      toast('ok', '写作红线已更新')
      inval()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const addRedline = async (): Promise<void> => {
    if (!redText.trim() || busy) return
    const next = [
      ...constraints.map((c) => ({ id: c.id, text: c.text, level: c.level, enabled: c.enabled, createdAt: c.createdAt, keyword: c.keyword, replaceWith: c.replaceWith })),
      { id: `c${Date.now()}`, text: redText.trim(), level: redLevel, enabled: true, createdAt: new Date().toISOString() }
    ]
    await saveConstraints(next)
    setRedText('')
  }
  const addStyleRule = async (): Promise<void> => {
    if (!ruleName.trim() || !ruleDesc.trim() || busy) return
    setBusy(true); setError(null)
    try {
      await settleApi.manualStyleRule(novelId, { name: ruleName.trim(), featureName: ruleName.trim(), featureDescription: ruleDesc.trim() })
      toast('ok', '写法规则已新增（生成时注入）')
      setRuleName(''); setRuleDesc('')
      await queryClient.invalidateQueries({ queryKey: ['style', novelId] })
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }

  return (
    <div className="col" style={{ gap: 8 }}>
      {error && <ErrorMsg error={error} />}
      <div>
        <div className="t-small" style={{ fontWeight: 600, marginBottom: 4 }}>写作红线（硬约束/禁区，写前注入 + 校验）</div>
        {constraints.length === 0 && <p className="muted t-small">还没有写作红线。</p>}
        {constraints.map((c) => (
          <div key={c.id} className="row justify-between t-small" style={{ background: 'var(--bg-card)', padding: '3px 6px', borderRadius: 6, marginBottom: 3 }}>
            <span><span className="badge plain">{c.level === 'must' ? '硬性' : '偏好'}</span> {c.text}</span>
            <button className="sm" disabled={busy} onClick={() => void saveConstraints(constraints.filter((x) => x.id !== c.id).map((x) => ({ id: x.id, text: x.text, level: x.level, enabled: x.enabled, createdAt: x.createdAt, keyword: x.keyword, replaceWith: x.replaceWith })))}>删除</button>
          </div>
        ))}
        <div className="row" style={{ gap: 4, marginTop: 4 }}>
          <input className="flex-1" placeholder="如：主角不能暴露身份" value={redText} onChange={(e) => setRedText(e.target.value)} />
          <select value={redLevel} onChange={(e) => setRedLevel(e.target.value as 'must' | 'should')} aria-label="红线级别">
            <option value="must">硬性</option><option value="should">偏好</option>
          </select>
          <button className="sm primary" disabled={busy || !redText.trim()} onClick={() => void addRedline()}>添加红线</button>
        </div>
      </div>
      <div>
        <div className="t-small" style={{ fontWeight: 600, marginBottom: 4 }}>写法规则（style_asset：文风/句法/口吻）</div>
        {(styles.data?.assets ?? []).length === 0 && <p className="muted t-small">还没有写法规则。</p>}
        {(styles.data?.assets ?? []).map((a) => (
          <div key={a.id} className="t-small" style={{ background: 'var(--bg-card)', padding: '3px 6px', borderRadius: 6, marginBottom: 3 }}>
            <strong>{a.name}</strong>
            <div className="muted">{a.features.map((f) => String(f.name ?? '')).filter(Boolean).join('、') || '（无特征项）'}</div>
          </div>
        ))}
        <div className="row" style={{ gap: 4, marginTop: 4 }}>
          <input placeholder="规则名" value={ruleName} onChange={(e) => setRuleName(e.target.value)} style={{ width: 100 }} />
          <input className="flex-1" placeholder="写法要求（如：多用短句，少形容词）" value={ruleDesc} onChange={(e) => setRuleDesc(e.target.value)} />
          <button className="sm primary" disabled={busy || !ruleName.trim() || !ruleDesc.trim()} onClick={() => void addStyleRule()}>添加写法规则</button>
        </div>
      </div>
    </div>
  )
}
