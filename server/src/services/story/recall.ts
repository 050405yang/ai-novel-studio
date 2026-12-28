/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/recall.ts —— 素材召回的可读文本（召回结果要真给模型看到）。
 * 把 rows 排成确定性文本行（同输入同输出），只做格式化不做召回。
 */
export function formatLexiconRecall(rows: unknown): string {
  const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []
  return list.map((e, i) => {
    const tags = Array.isArray(e.tags) && (e.tags as unknown[]).length ? `｜标签 ${(e.tags as string[]).join('/')}` : ''
    const source = e.source ? `｜出处 ${String(e.source)}` : ''
    const note = e.note ? `｜注 ${String(e.note)}` : ''
    return `${i + 1}. [${String(e.kind ?? 'word')}] ${String(e.text ?? '')}${tags}${source}${note}`
  }).join('\n')
}

export function formatHotspotRecall(rows: unknown): string {
  const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []
  return list.map((c, i) => {
    const date = c.date ? `｜日期 ${String(c.date)}` : ''
    const tags = Array.isArray(c.tags) && (c.tags as unknown[]).length ? `｜标签 ${(c.tags as string[]).join('/')}` : ''
    const note = c.note ? `｜注 ${String(c.note)}` : ''
    return `${i + 1}. ${String(c.title ?? '')}｜来源 ${String(c.source ?? '')}${date}${tags}${note}`
  }).join('\n')
}
