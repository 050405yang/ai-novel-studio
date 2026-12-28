import { useState } from 'react'
import { useConfirm } from '../../components/useConfirm'

interface Props {
  chapterId: number
  readContent: () => string
  busy: boolean
  refreshing: boolean
  failed: boolean
  streaming: boolean
  onRetry: () => void
  onCancel: () => void
  onConfirmLeave: (text: string) => void
}

export function MissingChapterNotice(p: Props): React.JSX.Element {
  const [copy, setCopy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [copying, setCopying] = useState(false)
  const [confirm, dialog] = useConfirm()

  function download() {
    const text = p.readContent()
    let url: string | undefined
    try {
      url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `章节草稿-${p.chapterId}.txt`
      anchor.click()
      setCopy(text)
      setError('')
    } catch {
      setCopy(null)
      setError('无法开始下载，可复制正文到本地文件另存。')
    } finally {
      if (url) {
        window.setTimeout(URL.revokeObjectURL.bind(URL, url), 1000)
      }
    }
  }

  async function copyText() {
    const text = p.readContent()
    setCopying(true)
    try {
      await navigator.clipboard.writeText(text)
      setCopy(text)
      setError('正文已复制，请粘贴到本地文件并保存。')
    } catch {
      setCopy(null)
      setError('复制失败，请选中下方正文并复制到本地文件。')
    } finally {
      setCopying(false)
    }
  }

  return <div className="chapter-toolbar">
    <div className="chapter-toolbar-title" role="alert">
      <strong>当前章节已不在列表中</strong>
      <div className="chapter-toolbar-meta">
        {p.failed && '列表刷新失败。'}正文保留在此页。请重试列表，或下载草稿副本并核对内容。
        {error}
      </div>
    </div>
    <div className="chapter-toolbar-actions">
      {p.streaming && <button onClick={p.onCancel}>停止生成</button>}
      <button disabled={p.refreshing} onClick={p.onRetry}>{p.refreshing ? '正在重试…' : '重新加载章节列表'}</button>
      <button className="primary" disabled={copying} onClick={download}>下载草稿副本</button>
      {error && <button disabled={copying} onClick={() => void copyText()}>复制正文</button>}
      {copy !== null && <button disabled={p.busy || copying} onClick={() => confirm({
        title: '确认已另存草稿副本？',
        message: '请打开另存的文件，确认与你要保留的正文完全一致。离开后，此页的未保存草稿将被清除。',
        confirmText: '已核对副本，离开本章', danger: true,
        action: () => p.onConfirmLeave(copy)
      })}>已另存，离开本章</button>}
    </div>
    {dialog}
  </div>
}
