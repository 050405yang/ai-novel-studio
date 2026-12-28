// P17-5B：检索后端抽象（TF-IDF 默认，Embedding 预留升级位）
export interface RetrievalDoc {
  id: number
  title: string
  content: string
}

export interface SearchHit {
  id: number
  title: string
  content: string
  score: number
}

export interface Retriever {
  index(docs: RetrievalDoc[]): Promise<void>
  search(query: string, topK: number): Promise<SearchHit[]>
  status(): { backend: 'tfidf' | 'embedding' | 'hybrid'; indexed: number; degraded?: boolean }
}

// 中文 bigram + 英文单词 分词（零依赖）
function tokenize(text: string): string[] {
  const out: string[] = []
  const cleaned = text.replace(/\s+/g, ' ').trim()
  // 英文/数字单词
  for (const w of cleaned.match(/[a-zA-Z0-9_]{2,}/g) ?? []) out.push(w.toLowerCase())
  // 中文 bigram
  const cn = cleaned.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < cn.length - 1; i++) out.push(cn.slice(i, i + 2))
  return out
}

// ---------- TF-IDF 检索器（默认，零依赖） ----------
export class TfidfRetriever implements Retriever {
  private docs: Array<{ id: number; title: string; content: string; tf: Map<string, number>; norm: number }> = []
  private df = new Map<string, number>()

  index(docs: RetrievalDoc[]): Promise<void> { this.indexNow(docs); return Promise.resolve() }
  indexNow(docs: RetrievalDoc[]): void {
    this.docs = []
    this.df = new Map()
    for (const d of docs) {
      const tf = new Map<string, number>()
      for (const t of tokenize(d.title + ' ' + d.content.slice(0, 4000))) {
        tf.set(t, (tf.get(t) ?? 0) + 1)
      }
      let norm = 0
      for (const [t, f] of tf) {
        norm += f * f
        // 单遍累计文档频率（此前按「词表 × 文档数」逐词扫全部文档；800 条摘要索引 ~60ms）
        this.df.set(t, (this.df.get(t) ?? 0) + 1)
      }
      this.docs.push({ id: d.id, title: d.title, content: d.content, tf, norm: Math.sqrt(norm) || 1 })
    }
  }

  search(query: string, topK: number): Promise<SearchHit[]> { return Promise.resolve(this.searchNow(query, topK)) }
  searchNow(query: string, topK: number): SearchHit[] {
    const qTerms = tokenize(query)
    if (qTerms.length === 0 || this.docs.length === 0) return []
    const N = this.docs.length
    const qf = new Map<string, number>()
    for (const t of qTerms) qf.set(t, (qf.get(t) ?? 0) + 1)
    const qWeights: Array<[string, number]> = []
    for (const [t, f] of qf) {
      const df = this.df.get(t)
      if (!df) continue
      const idf = Math.log((N + 1) / (df + 1)) + 1
      qWeights.push([t, f * idf * idf])
    }
    if (qWeights.length === 0) return []
    const qNorm = Math.sqrt([...qf.values()].reduce((a, b) => a + b * b, 0))
    const scored: Array<{ hit: SearchHit; score: number }> = []
    for (const d of this.docs) {
      let dot = 0
      for (const [t, w] of qWeights) dot += w * (d.tf.get(t) ?? 0)
      if (dot > 0) {
        scored.push({
          hit: { id: d.id, title: d.title, content: d.content.slice(0, 800), score: dot / (qNorm * d.norm) },
          score: dot / d.norm
        })
      }
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, topK).map((s) => s.hit)
  }

  status(): { backend: 'tfidf'; indexed: number } {
    return { backend: 'tfidf', indexed: this.docs.length }
  }
}

// ---------- Embedding 检索器（预留升级位：SiliconFlow bge-m3 / OpenAI text-embedding-3） ----------
export interface EmbeddingProvider {
  embed(texts: string[]): Promise<number[][]>
}

export class EmbeddingRetriever implements Retriever {
  constructor(private provider: EmbeddingProvider) { void this.provider }
  async index(_docs: RetrievalDoc[]): Promise<void> {
    throw new Error('EmbeddingRetriever: 预留实现位（需配置 SiliconFlow/OpenAI embedding key）')
  }
  async search(_query: string, _topK: number): Promise<SearchHit[]> {
    return []
  }
  status(): { backend: 'embedding'; indexed: number } {
    return { backend: 'embedding', indexed: 0 }
  }
}

// ---------- 工厂：按设置选择后端（默认 TF-IDF；有 embedding provider 则升级） ----------
export function createRetriever(backend: 'tfidf' | 'embedding', provider?: EmbeddingProvider): Retriever {
  if (backend === 'embedding' && provider) return new EmbeddingRetriever(provider)
  return new TfidfRetriever()
}

