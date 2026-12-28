// 中文倒排检索（BM25+）与段落指纹/跨章重复检测（simhash + MinHash/LSH）
import { describe, expect, it } from 'vitest'
import {
  tokenize, buildIndex, addDoc, removeDoc, searchIndex, createCachedSearch, levenshteinBounded, snippet, bm25Score,
} from '../server/src/services/consistency/quality/textSearch'
import {
  simhash32, hamming32, simhashSimilarity, segmentText, similarSegments, minhashSignature, signatureBands,
  createFingerprintStore, crossChapterDuplicates,
} from '../server/src/services/consistency/quality/textSim'

describe('quality/textSearch（中文倒排检索）', () => {
  it('tokenize：中文 bigram + ASCII 整词小写', () => {
    expect(tokenize('林轻雪的剑。sword')).toEqual(['林轻', '轻雪', '雪的', '的剑', 'sword'])
  })

  it('buildIndex / searchIndex：BM25+ 命中与排序；addDoc 幂等 upsert；removeDoc 清 posting', () => {
    const idx = buildIndex([
      { id: 1, text: '林昭拔出刀，血溅了一地。' },
      { id: 2, text: '沈砚站在一旁，看着林昭。' },
      { id: 3, text: '雨夜里，只有风声。' }
    ])
    expect(idx.docCount).toBe(3)
    const hits = searchIndex(idx, '林昭 刀')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0].id).toBe(1)
    expect(hits[0].match.length).toBeGreaterThan(0)
    expect(hits[0].detail).toHaveProperty('formula')

    // 幂等：同 id 重灌后旧内容不再命中
    addDoc(idx, { id: 1, text: '完全不同的内容。' })
    expect(searchIndex(idx, '拔出刀').find((h) => h.id === 1)).toBeUndefined()
    expect(searchIndex(idx, '不同').some((h) => h.id === 1)).toBe(true)

    expect(removeDoc(idx, 1)).toBe(true)
    expect(removeDoc(idx, 1)).toBe(false)
    expect(idx.docCount).toBe(2)
  })

  it('fuzzy：零命中 term 走编辑距离扩展；缓存随 rev 失效', () => {
    const idx = buildIndex([{ id: 1, text: '林昭拔出刀。' }])
    expect(searchIndex(idx, '林招')).toEqual([])
    const fuzzy = searchIndex(idx, '林招', { fuzzy: true, limit: 5 })
    expect(fuzzy.length).toBeGreaterThan(0)
    expect(fuzzy[0].id).toBe(1)

    const cached = createCachedSearch(idx)
    const r1 = cached('林昭')
    expect(cached('林昭')).toBe(r1) // 同引用（缓存命中）
    addDoc(idx, { id: 2, text: '林昭抬头。' }) // rev 变化 → 缓存清空
    expect(cached('林昭')).not.toBe(r1)
  })

  it('levenshteinBounded / snippet / bm25Score', () => {
    expect(levenshteinBounded('abc', 'abd', 1)).toBe(1)
    expect(levenshteinBounded('abc', 'xyz', 1)).toBeNull()
    const sn = snippet('abcdefg 林昭 hijk', ['林昭'], { radius: 3 })
    expect(sn.found).toBe(true)
    expect(sn.snippet).toContain('林昭')
    expect(sn.position).toBeGreaterThanOrEqual(0)
    expect(bm25Score(2, 1, 5, 10, 12)).toBeGreaterThan(0)
  })
})

describe('quality/textSim（段落指纹与改写检测）', () => {
  it('simhash32 / hamming32 / simhashSimilarity：相同文本相似度 1；改写段仍相似', () => {
    const a = '林昭拔出刀，血溅了一地。'
    expect(simhashSimilarity(simhash32(a), simhash32(a))).toBe(1)
    expect(hamming32(0, 0)).toBe(0)
    const b = '林昭拔出长刀，鲜血溅了一地。'
    expect(simhashSimilarity(simhash32(a), simhash32(b))).toBeGreaterThan(0.5)
  })

  it('segmentText / similarSegments：改写段落配对', () => {
    const segs = segmentText('一。二。三。', { segSize: 2 })
    expect(segs.length).toBeGreaterThan(0)
    const text = '林昭拔出刀，血溅了一地。风从窗缝里钻进来，灯苗晃了一下。雨夜很长，像是没有尽头。'.repeat(3)
    const pairs = similarSegments(text, text, { threshold: 0.99, limit: 3 })
    expect(pairs.length).toBeGreaterThan(0)
    expect(pairs[0].similarity).toBe(1)
  })

  it('minhashSignature / signatureBands：确定性签名（同文本同签名）', () => {
    const s1 = minhashSignature('林昭拔出刀')
    const s2 = minhashSignature('林昭拔出刀')
    expect(s1).toEqual(s2)
    expect(s1.length).toBe(128)
    expect(signatureBands(s1).length).toBe(32)
  })

  it('createFingerprintStore：Jaccard 判定与 LSH 索引同源；重复 add 幂等；空段不入库', () => {
    const store = createFingerprintStore()
    expect(store.addSegment('1:1', '林昭拔出刀，血溅了一地。沈砚站在一旁。')).toBe(true)
    expect(store.addSegment('1:1', '林昭拔出刀，血溅了一地。沈砚站在一旁。')).toBe(true) // 幂等
    expect(store.size()).toBe(1)
    expect(store.addSegment('2:1', '。。。')).toBe(false)
    const hits = store.findSimilarJaccard('林昭拔出刀，血溅了一地。沈砚站在一旁。', { threshold: 0.4 })
    expect(hits.length).toBe(1)
    expect(hits[0].id).toBe('1:1')
    expect(hits[0].jaccard).toBe(1)
    store.removeSegment('1:1')
    expect(store.size()).toBe(0)
  })

  it('crossChapterDuplicates：跨章重复段落被检出且只报一次', () => {
    const para = '林昭拔出刀，血溅了一地。沈砚站在一旁，没有说话。雨下得更大了。'
    const chapters = [
      { chapter: 1, text: para.repeat(2) },
      { chapter: 2, text: '完全不同的一段话，讲述别的事情。' + para.repeat(2) }
    ]
    const r = crossChapterDuplicates(chapters, { threshold: 0.4, limit: 10 })
    expect(r.hits.length).toBeGreaterThan(0)
    expect(r.hits[0].prevChapter).toBe(1)
    expect(r.truncated).toBe(false)
  })
})
