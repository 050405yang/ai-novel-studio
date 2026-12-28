// @vitest-environment jsdom
// CP-1506：可合入 tests/VersionHistoryPanel.test.tsx（jsdom + @testing-library/react + vitest）。
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VERSION_SEARCH_THRESHOLD, VersionHistoryPanel } from '../client/src/pages/chapter/VersionHistoryPanel'
import type { ChapterVersion } from '../client/src/pages/chapter/types'

afterEach(cleanup)

const actions = { view: vi.fn(), restore: vi.fn(), diff: vi.fn() }

function makeVersions(count: number, startId = 80): ChapterVersion[] {
  return Array.from({ length: count }, (_, i) => ({
    id: startId - i,
    note: i === 0 ? '手动快照' : i === 2 ? '恢复前快照' : `自动快照 ${i}`,
    createdAt: `2026-08-${String(10 + i)} 10:00`,
    wordCount: 100 + i,
    preview: `预览${i}`
  }))
}

function renderPanel(versions: ChapterVersion[] | null, extra: { busy?: boolean; streaming?: boolean; scopeKey?: string | number | null } = {}) {
  return render(
    <VersionHistoryPanel
      versions={versions}
      versionDiff={null}
      busy={extra.busy ?? false}
      streaming={extra.streaming ?? false}
      actions={actions}
      onClose={vi.fn()}
      scopeKey={extra.scopeKey}
    />
  )
}

