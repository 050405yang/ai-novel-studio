import { useRef, useState } from 'react'
import { useState as useToggle } from 'react'
import type { ChapterSummary } from '../types'
import { ChapterOutlineEditor } from './ChapterOutlineEditor'

const STATUS_LABEL: Record<string, string> = {
  planned: '已规划', refined: '已细化', generating: '生成中', written: '已写正文', reviewed: '已审核', failed: '失败', done: '完成'
}

export function ChapterRow({
  novelId,
  chapter,
  busy,
  onRefine,
  onPatch
}: {
  novelId: number
  chapter: ChapterSummary
  busy: boolean
  onRefine: () => void
  onPatch: (patch: Record<string, unknown>) => void
}): React.JSX.Element {
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(chapter.title)
  const [showOutline, setShowOutline] = useToggle(false)
  const titleSubmittedRef = useRef(false)
  return (
    <div style={{ background: 'var(--bg-card)', borderRadius: 6 }}>
      <div className="row" style={{ justifyContent: 'space-between', padding: '6px 10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1 }}>
          <span className="badge">{STATUS_LABEL[chapter.status] ?? chapter.status}</span>
          {editingTitle ? (
            <input
              style={{ width: 220 }}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (titleSubmittedRef.current) { titleSubmittedRef.current = false; return }
                onPatch({ title: titleDraft })
                setEditingTitle(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  titleSubmittedRef.current = true
                  e.currentTarget.blur()
                  onPatch({ title: titleDraft })
                  setEditingTitle(false)
                }
              }}
            />
          ) : (
            <strong style={{ cursor: 'pointer' }} onClick={() => { setTitleDraft(chapter.title); setEditingTitle(true) }} title="点击改名">
              {chapter.title || `（第 ${chapter.id} 章，点击命名）`}
            </strong>
          )}
          {chapter.volumeTitle && <span className="muted t-small">{chapter.volumeTitle}</span>}
          {chapter.beatTitle && <span className="muted t-small">{chapter.beatTitle}</span>}
          {chapter.wordCount > 0 && <span className="muted t-small">{chapter.wordCount} 字</span>}
        </div>
        <div className="row" style={{ gap: 4 }}>
          <button className="sm" onClick={() => setShowOutline((v) => !v)}>{showOutline ? '收起细纲' : '细纲'}</button>
          <button disabled={busy} onClick={onRefine} title="AI 细化本章任务单">{busy ? '细化中…' : '细化'}</button>
        </div>
      </div>
      {showOutline && <div style={{ padding: '0 10px 10px' }}><ChapterOutlineEditor novelId={novelId} chapterId={chapter.id} title={chapter.title} /></div>}
    </div>
  )
}