// ---------- 可选混合检索（P1 熔炼）：TF-IDF 关键词 + 可注入 embedding，RRF 融合；失败自动降级关键词 ----------
export interface HybridHit extends SearchHit {
  sources: Array<'keyword' | 'semantic'>
}

function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0
    const y = Number(b[i]) || 0
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (!na || !nb) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** RRF（倒数排名融合）：关键词前 k + 语义前 k 去重，sources 标命中来源；同分关键词优先。 */
export function fuseHybridRanks(
  keyword: SearchHit[],
  semantic: SearchHit[],
  { limit = 10, rrfK = 60 }: { limit?: number; rrfK?: number } = {}
): HybridHit[] {
  const map = new Map<number, HybridHit & { rrf: number }>()
  const add = (hits: SearchHit[], source: 'keyword' | 'semantic'): void => {
    hits.forEach((h, idx) => {
      const cur = map.get(h.id) ?? { ...h, score: 1, sources: [] as Array<'keyword' | 'semantic'>, rrf: 0 }
      cur.rrf += 1 / (rrfK + idx + 1)
      if (!cur.sources.includes(source)) cur.sources.push(source)
      if (h.score > cur.score) cur.score = h.score
      map.set(h.id, cur)
    })
  }
  add(keyword, 'keyword')
  add(semantic, 'semantic')
  return [...map.values()]
    .map((x) => ({ ...x, score: Number(x.rrf.toFixed(4)) }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, Math.max(0, limit))
    .map(({ rrf: _rrf, ...rest }) => rest as HybridHit)
}

/** 可选混合检索器：一个 provider 时同时召回关键词与语义；embedding 失败/维度异常/超时降级为纯关键词。 */
export class HybridRetriever implements Retriever {
  private keyword = new TfidfRetriever()
  private docs: RetrievalDoc[] = []
  private vectors: number[][] | null = null
  private degraded = false

  constructor(private provider?: EmbeddingProvider, private timeoutMs = 8000) {}

  index(docs: RetrievalDoc[]): Promise<void> {
    this.docs = docs
    this.vectors = null
    return this.keyword.index(docs)
  }

  private async ensureVectors(): Promise<number[][] | null> {
    if (!this.provider) return null
    if (this.vectors) return this.vectors
    if (this.docs.length === 0) return []
    const work = this.provider.embed(this.docs.map((d) => `${d.title}\n${d.content}`.slice(0, 2000)))
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('embedding timeout')), this.timeoutMs)
    })
    const vecs = await Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer) })
    if (!Array.isArray(vecs) || vecs.length !== this.docs.length) throw new Error('embedding dims mismatch')
    const dim = Array.isArray(vecs[0]) ? vecs[0].length : 0
    if (!dim || vecs.some((v) => !Array.isArray(v) || v.length !== dim)) throw new Error('embedding dims mismatch')
    this.vectors = vecs.map((v) => v.map(Number))
    return this.vectors
  }

  search(query: string, topK: number): Promise<SearchHit[]> {
    return this.searchNow(query, topK)
  }

  async searchNow(query: string, topK: number): Promise<HybridHit[]> {
    const q = String(query ?? '').trim()
    if (!q || !Number.isFinite(topK) || topK <= 0) return []
    const kw = this.keyword.searchNow(q, Math.max(topK * 3, topK))
    if (!this.provider || this.docs.length === 0) return kw.map((h) => ({ ...h, sources: ['keyword'] as Array<'keyword' | 'semantic'> }))
    try {
      const vectors = await this.ensureVectors()
      if (!vectors) return kw.map((h) => ({ ...h, sources: ['keyword'] as Array<'keyword' | 'semantic'> }))
      const qv = (await this.provider.embed([q]))?.[0]
      if (!Array.isArray(qv) || !qv.length) throw new Error('query embedding invalid')
      const semantic: SearchHit[] = this.docs
        .map((d, i) => ({ id: d.id, title: d.title, content: d.content.slice(0, 800), score: cosine(qv, vectors[i]) }))
        .filter((h) => h.score > 0.05)
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(topK * 3, topK))
      this.degraded = false
      return fuseHybridRanks(kw, semantic, { limit: topK })
    } catch {
      this.degraded = true
      return kw.map((h) => ({ ...h, sources: ['keyword'] as Array<'keyword' | 'semantic'> }))
    }
  }

  status(): { backend: 'hybrid'; indexed: number; degraded?: boolean } {
    return { backend: 'hybrid', indexed: this.docs.length, ...(this.degraded ? { degraded: true } : {}) }
  }
}

export function createHybridRetriever(provider?: EmbeddingProvider): HybridRetriever {
  return new HybridRetriever(provider)
}
