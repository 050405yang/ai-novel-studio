import { useEffect, useState } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { settleApi, type SettleChapterData, type SettleRunData } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { useActionRun } from '../hooks/useActionRun'
import { AI_KINDS, chapterLabel, kindLabel, running } from './settleView'

type ChapterMap = Map<number, SettleChapterData>
type Runs = Awaited<ReturnType<typeof settleApi.runs>>
const authorReasons = new Set([
  '章节无正文', '候选结构校验失败', '证据引文为空', '证据引文未逐字出现在本章正文中',
  '正文已修改或章节已删除，已停止本章提取，请重新提取', '提取期间资料已修改，本章已停止，请重新提取'
])

function problemText(value: unknown, chapters: ChapterMap, fallback: string): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    const ch = chapters.get(Number(item?.chapterId))
    const why = String(item?.reason ?? '')
    // 失败信息可能来自外部模型，不能把未经筛选的报错和请求内容展示给作者。
    const detail = why === 'interrupted'
      ? '上次提取中断，该项未自动重发。请核对现有候选，重新提取可能产生额外费用。'
      : authorReasons.has(why) ? why : fallback
    return [ch && chapterLabel(ch), item?.kind && kindLabel(item.kind), detail].filter(Boolean).join(' · ')
  })
}

function Progress({ task, chapters }: { task: SettleRunData; chapters: ChapterMap }): React.JSX.Element {
  const { progress: p, status, scope } = task
  const current = running(task) && p.current && typeof p.current === 'object'
    ? p.current as { chapterId: number; kind: string } : null
  const finished = Object.values((p.finishedKinds ?? {}) as Record<string, unknown>)
    .reduce<number>((n, kinds) => n + (Array.isArray(kinds) ? kinds.length : 0), 0)
  const failed = problemText(p.failed, chapters, '该章提取失败，请检查正文后重试')
  const degraded = problemText(p.degraded, chapters, 'AI 未能提取。如有匹配条目，已保留本地结果。')
  const invalid = problemText(p.invalid, chapters, '证据未通过核对，该条未加入候选')
  const issues = [...failed, ...degraded, ...invalid]
  const label = status === 'queued' ? '排队中' : status === 'running' ? '正在提取'
    : status === 'failed' ? '任务失败，请重新选择章节再试' : issues.length ? '已结束，部分内容需核对' : '提取完成'
  const planned = task.total * (Array.isArray(scope.llmKinds) ? scope.llmKinds.length : AI_KINDS.length)
  return (
    <div className="settle-progress" data-testid="settle-progress" data-status={status}>
      <div role="status">
        <strong>{label}</strong> · {task.done}/{task.total} 章
        {scope.llm === true && <> · AI 已处理 {finished}/{planned} 项</>}
        {current && <> · {chapterLabel(chapters.get(current.chapterId))} · {kindLabel(current.kind)}</>}
        <span className="muted"> · 新增 {Number(p.created ?? 0)} 条 · 跳过重复 {Number(p.duplicates ?? 0)} 条</span>
      </div>
      {running(task) && <progress aria-label="章节提取进度" value={task.done} max={task.total || 1} />}
      {!!issues.length && (
        <details>
          <summary>未完成 {failed.length} 章 · AI 未成功 {degraded.length} 项 · 未通过核对 {invalid.length} 条</summary>
          <ul>{issues.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </details>
      )}
    </div>
  )
}

// 任务由服务端持有。恢复页面时定位在途任务，只轮询这项任务，不因客户端离开或超时重新发起提取。
function useSettleRun(novelId: number) {
  const qc = useQueryClient()
  const runs = useQuery({
    queryKey: ['settle-runs', novelId], queryFn: () => settleApi.runs(novelId), refetchOnMount: 'always'
  })
  const list = runs.data?.runs ?? []
  const active = list.find(running)
  const id = active?.id
  const detail = useQuery({
    queryKey: ['settle-run', novelId, id],
    queryFn: () => settleApi.runDetail(novelId, id!),
    enabled: id != null,
    retry: 1,
    refetchInterval: q => q.state.status === 'error' || (q.state.data && !running(q.state.data.run)) ? false : 1000
  })
  const latest = detail.data?.run ?? active ?? list[0]
  useEffect(() => {
    const run = detail.data?.run
    if (!run || run.id !== id || running(run)) return
    qc.setQueryData<Runs>(['settle-runs', novelId], data => data && ({
      ...data, runs: data.runs.map(task => task.id === run.id ? run : task)
    }))
  }, [qc, novelId, id, detail.data])
  // 首次读取列表时任务可能刚好结束，详情不一定被轮询。先取消此前发出的候选读取，
  // 否则首个请求仍在途且没有缓存时，失效刷新会复用旧请求，页面一直显示旧列表。
  const ended = runs.isFetchedAfterMount && latest && !running(latest) ? latest.id : undefined
  useEffect(() => {
    if (ended == null) return
    const filter = { queryKey: ['settle-candidates', novelId] }
    void qc.cancelQueries(filter).then(() => qc.invalidateQueries(filter))
  }, [qc, novelId, ended])
  const remember = async (run: SettleRunData): Promise<void> => {
    await qc.cancelQueries({ queryKey: ['settle-runs', novelId] })
    qc.setQueryData<Runs>(['settle-runs', novelId], data => ({
      ok: true, runs: [run, ...(data?.runs ?? []).filter(r => r.id !== run.id)].slice(0, 20)
    }))
  }
  // 提交后收起面板再立即打开，仍要看见同一本书正在提交，避免重发计费任务。
  const mutationKey = ['settle-submit', novelId]
  const submitting = useIsMutating({ mutationKey }) > 0
  const submit = useMutation({
    mutationKey,
    retry: false,
    networkMode: 'always',
    mutationFn: (body: Parameters<typeof settleApi.run>[1]) => settleApi.run(novelId, body),
    onSuccess: result => remember(result.run),
    onError: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['settle-runs', novelId] }),
        qc.invalidateQueries({ queryKey: ['settle-chapters', novelId] })
      ])
    }
  })
  return { runs, latest, detail, submit, submitting }
}

