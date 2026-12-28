import { useState } from 'react'
import { Search } from 'lucide-react'
import { campaign4Api } from '../api'
import { PageHeader } from '../components/ui'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'

interface Mech {
  id: number; title: string; observation: string; explanation: string; expectation: string
  choicesConsequences: string; conditions: string; failures: string; questions: string; noCopy: string | number
  evidenceQuote: string; evidenceOffset: number; batchIndex?: number
}

export function ReferencePage(): React.JSX.Element {
  const { toast } = useToast()
  const [filename, setFilename] = useState('参考书.txt')
  const [text, setText] = useState('')
  const [pre, setPre] = useState<{ title: string; totalChars: number; chapters: Array<{ index: number; title: string; chars: number }>; warnings: string[] } | null>(null)
  const [fromChapter, setFromChapter] = useState(1)
  const [toChapter, setToChapter] = useState(1)
  const [batchSize, setBatchSize] = useState(8000)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ bookId: number; totalChars: number; selectedChars: number; okChars: number; coverage: number; batches: Array<{ index: number; status: string; failedReason?: string; chars: number; chapterFrom: number; chapterTo: number }>; mechanisms: Mech[] } | null>(null)

  const readFile = (file: File): void => {
    const reader = new FileReader()
    reader.onload = () => { setFilename(file.name); setText(String(reader.result ?? '')) }
    reader.onerror = () => setError('文件读取失败')
    reader.readAsText(file, 'utf-8')
  }
  const precheck = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true); setError(null); setResult(null)
    try {
      const r = await campaign4Api.referencePrecheck(filename, text)
      setPre(r)
      setFromChapter(1)
      setToChapter(r.chapters.length)
      toast('ok', `预检完成：${r.chapters.length} 章 · ${r.totalChars} 字符`)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const analyze = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true); setError(null)
    try {
      const r = await campaign4Api.referenceAnalyze({ filename, text, fromChapter, toChapter, batchSize })
      setResult(r as unknown as typeof result)
      toast('ok', `拆书完成：覆盖度 ${(r.coverage * 100).toFixed(1)}% · 机制卡 ${r.mechanisms.length} 张`)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const retry = async (): Promise<void> => {
    if (!result || busy) return
    setBusy(true); setError(null)
    try {
      const r = await campaign4Api.referenceRetry(result.bookId, text)
      const book = await campaign4Api.referenceBook(result.bookId)
      const meta = book.book as unknown as { batches?: typeof result.batches; coverage?: { totalChars: number; selectedChars: number; okChars: number; ratio: number } }
      setResult({
        ...result, coverage: r.coverage, okChars: meta.coverage?.okChars ?? result.okChars,
        batches: meta.batches ?? result.batches, mechanisms: book.mechanisms as unknown as Mech[]
      })
      toast('ok', `重试 ${r.retried} 批：成功 ${r.succeeded} · 失败 ${r.failed} · 覆盖度 ${(r.coverage * 100).toFixed(1)}%`)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const saveInspiration = async (m: Mech): Promise<void> => {
    try { await campaign4Api.mechanismToInspiration(m.id); toast('ok', `机制卡「${m.title}」已存入灵感池`) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }
  const saveCard = async (m: Mech): Promise<void> => {
    try { await campaign4Api.mechanismToCraftCard(m.id); toast('ok', `机制卡「${m.title}」已存入知识卡库`) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }

  return (
    <div className="library-page">
      <PageHeader icon={Search} eyebrow="Reference Analysis" title="参考书拆书" description="上传 TXT → 预检章节/字数/编码 → 选范围分批 → 产出观察/假设/机制卡（9 字段 + noCopy + 证据偏移校验）；失败批不计覆盖可重试。" />
      {error && <ErrorMsg error={error} />}
      <div className="panel mb-4">
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="file" accept=".txt,.md" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f) }} />
          <input placeholder="文件名" value={filename} onChange={(e) => setFilename(e.target.value)} style={{ width: 180 }} />
          <button className="sm primary" disabled={busy || !text.trim()} onClick={() => void precheck()}>{busy ? '处理中…' : '预检'}</button>
          <span className="muted t-small">或直接粘贴到下方</span>
        </div>
        <textarea placeholder="粘贴参考书正文（建议带「第X章」标题）" value={text} onChange={(e) => setText(e.target.value)} style={{ width: '100%', minHeight: 110, marginTop: 8 }} />
        {pre && (
          <div className="panel" style={{ marginTop: 8, background: 'var(--bg-card)' }}>
            <div className="t-small"><strong>{pre.title}</strong> · {pre.totalChars} 字符 · {pre.chapters.length} 章</div>
            {pre.warnings.map((w, i) => <div key={i} className="t-small" style={{ color: 'var(--warn)' }}>⚠ {w}</div>)}
            <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <label className="t-small">起始章 <input type="number" min={1} max={pre.chapters.length} value={fromChapter} onChange={(e) => setFromChapter(Number(e.target.value))} style={{ width: 70 }} /></label>
              <label className="t-small">结束章 <input type="number" min={1} max={pre.chapters.length} value={toChapter} onChange={(e) => setToChapter(Number(e.target.value))} style={{ width: 70 }} /></label>
              <label className="t-small">每批字数 <input type="number" min={2000} max={40000} step={1000} value={batchSize} onChange={(e) => setBatchSize(Number(e.target.value))} style={{ width: 90 }} /></label>
              <button className="primary sm" disabled={busy} onClick={() => void analyze()}>{busy ? '分析中…' : '开始证据化拆书'}</button>
            </div>
          </div>
        )}
      </div>

      {result && (
        <div className="panel">
          <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div>
              <strong>拆书结果 #{result.bookId}</strong>
              <span className="badge ml-2">覆盖度 {(result.coverage * 100).toFixed(1)}%</span>
              <span className="muted t-small ml-2">成功批 {result.batches.filter((b) => b.status === 'ok').length}/{result.batches.length} · 覆盖 {result.okChars}/{result.selectedChars} 字符</span>
            </div>
            {result.batches.some((b) => b.status === 'failed') && (
              <button className="sm" disabled={busy} onClick={() => void retry()}>重试失败批（{result.batches.filter((b) => b.status === 'failed').length}）</button>
            )}
          </div>
          <div className="col" style={{ gap: 3, marginTop: 6 }}>
            {result.batches.map((b) => (
              <div key={b.index} className="t-small" style={{ color: b.status === 'ok' ? 'var(--ok)' : 'var(--danger)' }}>
                批次 #{b.index}（第 {b.chapterFrom}–{b.chapterTo} 章 · {b.chars} 字）：{b.status === 'ok' ? '通过证据校验' : `失败不计覆盖：${b.failedReason ?? ''}`}
              </div>
            ))}
          </div>
          <div className="col" style={{ gap: 8, marginTop: 10 }}>
            {result.mechanisms.map((m) => (
              <div key={m.id} className="panel" style={{ background: 'var(--bg-card)' }}>
                <div className="row justify-between" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <strong>{m.title}</strong>
                  <div className="row" style={{ gap: 4 }}>
                    <button className="sm" onClick={() => void saveInspiration(m)}>存灵感池</button>
                    <button className="sm" onClick={() => void saveCard(m)}>存知识卡</button>
                  </div>
                </div>
                <div className="t-small" style={{ marginTop: 4 }}>观察：{m.observation}</div>
                <div className="t-small">解释：{m.explanation}</div>
                <div className="muted t-small">读者期待：{m.expectation} · 成立条件：{m.conditions}</div>
                <div className="muted t-small">失效情形：{m.failures} · 可探索问题：{m.questions}</div>
                <div className="t-small" style={{ color: 'var(--warn)' }}>不可照搬：{String(m.noCopy)}</div>
                <div className="muted t-small" style={{ wordBreak: 'break-all' }}>证据（偏移 {m.evidenceOffset}）：{m.evidenceQuote}</div>
              </div>
            ))}
            {result.mechanisms.length === 0 && <p className="muted t-small">没有产出机制卡（所有批次失败或正文过短）。</p>}
          </div>
        </div>
      )}
    </div>
  )
}