describe('VersionHistoryPanel（CP-1506 长列表查找）', () => {
  it('短列表不出现查找栏，原有空状态保持不变', () => {
    const { rerender } = renderPanel(makeVersions(2))
    expect(screen.queryByRole('search')).toBeNull()
    expect(screen.getByText('手动快照 · 2026-08-10 10:00 · 100 字')).toBeTruthy()

    rerender(
      <VersionHistoryPanel
        versions={[]}
        versionDiff={null}
        busy={false}
        streaming={false}
        actions={actions}
        onClose={vi.fn()}
      />
    )
    expect(screen.getByText(/暂无版本/)).toBeTruthy()
    expect(screen.queryByRole('search')).toBeNull()
    expect(VERSION_SEARCH_THRESHOLD).toBe(8)
  })

  it('长列表才出现查找栏；按编号筛选保留原版本顺序，并显示命中数量', () => {
    renderPanel(makeVersions(8))
    const input = screen.getByRole('searchbox', { name: '按编号或备注查找版本' })
    expect(input).toBeTruthy()
    expect(screen.getByRole('button', { name: '清空查找' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('共 8 份')

    fireEvent.change(input, { target: { value: '自动' } })
    expect(screen.getByRole('status').textContent).toContain('显示 6 / 共 8 份')
    expect(screen.getAllByText(/^预览\d/).map((el) => el.textContent)).toEqual(['预览1', '预览3', '预览4', '预览5', '预览6', '预览7'])

    fireEvent.change(input, { target: { value: '#80' } })
    expect(screen.getAllByText(/^预览\d/).map((el) => el.textContent)).toEqual(['预览0'])
  })

  it('按备注筛选不区分大小写，并保留「查看 / 恢复 / 对比当前」动作', () => {
    const versions = makeVersions(8)
    versions[4] = { ...versions[4], note: 'Restore Point 恢复点' }
    actions.view.mockClear()
    actions.restore.mockClear()
    actions.diff.mockClear()
    renderPanel(versions)

    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'restore' } })
    expect(screen.getAllByText(/^预览\d/).map((el) => el.textContent)).toEqual(['预览4'])

    fireEvent.click(screen.getByText('查看'))
    fireEvent.click(screen.getByText('恢复'))
    fireEvent.click(screen.getByText('对比当前'))
    expect(actions.view).toHaveBeenCalledWith(expect.objectContaining({ id: 76 }))
    expect(actions.restore).toHaveBeenCalledWith(expect.objectContaining({ id: 76 }))
    expect(actions.diff).toHaveBeenCalledWith(expect.objectContaining({ id: 76 }))
  })

  it('清空按钮与 Esc 恢复全部版本', () => {
    renderPanel(makeVersions(8))
    const input = screen.getByRole('searchbox') as HTMLInputElement
    const clear = screen.getByRole('button', { name: '清空查找' }) as HTMLButtonElement
    expect(clear.disabled).toBe(true)

    fireEvent.change(input, { target: { value: '恢复前' } })
    expect(screen.getAllByText(/^预览\d/)).toHaveLength(1)
    expect(clear.disabled).toBe(false)

    fireEvent.click(clear)
    expect(input.value).toBe('')
    expect(screen.getAllByText(/^预览\d/)).toHaveLength(8)
    expect(clear.disabled).toBe(true)

    fireEvent.change(input, { target: { value: '不存在' } })
    expect(screen.getByText(/没有找到匹配「不存在」的版本/)).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(input.value).toBe('不存在')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
    expect(screen.getAllByText(/^预览\d/)).toHaveLength(8)
    expect(screen.queryByText(/没有找到匹配/)).toBeNull()
  })

  it('无结果时给出反馈而不显示空状态，清空后恢复', () => {
    renderPanel(makeVersions(8))
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: '不存在' } })

    expect(screen.queryAllByText(/^预览\d/)).toHaveLength(0)
    expect(screen.getByText(/没有找到匹配「不存在」的版本，共 8 份/)).toBeTruthy()
    expect(screen.queryByText(/暂无版本/)).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('显示 0 / 共 8 份')

    fireEvent.click(screen.getByRole('button', { name: '清空查找' }))
    expect(screen.getAllByText(/^预览\d/)).toHaveLength(8)
    expect(screen.queryByText(/没有找到匹配/)).toBeNull()
  })

  it('切章（scopeKey 变化）清空筛选，不把上一章的查找条件带过去', () => {
    const chapterA = makeVersions(8, 80)
    const chapterB = makeVersions(8, 40)
    const { rerender } = renderPanel(chapterA, { scopeKey: 1 })
    const input = screen.getByRole('searchbox') as HTMLInputElement
    fireEvent.change(input, { target: { value: '自动' } })
    expect(screen.getAllByText(/^预览\d/)).toHaveLength(6)

    rerender(
      <VersionHistoryPanel
        versions={chapterB}
        versionDiff={null}
        busy={false}
        streaming={false}
        actions={actions}
        onClose={vi.fn()}
        scopeKey={2}
      />
    )
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
    expect(screen.getAllByText(/^预览\d/)).toHaveLength(8)
    expect(screen.getByText('手动快照 · 2026-08-10 10:00 · 100 字')).toBeTruthy()
  })

  it('忙时动作禁用、锁定/草稿/选定徽章与 diff 展示都保持原样', () => {
    const versions = makeVersions(8)
    versions[0] = { ...versions[0], pinned: true, role: 'selected' }
    versions[1] = { ...versions[1], role: 'candidate' }
    const diff = {
      versionId: 79,
      added: 1,
      removed: 1,
      degraded: false,
      lines: [
        { type: 'add' as const, text: '新增行' },
        { type: 'del' as const, text: '删除行' }
      ]
    }
    const { rerender } = render(
      <VersionHistoryPanel
        versions={versions}
        versionDiff={diff}
        busy={false}
        streaming={false}
        actions={actions}
        onClose={vi.fn()}
      />
    )

    expect(screen.getAllByText('置顶')).toHaveLength(1)
    expect(screen.getByText('选定稿')).toBeTruthy()
    expect(screen.getByText('草稿')).toBeTruthy()
    expect(screen.getByText('v79 vs 当前：+1 / -1')).toBeTruthy()
    expect(screen.getByText(/\+ 新增行/)).toBeTruthy()
    expect(screen.getByText(/- 删除行/)).toBeTruthy()

    rerender(
      <VersionHistoryPanel
        versions={versions}
        versionDiff={null}
        busy
        streaming
        actions={actions}
        onClose={vi.fn()}
      />
    )
    const restoreButtons = screen.getAllByText('恢复') as HTMLButtonElement[]
    expect(restoreButtons.every((b) => b.disabled)).toBe(true)
    expect((screen.getAllByText('查看')[0] as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getAllByText('对比当前')[0] as HTMLButtonElement).disabled).toBe(true)

    rerender(
      <VersionHistoryPanel
        versions={versions}
        versionDiff={null}
        busy={false}
        streaming
        actions={actions}
        onClose={vi.fn()}
      />
    )
    expect((screen.getAllByText('恢复')[0] as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getAllByText('查看')[0] as HTMLButtonElement).disabled).toBe(false)
  })
})
