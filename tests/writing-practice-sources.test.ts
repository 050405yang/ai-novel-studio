import { describe, expect, it } from 'vitest'
import { WRITING_PRACTICES } from '../client/src/workspace/writingPractice'

// 页面上的主讲人与网站发布者可能不同。离线保护已核实的身份与日期，测试不访问外网。
const checkedPages = [
  ['notice.fanqienovel.com/docs/9476/suzao', '番茄小说网', '平台指南', '未标注', '人物'],
  ['notice.fanqienovel.com/docs/9476/xianyan', '番茄小说网', '平台指南', '未标注', '现言'],
  ['notice.fanqienovel.com/docs/9476/xuanyi', '番茄小说网', '平台指南', '未标注', '悬疑'],
  ['fanqienovel.com/writer/zone/article/7600383693126893593', '弈青锋', '金番作家', '2026-09-11', '钩子'],
  ['fanqienovel.com/writer/zone/article/7605818896267870270', '糖糖六公子', '签约作家', '2026-02-21', '追更'],
  ['write.qq.com/portal/content/17976993101326301', '武行', '阅文编辑', '2020-09-11', '期待感'],
  ['write.qq.com/portal/content/17284093304635301', '子良', '起点编辑', '2020-06-29', '金手指'],
  ['write.qq.com/portal/content/20309461508080501', '阅文起点创作学堂', '平台专栏', '2021-06-12', '开篇'],
  ['www.qimao.com/gonggao/6454c86987cbf964e059e892/', '公子川', '七猫编辑', '2023-05-06', '开篇']
] as const

describe('写作课堂的出处', () => {
  it.each(checkedPages)('同一篇文章的署名、身份和日期保持一致 %s', (page, byline, role, published, topic) => {
    const sources = WRITING_PRACTICES.map(card => card.source).filter(source => {
      const url = new URL(source.url)
      return url.host + url.pathname === page
    })
    expect(sources.length).toBeGreaterThan(0)
    for (const source of sources) {
      expect(source).toEqual(sources[0])
      expect(source).toMatchObject({ byline, role, published })
      expect(source.title).toContain(topic)
      if (published !== '未标注') expect(Date.parse(source.verified)).toBeGreaterThanOrEqual(Date.parse(published))
    }
  })
})
