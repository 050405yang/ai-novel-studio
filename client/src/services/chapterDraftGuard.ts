// 仅登记同步检查函数，供恢复备份、关闭窗口等跨页入口查询。服务不持有正文。
const checks = new Set<() => boolean>()

export function registerChapterDraftCheck(check: () => boolean): () => void {
  checks.add(check)
  return () => { checks.delete(check) }
}

export function hasUnsavedChapterDraft(): boolean {
  for (const check of checks) if (check()) return true
  return false
}
