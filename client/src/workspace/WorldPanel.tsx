import { useState } from 'react'
import { ErrorMsg } from '../components/ErrorMsg'
import { useQueryClient } from '@tanstack/react-query'
import { novelApi } from '../api'
import { WorldBookPanel } from './WorldBookPanel'

// 战役一（D167）：世界观设计面——结构化世界书条目/事实（不再使用 JSON 文本域）
export function WorldPanel({ novelId }: { novelId: number; onDirtyChange?: (dirty: boolean) => void }): React.JSX.Element {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [genGuidance, setGenGuidance] = useState('')

  const generate = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await novelApi.worldGenerate(novelId, genGuidance.trim() || undefined)
      setGenGuidance('')
      await queryClient.invalidateQueries({ queryKey: ['worldbook', novelId] })
      await queryClient.invalidateQueries({ queryKey: ['novel', novelId] })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="col">
      {error && <ErrorMsg error={error} />}
      <div className="panel">
        <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <h2>世界观 · 世界书</h2>
          <div className="row" style={{ gap: 6 }}>
            <input
              style={{ width: 240 }}
              placeholder="可选：生成要求（如：蒸汽朋克、三足鼎立势力）"
              value={genGuidance}
              onChange={(e) => setGenGuidance(e.target.value)}
            />
            <button className="primary" disabled={busy} onClick={() => void generate()}>
              {busy ? '生成中（3 步）…' : 'AI 生成世界观'}
            </button>
          </div>
        </div>
        <p className="muted t-small" style={{ marginTop: 6 }}>
          世界书以「条目 + 逐章事实」管理：可直接新增/编辑条目与别名，事实记录该设定在哪些章被证实。
        </p>
      </div>
      <WorldBookPanel novelId={novelId} />
    </div>
  )
}
