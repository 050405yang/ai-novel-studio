import type { NovelStats } from '../types'

export function chapterWordSources(content: string, hanCount: number, ai: number, human: number): string {
  const words = `${hanCount.toLocaleString()} 字`
  if (!content.trim()) return words
  if (!ai && !human) return `${words} · 来源未记录`
  return `${words} · 已记录人工 ${human.toLocaleString()} 字、AI ${ai.toLocaleString()} 字`
}

// 整章替换重置计数，增量编辑累加。两项合计可能高于或低于现有正文字数。
export function sourceSummary({ written, aiWords, humanWords, unrecordedChapters }: NovelStats['total']) {
  if (!written) return { label: '编辑来源', value: '暂无正文', sub: '写下正文后可查看编辑记录。' }
  const recorded = aiWords + humanWords
  if (!recorded) return { label: '编辑来源', value: '来源未记录', sub: `${written} 章有正文，暂无可用的编辑记录。` }
  const rounded = Math.round(100 * aiWords / recorded)
  const value = aiWords && rounded === 0 ? '<1%' : humanWords && rounded === 100 ? '>99%' : `${rounded}%`
  const unknown = unrecordedChapters ? `另有 ${unrecordedChapters} 章来源未记录。` : ''
  return {
    label: 'AI 编辑量占比',
    value,
    sub: `AI ${aiWords.toLocaleString()} 字 · 人工 ${humanWords.toLocaleString()} 字。按两项合计计算，不代表成稿比例。${unknown}`
  }
}
