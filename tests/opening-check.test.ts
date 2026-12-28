import { afterEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { campaign7Api } from '../client/src/api'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import { buildFirstScreenCounts } from '../server/src/services/review/thresholdVerdict'
import type { OpeningPreferences } from '../shared/src/openingCheck'

const review = vi.hoisted(() => vi.fn(async () => ({ review: null, degraded: true })))
vi.mock('../server/src/services/consistency/goldenThreeReview', () => ({ reviewGoldenThreeWithDeps: review }))

const quiet = '共用的晾衣绳上多了块蓝布。阿婆把自己的衣夹往旁边挪了挪。'
const secret = '他把两只旧茶杯摆在窗台，杯底那行字只有她看得懂。'
const reality = '她按下考勤系统的确认键，学徒工的名字从夜班名单上消失了。'
const power = '他忽然觉醒，眼前浮出只有自己能看见的系统面板。'
const analyze = (content: string, config?: OpeningPreferences) => analyzeGoldenThree({ chapters: [{ content }], config })
const issues = (report: ReturnType<typeof analyze>) => report.summary.issues.map(i => i.metric)

afterEach(() => { vi.unstubAllGlobals(); review.mockClear() })

describe('按作者指定的开篇写法复核', () => {
  it('慢热群像保留原始测量，章级、汇总和首屏计数都排除参考项', () => {
    const normal = analyze(quiet)
    const slow = analyze(quiet, { openingStyle: 'slow-ensemble' })
    const reference = ['firstDialoguePos', 'dialogueRatio', 'endingHook', 'hookRate', 'avgDialogueRatio', 'firstConflictPos', 'goldenFingerReveal']
    expect(issues(normal)).toEqual(expect.arrayContaining(reference))
    expect(slow.chapters[0].metrics).toEqual(normal.chapters[0].metrics)
    expect(issues(slow)).toEqual(issues(normal).filter(key => !reference.includes(key)))
    expect(slow.chapters[0].issues.every(i => !reference.includes(i.metric))).toBe(true)
    expect(issues(slow)).toContain('chars')
    expect(buildFirstScreenCounts(slow)).toEqual({ p0: 0, p1: 0, p2: issues(slow).length })
  })

  it('悬疑情感允许暗线，手动要求的直接冲突与能力仍要提醒', () => {
    const preset = analyze(secret, { openingStyle: 'suspense-emotion' })
    expect(issues(preset)).not.toContain('firstConflictPos')
    expect(issues(preset)).not.toContain('goldenFingerReveal')
    expect(issues(preset)).toContain('firstDialoguePos')
    const explicit = analyze(secret, { openingStyle: 'suspense-emotion', expectConflict: true, expectPower: true })
    expect(issues(explicit)).toEqual(issues(analyze(secret)))
  })

  it('现实题材免查超能，保留直接冲突提示；少于三章只检查所写章节', () => {
    const result = analyze(reality, { openingStyle: 'real-no-power' })
    expect(result.chapters[0].goldenFinger).toBeNull()
    expect(issues(result)).not.toContain('goldenFingerReveal')
    expect(issues(result)).toContain('firstConflictPos')
    expect(result.summary.chapterCount).toBe(1)
    expect(result.summary.issues.every(i => i.chapterNo === null || i.chapterNo === 1)).toBe(true)
    expect(analyze('  \n ').summary).toMatchObject({ pass: false, chapterCount: 0, totalIssues: 0, issues: [] })
  })

  it('自选只按阅读位置计算能力亮相，展示原章号，超过设定位置仍提醒', () => {
    const chapters = [{ chapterNo: 7, content: quiet }, { chapterNo: 9, content: power }]
    expect(analyzeGoldenThree({ chapters }).summary.goldenFingerReveal.pass).toBe(false)
    expect(analyzeGoldenThree({ chapters, selected: true }).summary.goldenFingerReveal).toMatchObject({ value: 9, pass: true })
    expect(analyzeGoldenThree({ chapters, selected: true, config: { goldenFingerMaxChapter: 1 } }).summary.goldenFingerReveal.pass).toBe(false)
  })
})

async function withNovel(fn: (url: string) => Promise<void>): Promise<void> {
  const db = new DatabaseSync(':memory:')
  applyMigrations(db)
  db.exec("INSERT INTO novel(id, title) VALUES (1, '蓝布'), (2, '另一本书')")
  db.exec("INSERT INTO volume(id, novel_id, title, order_index) VALUES (1,1,'下',1), (2,1,'上',0), (3,2,'其他卷',0)")
  const insert = db.prepare("INSERT INTO chapter(id, novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, ?, 'written')")
  insert.run(1, 1, 1, '亮相', power)
  insert.run(2, 1, 2, '未写', ' \n　')
  insert.run(3, 1, 2, '晾衣绳', quiet)
  insert.run(4, 1, 2, '换班', reality)
  insert.run(5, 1, 2, '杯底', secret)
  insert.run(6, 2, 3, '他书私有标题', '他书私有正文')
  const app = express()
  app.use('/novels', createConsistencyRouter(db))
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('内存测试未分配本地端口')
    await fn('http://127.0.0.1:' + address.port + '/novels/1/golden-three')
  } finally {
    server.close()
    db.close()
  }
}

