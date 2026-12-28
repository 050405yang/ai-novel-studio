// D159：新建书可选书名；留空时从灵感截取前 12 字左右（去换行/多余标点）作临时书名。
export function deriveTempTitle(inspiration: string, maxLen = 12): string {
  const cleaned = String(inspiration ?? '')
    .replace(/[\r\n\t]+/g, '')
    .replace(/[，。！？、；：,.!?;:"'“”‘’（）()《》【】[\]{}<>…—\-_~`|/\\]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  const chars = Array.from(cleaned)
  return chars.length > maxLen ? `${chars.slice(0, maxLen).join('').trim()}…` : cleaned
}

export const FALLBACK_NOVEL_TITLE = '未命名小说'

export function resolveNovelTitle(title: string | undefined, inspiration: string): string {
  const explicit = String(title ?? '').trim()
  if (explicit) return explicit.slice(0, 120)
  return deriveTempTitle(inspiration) || FALLBACK_NOVEL_TITLE
}
