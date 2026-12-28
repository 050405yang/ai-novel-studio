// @vitest-environment jsdom
// book-scoped skills panel: lists active skills for this novel (builtin + book override)
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({ skills: vi.fn(), skillCreate: vi.fn() }))
vi.mock('../client/src/api', () => ({ studioApi: apiMock }))
import { BookSkillsPanel } from '../client/src/components/BookSkillsPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('BookSkillsPanel', () => {
  it('lists builtin + book override; same-name book row wins; other book hidden', async () => {
    apiMock.skills.mockResolvedValue({
      skills: [
        { id: 1, name: 'Hook13', description: 'builtin hook', bodyMd: 'BUILTIN_HOOK', novelId: 0 },
        { id: 2, name: 'Hook13', description: 'book hook', bodyMd: 'BOOK_HOOK', novelId: 100 },
        { id: 3, name: 'OtherBook', description: 'other', bodyMd: 'OTHER', novelId: 200 },
        { id: 4, name: 'BookOnly', description: 'book only', bodyMd: 'BOOK_ONLY', novelId: 100 }
      ]
    })
    render(<BookSkillsPanel novelId={100} />)
    fireEvent.click(screen.getByText('\u67e5\u770b\u672c\u4e66\u6280\u80fd'))
    await waitFor(() => expect(apiMock.skills).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('Hook13')).toBeTruthy())
    expect(screen.getByText('BookOnly')).toBeTruthy()
    expect(screen.queryByText('OtherBook')).toBeNull()
    // book override description shown (not builtin)
    expect(screen.getByText('book hook')).toBeTruthy()
    expect(screen.queryByText('builtin hook')).toBeNull()
    // toggle body
    fireEvent.click(screen.getAllByText('\u770b\u6b63\u6587')[0])
    expect(screen.getByText('BOOK_HOOK')).toBeTruthy()
  })

  it('shows error on failure', async () => {
    apiMock.skills.mockRejectedValue(new Error('boom'))
    render(<BookSkillsPanel novelId={100} />)
    fireEvent.click(screen.getByText('\u67e5\u770b\u672c\u4e66\u6280\u80fd'))
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy())
  })

  it('creates book-scoped skill via form (novel_id=book) and reloads list', async () => {
    apiMock.skills.mockResolvedValue({ skills: [{ id: 1, name: 'Base', description: 'd', bodyMd: 'b', novelId: 0 }] })
    apiMock.skillCreate.mockResolvedValue({ id: 9 })
    render(<BookSkillsPanel novelId={100} />)
    fireEvent.click(screen.getByText('\u67e5\u770b\u672c\u4e66\u6280\u80fd'))
    await waitFor(() => expect(screen.getByText('Base')).toBeTruthy())
    fireEvent.click(screen.getByText('\u65b0\u5efa\u672c\u4e66\u6280\u80fd'))
    fireEvent.change(screen.getByLabelText('skill-name'), { target: { value: 'MyHook' } })
    fireEvent.change(screen.getByLabelText('skill-desc'), { target: { value: 'my desc' } })
    fireEvent.change(screen.getByLabelText('skill-body'), { target: { value: 'my body' } })
    fireEvent.click(screen.getByText('\u4fdd\u5b58\u672c\u4e66\u6280\u80fd'))
    await waitFor(() => expect(apiMock.skillCreate).toHaveBeenCalledWith({ name: 'MyHook', description: 'my desc', body_md: 'my body', novel_id: 100 }))
    await waitFor(() => expect(apiMock.skills.mock.calls.length).toBeGreaterThanOrEqual(2))
  })
})
