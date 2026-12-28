import { useQueryClient } from '@tanstack/react-query'
import { usePrompt } from '../../components/PromptDialog'
import { useConfirm } from '../../components/useConfirm'
import { studioApi } from '../../api'
import type { SkillView, SolutionView } from './types'

interface StudioSidebarProps {
  solutions: SolutionView[]
  skills: SkillView[]
  selectedId: number | null
  busy: string | null
  onOpen: (solution: SolutionView) => void
  onDeleted: (id: number) => void
  setBusy: (value: string | null) => void
  setError: (value: string | null) => void
  toast: (kind: 'ok' | 'error', message: string) => void
}

export function StudioSidebar({ solutions, skills, selectedId, busy, onOpen, onDeleted, setBusy, setError, toast }: StudioSidebarProps): React.JSX.Element {
  const queryClient = useQueryClient()
  const [confirmFn, confirmDialog] = useConfirm()
  const { prompt: askName, element: promptElement } = usePrompt()

  const deleteSolution = (solution: SolutionView): void => {
    confirmFn({
      title: '删除方案',
      message: `删除方案「${solution.name}」？`,
      confirmText: '删除',
      danger: true,
      action: () => {
        setBusy('solution-del')
        void studioApi.solutionDelete(solution.id)
          .then(() => {
            toast('ok', '已删除')
            onDeleted(solution.id)
          })
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
          .finally(() => {
            setBusy(null)
            void queryClient.invalidateQueries({ queryKey: ['studio-solutions'] })
          })
      }
    })
  }

  const createSkill = (): void => {
    void askName({ title: '技能名称' }).then(async (name) => {
      if (!name?.trim()) return
      const desc = (await askName({ title: '技能说明（可选）' })) ?? ''
      const body = (await askName({ title: '技能内容（正文，可粘贴 Feelfish 技能 md）' })) ?? ''
      setBusy('skill-create')
      try {
        await studioApi.skillCreate({ name: name.trim(), description: desc, body_md: body })
        toast('ok', `技能「${name.trim()}」已创建`)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
        void queryClient.invalidateQueries({ queryKey: ['studio-skills'] })
      }
    })
  }

  const editSkill = (skill: SkillView): void => {
    void askName({ title: `技能「${String(skill.name)}」描述`, defaultValue: String(skill.description ?? '') }).then(async (desc) => {
      if (desc === null) return
      const body = (await askName({ title: `技能「${String(skill.name)}」正文`, defaultValue: String(skill.bodyMd ?? '') })) ?? ''
      setBusy('skill-edit')
      try {
        await studioApi.skillUpdate(Number(skill.id), { description: desc, body_md: body })
        toast('ok', `技能「${String(skill.name)}」已保存`)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
        void queryClient.invalidateQueries({ queryKey: ['studio-skills'] })
      }
    })
  }

  const deleteSkill = (skill: SkillView): void => {
    confirmFn({
      title: '删除技能',
      message: `删除技能「${String(skill.name)}」？`,
      confirmText: '删除',
      danger: true,
      action: () => {
        setBusy('skill-del')
        void studioApi.skillDelete(Number(skill.id))
          .then(() => {
            toast('ok', '已删除')
            void queryClient.invalidateQueries({ queryKey: ['studio-skills'] })
          })
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
          .finally(() => setBusy(null))
      }
    })
  }

  return (
    <>
      {promptElement}
      <div className="panel" style={{ padding: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>方案列表</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {solutions.map((sol) => (
            <button key={sol.id} onClick={() => onOpen(sol)} style={{ textAlign: 'left', padding: '8px 10px', borderRadius: 8, border: '1px solid transparent', background: selectedId === sol.id ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)' }}>
              <div className="row justify-between"><strong className="t3">{sol.name}</strong><span className="badge">v{sol.version}</span></div>
              <div className="row" style={{ justifyContent: 'space-between', marginTop: 2 }}>
                <span className="muted t-small">{sol.steps.length} 步{sol.enabled ? '' : ' · 已停用'}</span>
                <button className="sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)', padding: '2px 6px', fontSize: 'var(--fs-11)' }} disabled={busy !== null} onClick={(e) => { e.stopPropagation(); deleteSolution(sol) }}>✕</button>
              </div>
            </button>
          ))}
          {solutions.length === 0 && <p className="muted t-small">暂无方案。点「新建方案」开始，或「导入」已有方案。</p>}
        </div>

        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>技能库（{skills.length}）</div>
            <button className="sm" onClick={createSkill} disabled={busy !== null} title="手动创建技能（agent 可挂载）">+ 新建</button>
          </div>
          <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
            {skills.map((sk) => (
              <div key={Number(sk.id)} className="row justify-between">
                <span className="muted t-small">{String(sk.name)} <span style={{ opacity: 0.6 }}>· {String(sk.description ?? '').slice(0, 30)}</span></span>
                <span className="row" style={{ gap: 4 }}>
                  <button className="sm" style={{ padding: '2px 6px', fontSize: 'var(--fs-11)' }} disabled={busy !== null} title="编辑技能（描述/正文/触发标签）" onClick={() => editSkill(sk)}>编辑</button>
                  <button className="sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)', padding: '2px 6px', fontSize: 'var(--fs-11)' }} disabled={busy !== null} onClick={() => deleteSkill(sk)}>✕</button>
                </span>
              </div>
            ))}
            {skills.length === 0 && <span className="muted t-small">空（可手动新建或导入 Feelfish agent 自动建）</span>}
          </div>
        </div>
      </div>
      {confirmDialog}
    </>
  )
}
