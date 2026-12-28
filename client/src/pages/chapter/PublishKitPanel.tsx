// 战役五（D174）：发布资料与平台适配面板（选平台 → 生成建议 → 字段编辑/采纳 → 检查 → 一键修复 → 再检）
// 布局红线：挂在章节页已有「检查」页签内，不新占 main 槽；工作台与 AI 对话仍同时可用。
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { publishApi, type PublishKitData } from '../../api'
import type { PublishCheckData } from '../../types'
import { useToast } from '../../components/toastGlobal'

const STATUS_LABEL: Record<string, string> = { suggested: '建议', confirmed: '已确认', needs_verify: '待核实', blank: '未填写' }
const LEVEL_LABEL: Record<string, string> = { fail: '失败', warn: '提醒', pass: '通过' }
const LEVEL_COLOR: Record<string, string> = { fail: 'var(--danger)', warn: 'var(--warn)', pass: 'var(--ok)' }
const FIELD_LABEL: Record<string, string> = {
  book_title: '书名', alt_titles: '备选书名', logline: '一句话卖点', blurb: '简介', tags: '标签',
  protagonist_name: '主角名', platform: '目标平台', pitch: '一句话推介', platform_fit: '平台适配说明', chapter: '正文'
}

function draftOf(kit: PublishKitData): Record<string, string> {
  return Object.fromEntries(kit.fields.map((f) => [f.key, f.value]))
}

