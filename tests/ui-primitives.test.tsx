// @vitest-environment jsdom
// UI 优化原语：PageHeader / StatCard / SegmentedTabs / Drawer / EmptyState
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BookOpen } from 'lucide-react'
import { Drawer, PageHeader, SegmentedTabs, StatCard } from '../client/src/components/ui'
import { EmptyState } from '../client/src/components/EmptyState'

afterEach(cleanup)

describe('UI 设计系统原语', () => {
  it('PageHeader：标题、说明、图标与右侧操作', () => {
    render(
      <PageHeader
        icon={BookOpen}
        eyebrow="Shelf"
        title="我的书架"
        description="继续创作"
        actions={<button>新建</button>}
      />
    )
    expect(screen.getByRole('heading', { name: '我的书架' })).toBeTruthy()
    expect(screen.getByText('Shelf')).toBeTruthy()
    expect(screen.getByText('继续创作')).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建' })).toBeTruthy()
  })

  it('StatCard：标签/值/副文案与 tone 类', () => {
    const { container } = render(<StatCard icon={BookOpen} label="全书字数" value="12.5 万" sub="30/80 章" tone="ok" />)
    expect(screen.getByText('全书字数')).toBeTruthy()
    expect(screen.getByText('12.5 万')).toBeTruthy()
    expect(screen.getByText('30/80 章')).toBeTruthy()
    expect(container.querySelector('.stat-card.tone-ok')).toBeTruthy()
  })

  it('SegmentedTabs：aria-selected 与切换回调', () => {
    const onChange = vi.fn()
    render(
      <SegmentedTabs
        ariaLabel="筛选"
        value="all"
        onChange={onChange}
        options={[
          { key: 'all', label: '全部', count: 3 },
          { key: 'done', label: '完成', count: 1 }
        ]}
      />
    )
    const tabs = screen.getAllByRole('tab')
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.click(tabs[1])
    expect(onChange).toHaveBeenCalledWith('done')
    expect(screen.getByText('1')).toBeTruthy()
  })

  it('Drawer：打开渲染对话框，Esc 关闭', () => {
    const onClose = vi.fn()
    render(
      <Drawer open onClose={onClose} title="关系详情">
        <p>内容</p>
      </Drawer>
    )
    expect(screen.getByRole('dialog', { name: '关系详情' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('EmptyState：标题/说明/操作渲染', () => {
    render(<EmptyState icon={BookOpen} title="还没有小说" desc="先写一句灵感" action={<button>新建</button>} />)
    expect(screen.getByText('还没有小说')).toBeTruthy()
    expect(screen.getByText('先写一句灵感')).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建' })).toBeTruthy()
  })
})
