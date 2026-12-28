import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import type { Notify } from '../../components/toastGlobal'
import { hasUnsavedChapterDraft } from '../../services/chapterDraftGuard'

const draftWarning = '正文尚未保存，或正在保存、生成。请等待操作结束并保存正文，再恢复备份。'

// 恢复会替换本地数据库。即使设置页被导航卸载，也要让原生模态框覆盖整个窗口，直到恢复失败或页面重载。
export function openRestoreDialog(toast: Notify, reload = (): void => window.location.reload()): void {
  if (document.querySelector('dialog[data-backup-restore]')) return
  if (hasUnsavedChapterDraft()) return toast('error', draftWarning)

  const dialog = document.createElement('dialog')
  dialog.dataset.backupRestore = ''
  dialog.setAttribute('aria-label', '从备份恢复')
  Object.assign(dialog.style, {
    padding: '0', border: 'none', background: 'transparent', color: 'var(--text)',
    width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none'
  })
  document.body.append(dialog)
  const root = createRoot(dialog)
  let pending = false

  function close(): void {
    if (!dialog.isConnected) return
    window.removeEventListener('keydown', blockShortcuts, true)
    window.removeEventListener('pagehide', close)
    root.unmount()
    dialog.close()
    dialog.remove()
  }

  function cancel(): void {
    // ConfirmDialog 确认后还会调用一次 onCancel。请求发出后不允许提前解锁。
    if (!pending) close()
  }

  function blockShortcuts(e: KeyboardEvent): void {
    // 原生模态框阻止点击和 Tab 逃逸，但全局快捷键仍然接收冒泡事件。
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel()
    } else if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'F5') {
      e.preventDefault()
    }
  }

  function status(message: string): void {
    root.render(
      <div style={{ display: 'grid', placeItems: 'center', height: '100%', background: 'var(--overlay)' }}>
        <div className="panel" role="status">{message}</div>
      </div>
    )
  }

  async function restore(): Promise<void> {
    if (pending || !dialog.isConnected) return
    if (hasUnsavedChapterDraft()) {
      close()
      return toast('error', draftWarning)
    }
    pending = true
    status('请选择备份。恢复期间请勿关闭应用。')
    try {
      const result = await window.novelStudio?.restoreBackup()
      if (!result?.ok) {
        close()
        if (!result?.canceled) toast('error', result?.error ?? '恢复失败，请重试。')
        return
      }
    } catch {
      close()
      return toast('error', '恢复请求失败，请检查数据后重试。')
    }
    // 成功后旧页面已不对应当前数据库，重载异常也不能解锁继续编辑。
    status('已恢复，正在重新加载页面…')
    try {
      reload()
    } catch {
      status('备份已恢复。页面未能重新加载，请关闭并重新打开应用。')
    }
  }

  window.addEventListener('keydown', blockShortcuts, true)
  window.addEventListener('pagehide', close)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    cancel()
  })
  // 先把通用确认框渲染在关闭的 dialog 内，再由原生模态框聚焦首个按钮「取消」。
  // 否则通用框的 autoFocus 会落在「恢复」上，连续按回车会直接进入选择备份。
  flushSync(() => root.render(
    <ConfirmDialog
      insideNativeDialog
      options={{
        title: '从备份恢复',
        message: '恢复将覆盖当前全部数据，包括小说、设定和 API 密钥。未保存正文会丢失，请先保存。恢复后页面会重新加载。确定继续吗？',
        confirmText: '恢复',
        danger: true
      }}
      onConfirm={() => void restore()}
      onCancel={cancel}
    />
  ))
  dialog.showModal()
}
