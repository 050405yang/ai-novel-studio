// D159：与 server/src/services/novelTitle.ts 同规则的前端预览/兜底（最终以服务端为准）。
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