describe('开篇接口范围和隔离', () => {
  it('默认前三章和自选后文都保留同一目录，隐藏空章但保留章号，不回传未选正文', () => withNovel(async url => {
    const initial = await (await fetch(url)).json()
    expect(initial.chapters.map((c: {chapterId: number}) => c.chapterId)).toEqual([3, 4, 5])
    const custom = await (await fetch(url + '?chapterIds=1,4,6&openingStyle=real-no-power&expectPower=1')).json()
    expect(custom.chapterOptions).toEqual(initial.chapterOptions)
    expect(custom.chapterOptions).toEqual([
      { id: 3, title: '晾衣绳', chapterNo: 2 }, { id: 4, title: '换班', chapterNo: 3 },
      { id: 5, title: '杯底', chapterNo: 4 }, { id: 1, title: '亮相', chapterNo: 5 }
    ])
    expect(custom.chapters.map((c: {chapterNo: number}) => c.chapterNo)).toEqual([3, 5])
    expect(custom.config).toMatchObject({ expectConflict: true, expectPower: true })
    expect(custom.summary.goldenFingerReveal).toMatchObject({ value: 5, pass: true })
    expect(JSON.stringify(custom)).not.toContain(secret)
    expect(JSON.stringify(custom)).not.toContain('他书私有')
    expect(review).not.toHaveBeenCalled()
  }))

  it('无效编号和未知写法拒绝处理，无有效选章时不回退到前三章或调用模型', () => withNovel(async url => {
    for (const query of ['chapterIds=', 'chapterIds=1,bad', 'chapterIds=-1', 'openingStyle=unknown', 'openingStyle=constructor']) {
      expect((await fetch(url + '?' + query)).status).toBe(400)
    }
    const empty = await (await fetch(url + '?chapterIds=2,6&review=1')).json()
    expect(empty.summary).toMatchObject({ chapterCount: 0, totalIssues: 0, pass: false })
    expect(empty.review).toBeNull()
    expect(review).not.toHaveBeenCalled()
  }))

  it('明确要求复审时只使用选中的章节和相应作者意图', () => withNovel(async url => {
    const result = await (await fetch(url + '?chapterIds=3&openingStyle=slow-ensemble&review=1')).json()
    expect(result.config).toMatchObject({ expectConflict: false, expectPower: false })
    expect(review).toHaveBeenCalledTimes(1)
    expect(review).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      chapters: [expect.objectContaining({ content: quiet, chapterNo: 2 })],
      framing: expect.stringContaining('对话与章尾钩子只作观察')
    }))
  }))

  it('客户端同时传选章、写法和手动覆盖，不发送正文或开启模型复审', async () => {
    const request = vi.fn<typeof fetch>(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', request)
    await campaign7Api.goldenThree(1, { chapterIds: [5, 1], openingStyle: 'slow-ensemble', expectConflict: true, expectPower: false })
    const [url, init] = request.mock.calls[0]
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
      chapterIds: '5,1', openingStyle: 'slow-ensemble', expectConflict: '1', expectPower: '0'
    })
    expect(init?.body).toBeUndefined()
  })
})