export function SettleExtract({ novelId, chapters, readySource, onSubmit }: {
  novelId: number
  chapters: ChapterMap
  readySource: boolean
  onSubmit: () => void
}): React.JSX.Element {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settle-settings', novelId], queryFn: () => settleApi.settings(novelId) })
  const { runs, latest, detail, submit, submitting } = useSettleRun(novelId)
  const [error, setError] = useState<string | null>(null)
  const [volume, setVolume] = useState('')
  const [chosen, setSelection] = useState(new Map<number, string | undefined>())
  const [selectionChanged, setSelectionChanged] = useState(false)
  const setChosen = (ids: number[]): void => {
    setSelection(new Map(ids.map(id => [id, chapters.get(id)?.sourceHash])))
    setSelectionChanged(false)
  }
  const [kinds, setKinds] = useState<string[]>([])
  const { busy, run } = useActionRun({ onStart: () => setError(null), onError: setError })
  const list = Array.from(chapters.values())
  const volumes = new Map(list.map(c => [String(c.volumeId ?? 'none'), c.volumeTitle || '未分卷']))
  const filtered = volume && volumes.has(volume) ? list.filter(c => String(c.volumeId ?? 'none') === volume) : list
  const chapterIds = list.filter(c => chosen.has(c.id) && chosen.get(c.id) === c.sourceHash).map(c => c.id)
  const selectedIds = new Set(chapterIds)
  // 已修改的正文、消失后再次出现的章节都需重新勾选。刷新中或读取失败时保留原选择。
  if (readySource && chosen.size !== chapterIds.length) {
    setSelection(new Map(chapterIds.map(id => [id, chosen.get(id)])))
    setSelectionChanged(true)
  }
  if (readySource && volume && !volumes.has(volume)) setVolume('')
  const llmKinds = AI_KINDS.filter(k => kinds.includes(k))
  const estimate = chapterIds.length * llmKinds.length
  const locked = busy !== null || submitting || running(latest) || !readySource
  const visibleIds = new Set(filtered.map(ch => ch.id))
  const hidden = chapterIds.filter(id => !visibleIds.has(id)).length
  const ready = !locked && chapterIds.length > 0 && runs.isSuccess && !runs.isFetching
  const extract = async (): Promise<void> => {
    if (!ready || qc.isMutating({ mutationKey: ['settle-submit', novelId] })) return
    const confirmation = llmKinds.length && list.some(c => c.sourceHash != null) ? {
      sources: Object.fromEntries(chapterIds.map(id => [id, chosen.get(id) ?? ''])),
      llmKinds, requests: estimate
    } : undefined
    const body = llmKinds.length
      ? { chapterIds, llm: true as const, llmKinds, ...(confirmation && { confirmation }) }
      : { chapterIds }
    await submit.mutateAsync(body)
    setKinds([])
    onSubmit()
  }
  const toggleAuto = async (): Promise<void> => {
    if (!settings.data) return
    const next = await settleApi.saveSettings(novelId, !settings.data.autoSettle)
    qc.setQueryData(['settle-settings', novelId], next)
  }

  return (
    <div className="settle-stack">
      <div className="settle-row">
        <strong>选择已写章节</strong>
        {volumes.size > 1 && (
          <select aria-label="按分卷查看章节" value={volumes.has(volume) ? volume : ''} disabled={locked} onChange={e => setVolume(e.target.value)}>
            <option value="">全部分卷</option>
            {Array.from(volumes, ([key, name]) => <option value={key} key={key}>{name}</option>)}
          </select>
        )}
        <button className="sm" disabled={locked || !filtered.length}
          onClick={() => setChosen([...new Set([...chapterIds, ...visibleIds])])}>选中当前列表</button>
        <button className="sm" disabled={locked || !chapterIds.length} onClick={() => setChosen([])}>清空选择</button>
        <span className="muted">已选 {chapterIds.length} 章{hidden > 0 && '（含其他分卷 ' + hidden + ' 章）'}</span>
        {hidden > 0 && (
          <button className="sm" disabled={locked}
            onClick={() => setChosen(chapterIds.filter(id => visibleIds.has(id)))}>仅保留当前分卷</button>
        )}
      </div>
      {selectionChanged && <span role="status">部分已选章节有改动或已移除，请核对后重新勾选。</span>}
      {list.length > 0 && (
        <div className="settle-chapters">
          {filtered.map(c => (
            <label className="settle-choice" key={c.id}>
              <input type="checkbox" data-testid={'settle-chapter-' + c.id} disabled={locked} checked={selectedIds.has(c.id)}
                onChange={e => setChosen(e.target.checked ? [...chapterIds, c.id] : chapterIds.filter(id => id !== c.id))} />
              {chapterLabel(c)}
            </label>
          ))}
        </div>
      )}
      <div>
        <strong>选择 AI 提取类别</strong> <span className="muted">可选。未勾选的类别由本地规则提取。</span>
      </div>
      <div className="settle-row">
        {AI_KINDS.map(kind => (
          <label className="settle-choice" key={kind}>
            <input type="checkbox" data-testid={'settle-llm-' + kind} disabled={locked} checked={kinds.includes(kind)}
              onChange={e => setKinds(e.target.checked ? [...kinds, kind] : kinds.filter(k => k !== kind))} />
            {kindLabel(kind)}
          </label>
        ))}
      </div>
      <div data-testid="settle-estimate" className={llmKinds.length ? 'settle-cost' : 'muted'}>
        {llmKinds.length > 0 && <>{chapterIds.length} 章 × {llmKinds.length} 类，</>}
        预计调用 AI <strong>{estimate}</strong> 次。
        {llmKinds.length
          ? '按每章每类一次成功估算。所选章节将发给已配置的模型。解析失败后重试、网络重试或切换备用模型可能增加请求次数和额外费用。'
          : '正文留在本机。'}
      </div>
      <div className="settle-row">
        <button className="primary" data-testid="settle-run" disabled={!ready} onClick={() => void run('extract', extract)}>
          {busy === 'extract' || submitting ? '正在提交…' : running(latest) ? '提取中…' : llmKinds.length ? '开始提取（含 AI）' : '开始本地提取'}
        </button>
        <button className="sm" disabled={!!busy || !settings.data} aria-pressed={settings.data?.autoSettle}
          onClick={() => void run('auto', toggleAuto)}>
          自动沉淀 · {settings.data ? settings.data.autoSettle ? '开' : '关' : '读取中'}
        </button>
        <span className="muted">自动沉淀只生成本地候选，需你采纳后才写入资料。</span>
      </div>
      {error && <ErrorMsg error={error} />}
      {Number(submit.data?.blockingCount) > 0 && submit.data?.run.id === latest?.id && (
        <div role="status" className="settle-cost">审读中还有 {submit.data?.blockingCount} 条阻断项，建议先核对，再采纳候选。</div>
      )}
      {settings.isError && <ErrorMsg error="自动沉淀设置读取失败" onRetry={() => void settings.refetch()} />}
      {runs.isError && <ErrorMsg error="无法确认最近任务，刷新后再提取" onRetry={() => void runs.refetch()} />}
      {detail.isError && <ErrorMsg error="暂时无法读取进度。任务可能仍在执行，请勿重复提取。" onRetry={() => void detail.refetch()} />}
      {latest && <Progress task={latest} chapters={chapters} />}
    </div>
  )
}
