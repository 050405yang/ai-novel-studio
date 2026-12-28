import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { campaign7Api } from '../client/src/api'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockImplementation(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

describe('前三章检查偏好只作为本次读取参数传递', () => {
  it('旧调用不附加偏好或空问号，保留章数和章节筛选', async () => {
    await campaign7Api.goldenThree(4)
    await campaign7Api.goldenThree(4, { n: 2, chapterIds: [8, 3] })
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).search)).toEqual(['', '?n=2&chapterIds=8%2C3'])
  })
  it.each([
    [true, true], [false, true], [true, false], [false, false]
  ])('冲突 %s 与能力 %s 同时传递，关闭不丢失', async (expectConflict, expectPower) => {
    await campaign7Api.goldenThree(7, { n: 1, chapterIds: [4], expectConflict, expectPower })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    const { pathname, searchParams } = new URL(String(url))
    expect(pathname).toMatch(/\/novels\/7\/golden-three$/)
    expect(Object.fromEntries(searchParams)).toEqual({
      n: '1', chapterIds: '4', expectConflict: String(+expectConflict), expectPower: String(+expectPower)
    })
    expect(init?.method ?? 'GET').toBe('GET')
    expect(init?.body).toBeUndefined()
  })
  it('只关闭一项不指定另一项', async () => {
    await campaign7Api.goldenThree(4, { expectPower: false })
    expect(new URL(String(fetchMock.mock.calls[0][0])).search).toBe('?expectPower=0')
  })
})