export function PublishKitPanel({ novelId }: { novelId: number }): React.JSX.Element | null {
  const qc = useQueryClient()
  const { toast } = useToast()
  const q = useQuery({ queryKey: ['publish-kit', novelId], queryFn: () => publishApi.kit(novelId), enabled: novelId > 0 })
  const [open, setOpen] = useState(true)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [check, setCheck] = useState<PublishCheckData | null>(null)
  const kit = q.data

  useEffect(() => {
    if (kit) setDraft(draftOf(kit))
  }, [kit])

  if (novelId <= 0) return null
  const platform = draft.platform || kit?.platform || 'generic'
  const platformInfo = kit?.platforms.find((p) => p.key === platform)
  const refresh = async (): Promise<void> => { await qc.invalidateQueries({ queryKey: ['publish-kit', novelId] }) }
  const run = async (key: string, fn: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(key); setError(null); setMsg(null)
    try { await fn() } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(null) }
  }

  const changePlatform = (value: string): void => {
    setDraft((d) => ({ ...d, platform: value }))
    void run('platform', async () => {
      const r = await publishApi.save(novelId, { platform: value })
      setDraft(draftOf(r.kit))
      await refresh()
      setCheck(null)
      setMsg(`目标平台已切换为「${r.kit.profile.name}」（规则为参考值，发布前请按平台后台核对）`)
    })
  }
  const generate = (): void => void run('generate', async () => {
    const r = await publishApi.generate(novelId, platform)
    setDraft(draftOf(r.kit))
    await refresh()
    setMsg(r.generated.message)
    toast(r.generated.degraded ? 'info' : 'ok', r.generated.message)
  })
  const saveFields = (): void => void run('save', async () => {
    const fields = (kit?.fields ?? []).filter((f) => f.key !== 'platform').map((f) => {
      const value = draft[f.key] ?? ''
      const status = f.status === 'blank' ? (value.trim() ? 'suggested' : 'blank') : f.status
      return { key: f.key, value, status, source: 'author' }
    })
    const r = await publishApi.save(novelId, { fields })
    setDraft(draftOf(r.kit))
    await refresh()
    setMsg('发布资料已保存（建议字段需点「采纳」才标为已确认）')
  })
  const adopt = (key: string): void => void run(`adopt-${key}`, async () => {
    await publishApi.save(novelId, { fields: [{ key, value: draft[key] ?? '', source: 'author' }] })
    await publishApi.adopt(novelId, key, 'author')
    await refresh()
    setMsg(`已采纳「${FIELD_LABEL[key] ?? key}」为已确认`)
  })
  const runCheck = async (): Promise<PublishCheckData> => {
    const c = await publishApi.check(novelId, { platform })
    setCheck(c)
    return c
  }
  const checkNow = (): void => void run('check', async () => {
    const c = await runCheck()
    setMsg(`检查完成：失败 ${c.summary.fail} / 提醒 ${c.summary.warn} / 通过 ${c.summary.pass}`)
  })
  const fixNow = (): void => void run('fix', async () => {
    const r = await publishApi.polish(novelId, { platform })
    const c = await runCheck()
    await refresh()
    const applied = r.perChapter.filter((x) => x.applied).length
    setMsg(`平台格式修复：改动 ${r.changes.length} 处，写入 ${applied} 章；复查剩余失败 ${c.summary.fail} / 提醒 ${c.summary.warn}。${r.remaining.some((x) => x.field !== 'chapter') ? '字段类问题请修改上方发布资料后保存。' : ''}`)
    toast('ok', '平台格式修复已执行并复查')
  })

  const sorted = check ? [...check.results].sort((a, b) => (a.level === b.level ? 0 : a.level === 'fail' ? -1 : b.level === 'fail' ? 1 : a.level === 'warn' ? -1 : 1)) : []

  return (
    <section className="panel" data-testid="publish-panel" style={{ marginTop: 10, background: 'var(--bg-card)' }}>
      <div className="row justify-between">
        <strong>发布资料与平台适配</strong>
        <button className="sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '展开发布资料'}</button>
      </div>
      {open && (
        <div style={{ marginTop: 8 }} className="col">
          <p className="muted t-small" data-testid="publish-rule-notice" style={{ margin: 0 }}>
            规则说明：{kit?.ruleNotice ?? '参考规则，正式发布前请按平台后台最新要求核对'}（所有平台规则均标注为参考值，不作权威承诺）
          </p>
          {q.isError && <p className="t-small" style={{ color: 'var(--danger)' }}>加载发布资料失败：{String(q.error)}</p>}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
            <label className="t-small" htmlFor="publish-platform-select">目标平台</label>
            <select
              id="publish-platform-select" data-testid="publish-platform-select"
              value={platform} disabled={busy !== null || !kit}
              onChange={(e) => changePlatform(e.target.value)}
              style={{ minWidth: 170 }}
            >
              {(kit?.platforms ?? []).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            </select>
            {platformInfo && (
              <span className="muted t-small" data-testid="publish-platform-meta">
                章长档位 {platformInfo.chapterWords[0]}–{platformInfo.chapterWords[1]} 字 · 参考规则
              </span>
            )}
          </div>
          {platformInfo && <p className="muted t-small" style={{ margin: '2px 0 0' }}>{platformInfo.note}</p>}
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            <button className="sm primary" data-testid="publish-generate" disabled={busy !== null || !kit} onClick={generate}>{busy === 'generate' ? '生成中…' : '生成发布资料建议'}</button>
            <button className="sm" data-testid="publish-save" disabled={busy !== null || !kit} onClick={saveFields}>{busy === 'save' ? '保存中…' : '保存发布资料'}</button>
            <button className="sm" data-testid="publish-check-btn" disabled={busy !== null || !kit} onClick={checkNow}>{busy === 'check' ? '检查中…' : '检查发布格式'}</button>
            <button className="sm" data-testid="publish-fix-btn" disabled={busy !== null || !kit} onClick={fixNow}>{busy === 'fix' ? '修复中…' : '一键修复平台格式'}</button>
          </div>
          {error && <p className="t-small" style={{ color: 'var(--danger)', margin: '4px 0 0' }}>失败：{error}</p>}
          {msg && <p className="t-small" style={{ color: 'var(--ok)', margin: '4px 0 0' }}>{msg}</p>}
          <div className="col" style={{ gap: 8, marginTop: 8 }}>
            {(kit?.fields ?? []).filter((f) => f.key !== 'platform').map((f) => (
              <div key={f.key} className="col" style={{ gap: 2 }}>
                <div className="row justify-between" style={{ alignItems: 'center' }}>
                  <label className="t-small" htmlFor={`publish-${f.key}`}>
                    {f.label}{' '}
                    <span className="badge plain" data-testid={`publish-status-${f.key}`}>{STATUS_LABEL[f.status] ?? f.status}</span>
                  </label>
                  <button
                    className="sm" data-testid={`publish-adopt-${f.key}`}
                    disabled={busy !== null || !(draft[f.key] ?? '').trim() || f.status === 'confirmed'}
                    onClick={() => adopt(f.key)}
                  >{f.status === 'confirmed' ? '已确认' : '采纳'}</button>
                </div>
                {f.kind === 'textarea' || f.kind === 'lines' ? (
                  <textarea
                    id={`publish-${f.key}`} data-testid={`publish-field-${f.key}`} rows={f.kind === 'lines' ? 2 : 3}
                    value={draft[f.key] ?? ''} disabled={busy !== null}
                    onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                  />
                ) : (
                  <input
                    id={`publish-${f.key}`} data-testid={`publish-field-${f.key}`}
                    value={draft[f.key] ?? ''} disabled={busy !== null}
                    onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                  />
                )}
                <span className="muted t-small">{f.hint}</span>
              </div>
            ))}
          </div>
          {check && (
            <div data-testid="publish-check-list" style={{ marginTop: 10 }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <strong className="t-small">检查结果</strong>
                <span className="badge" style={{ color: 'var(--danger)' }}>失败 {check.summary.fail}</span>
                <span className="badge" style={{ color: 'var(--warn)' }}>提醒 {check.summary.warn}</span>
                <span className="badge" style={{ color: 'var(--ok)' }}>通过 {check.summary.pass}</span>
              </div>
              <div className="col" style={{ gap: 4, marginTop: 6 }}>
                {sorted.filter((r) => r.level !== 'pass').map((r, i) => (
                  <div key={i} className="t-small" data-level={r.level}>
                    <span className="badge plain" style={{ color: LEVEL_COLOR[r.level] }}>{LEVEL_LABEL[r.level]}</span>{' '}
                    {FIELD_LABEL[r.field] ?? r.field}：{r.message}
                  </div>
                ))}
                {sorted.filter((r) => r.level !== 'pass').length === 0 && (
                  <p className="t-small" style={{ color: 'var(--ok)', margin: 0 }}>没有失败或提醒项，发布格式检查通过。</p>
                )}
                {sorted.filter((r) => r.level === 'pass').slice(0, 8).map((r, i) => (
                  <div key={`p${i}`} className="muted t-small">
                    <span className="badge plain" style={{ color: 'var(--ok)' }}>通过</span> {FIELD_LABEL[r.field] ?? r.field}：{r.message}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
