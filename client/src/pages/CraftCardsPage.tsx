import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookMarked } from 'lucide-react'
import { campaign4Api } from '../api'
import { PageHeader } from '../components/ui'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'

// 战役七（D176）：开篇套路与钩子类型速查（自写文案，与 server/src/data/hookTypes.ts、services/craft/openingPlan.ts 同口径）
const OPENING_TIPS = [
  { id: 'crisis_cold', name: '冷开场危机', tip: '先把主角丢进正在发生的危险/异常，再补人物与目标。' },
  { id: 'power_reveal', name: '亮牌反转', tip: '先亮金手指或身份底牌，立刻用处境反转制造落差。' },
  { id: 'goal_push', name: '目标驱动', tip: '目标明确、阻碍具体，三章内第一次付出代价。' },
  { id: 'mystery_hook', name: '悬念谜题', tip: '抛核心谜题，三章内给线索、危险与一次错误答案。' }
]
const HOOK_TIPS = {
  close: ['危机打断', '亮牌反转', '选择逼迫', '倒计时压迫', '线索揭示', '情绪悬崖', '未完成/留白', '回声意象'],
  open: ['开场冲突', '异常开场', '时限开场', '悬念开场', '人物锚点开场', '场景氛围开场']
}

export function CraftCardsPage(): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [form, setForm] = useState({ category: '写作技法', title: '', summary: '', detail: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cards = useQuery({ queryKey: ['craft-cards', q, category], queryFn: () => campaign4Api.craftCards({ q: q || undefined, category: category || undefined, limit: 100 }) })
  const add = async (): Promise<void> => {
    if (!form.title.trim() || busy) return
    setBusy(true); setError(null)
    try {
      await campaign4Api.craftCardCreate({ ...form, title: form.title.trim() })
      toast('ok', '知识卡已保存')
      setForm({ ...form, title: '', summary: '', detail: '' })
      void queryClient.invalidateQueries({ queryKey: ['craft-cards'] })
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const cats = cards.data?.categories ?? []
  return (
    <div className="library-page">
      <PageHeader icon={BookMarked} eyebrow="Craft Cards" title="知识卡库" description="10 类自写写作知识卡（共 300+ 条）；生成时按关键词/题材召回 TopK 3–8 条注入材料包。" />
      <div className="panel mb-4" style={{ padding: '10px 12px' }} data-testid="opening-hook-tips">
        <strong className="t-small">开篇套路与钩子类型速查（自写）</strong>
        <div className="t-small" style={{ marginTop: 4 }}>开篇套路：{OPENING_TIPS.map((t) => `${t.name}（${t.tip}）`).join('；')}</div>
        <div className="muted t-small" style={{ marginTop: 4 }}>章尾钩子：{HOOK_TIPS.close.join(' / ')}；章首钩子：{HOOK_TIPS.open.join(' / ')}</div>
      </div>
      {error && <ErrorMsg error={error} />}
      <div className="panel mb-4">
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <input className="flex-1" placeholder="搜索标题/关键词/摘要" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="知识卡分类">
            <option value="">全部分类</option>
            {cats.map((c) => <option key={c.key} value={c.label}>{c.label}（{c.count}）</option>)}
          </select>
          <span className="muted t-small" style={{ alignSelf: 'center' }}>库内共 {cards.data?.total ?? 0} 条 · 当前显示 {cards.data?.cards.length ?? 0} 条</span>
        </div>
        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          <input placeholder="分类" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 120 }} />
          <input placeholder="卡片标题（必填）" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input placeholder="摘要" value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} />
          <input placeholder="用法/详情" value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} />
          <button className="sm primary" disabled={busy || !form.title.trim()} onClick={() => void add()}>新增知识卡</button>
        </div>
      </div>
      <div className="col" style={{ gap: 6 }}>
        {(cards.data?.cards ?? []).map((c) => (
          <div key={c.id} className="panel" style={{ padding: '8px 10px' }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="badge">{c.category}</span>
              <strong>{c.title}</strong>
              <span className="muted t-small">{c.code}</span>
              {c.source === 'custom' && <span className="badge plain">自建</span>}
            </div>
            <div className="t-small" style={{ marginTop: 3 }}>{c.summary}</div>
            {c.instruction && <div className="muted t-small" style={{ marginTop: 2 }}>用法：{c.instruction}</div>}
            {c.pitfalls && <div className="muted t-small" style={{ marginTop: 2 }}>避坑：{c.pitfalls}</div>}
          </div>
        ))}
        {!cards.isLoading && (cards.data?.cards ?? []).length === 0 && <p className="muted t-small">没有匹配的知识卡。</p>}
      </div>
    </div>
  )
}
