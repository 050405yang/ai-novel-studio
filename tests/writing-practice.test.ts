import { describe, expect, it } from 'vitest'
import {
  getWritingPractice, PRACTICE_GENRES, PRACTICE_STAGES, suggestPracticeGenre, WRITING_PRACTICES
} from '../client/src/workspace/writingPractice'

describe('作者练习卡', () => {
  it('每个阶段和题材都有不同的练习、例句、复查问题与跳过条件', () => {
    expect(PRACTICE_STAGES).toEqual(['构思', '写章', '修订'])
    expect(PRACTICE_GENRES).toEqual(['慢热', '悬疑', '言情', '现实', '幻想'])
    expect(WRITING_PRACTICES).toHaveLength(15)
    for (const key of ['id', 'action', 'before', 'after', 'check', 'skipWhen'] as const) {
      expect(new Set(WRITING_PRACTICES.map((item) => item[key].trim())).size).toBe(15)
    }
    for (const stage of PRACTICE_STAGES) {
      for (const genre of PRACTICE_GENRES) {
        const card = getWritingPractice(stage, genre)
        expect(card).toMatchObject({ stage, genre })
        expect(card.before).not.toBe(card.after)
        expect(card.check).toContain('？')
        expect(card.skipWhen.trim().length).toBeGreaterThan(0)
        expect([card.action, card.check, card.skipWhen].join('')).not.toMatch(/强制|必须|包过|保签|必火|平台要求/)
      }
    }
  })

  it('记录原文及身份，能区分平台教程和作者经验', () => {
    const sources = WRITING_PRACTICES.map((card) => card.source)
    expect(new Set(sources.map((source) => source.url)).size).toBe(9)
    expect(new Set(sources.map((source) => source.platform)).size).toBe(3)
    expect(sources.some((s) => s.role === '平台指南')).toBe(true)
    expect(sources.some((s) => s.role.includes('作家'))).toBe(true)
    for (const source of sources) {
      expect(new URL(source.url).protocol).toBe('https:')
      for (const field of Object.values(source)) expect(field.trim()).not.toBe('')
      expect(source.verified).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it.each([
    ['慢热悬疑', '慢热'], ['都市推理', '悬疑'], ['古言甜宠', '言情'], ['乡土写实', '现实'],
    ['都市修仙', '幻想'], [' 现言 ', '言情'], ['历史', undefined], ['', undefined], [undefined, undefined]
  ] as const)('仅对有明确线索的题材进行预选 %s', (genre, hint) => {
    expect(suggestPracticeGenre(genre)).toBe(hint)
  })
})
