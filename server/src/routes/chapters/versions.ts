// 章节执行路由：版本历史 / 快照 / 详情 / diff / 恢复
import type { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { diffLines } from '../../services/diff'
import { commitChapterSave } from '../../services/chapterSave'
import { countCJKChars } from '../../services/shared/text'
import { persistSnapshotVersion } from '../../services/chapterGeneration/persistence'
import { readVersionWords } from '../../services/versionWords'
import { VERSION_ROLES, listVersionArchive, updateVersionMeta, pruneChapterVersions } from '../../services/versionArchive'
import { advanceStageSafely } from '../../services/settle/stage'
import { maybeAutoSettle } from '../../services/settle/settleRunner'

class VersionRestoreError extends Error {
  constructor(readonly status: 400 | 404, message: string) { super(message) }
}

export function registerChapterVersionRoutes(router: Router, db: DatabaseSync): void {
  const snapshotLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  // ---------- A3 版本历史 ----------
  router.get('/:novelId/chapters/:chapterId/versions', (req, res, next) => {
    try {
    const chapterId = Number(req.params.chapterId)
    const novelId = Number(req.params.novelId)
    const role = typeof req.query.role === 'string' && VERSION_ROLES.includes(req.query.role as never) ? (req.query.role as never) : undefined
    let archive
    try {
      archive = listVersionArchive(db, novelId, chapterId, { role })
    } catch (err) {
      if ((err as { status?: number }).status === 404) {
        res.status(404).json({ error: 'chapter not found' })
        return
      }
      throw err
    }
    res.json({
      versions: archive.versions.map((v) => ({
        id: v.id,
        note: v.note,
        role: v.role,
        pinned: v.pinned,
        createdAt: v.createdAt,
        wordCount: v.wordCount,
        preview: v.preview
      })),
      counts: archive.counts
    })
    } catch (err) {
      next(err)
    }
  })

  // P2-13：草稿区/选定稿标签与置顶（只改版本元数据，不动正文）
  router.patch('/:novelId/chapters/:chapterId/versions/:versionId', snapshotLimit, (req, res, next) => {
    try {
      const novelId = Number(req.params.novelId)
      const chapterId = Number(req.params.chapterId)
      const versionId = Number(req.params.versionId)
      if (![novelId, chapterId, versionId].every((n) => Number.isSafeInteger(n) && n > 0)) {
        res.status(400).json({ error: 'novelId/chapterId/versionId 必须为正整数' })
        return
      }
      const input = z.object({
        role: z.enum(VERSION_ROLES).optional(),
        pinned: z.boolean().optional(),
        note: z.string().max(200).optional()
      }).parse(req.body ?? {})
      try {
        res.json(updateVersionMeta(db, novelId, chapterId, versionId, input))
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status === 404) { res.status(404).json({ error: 'version not found' }); return }
        if (status === 400) { res.status(400).json({ error: (err as Error).message }); return }
        throw err
      }
    } catch (err) {
      next(err)
    }
  })

  // P2-13：保留策略清理（pinned / selected / 修订提案与已接受版本永不自动删除）
  router.post('/:novelId/chapters/:chapterId/versions/prune', snapshotLimit, (req, res, next) => {
    try {
      const novelId = Number(req.params.novelId)
      const chapterId = Number(req.params.chapterId)
      if (![novelId, chapterId].every((n) => Number.isSafeInteger(n) && n > 0)) {
        res.status(400).json({ error: 'novelId/chapterId 必须为正整数' })
        return
      }
      const input = z.object({
        keepSnapshots: z.number().int().min(1).max(200).optional(),
        keepCandidates: z.number().int().min(0).max(100).optional()
      }).parse(req.body ?? {})
      try {
        res.json(pruneChapterVersions(db, novelId, chapterId, input))
      } catch (err) {
        if ((err as { status?: number }).status === 404) { res.status(404).json({ error: 'chapter not found' }); return }
        throw err
      }
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/chapters/:chapterId/versions', snapshotLimit, (req, res, next) => {
    try {
      const chapterId = Number(req.params.chapterId)
      const novelId = Number(req.params.novelId)
      const input = z.object({ note: z.string().max(200).optional().default('手动快照'), content: z.string().max(500_000).optional() }).parse(req.body)
      const chapter = db
        .prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?')
        .get(chapterId, novelId) as { content: string } | undefined
      if (!chapter) {
        res.status(404).json({ error: 'chapter not found' })
        return
      }
      const role = z.enum(VERSION_ROLES).optional().parse(req.body?.role) ?? 'snapshot'
      const versionId = persistSnapshotVersion(db, chapterId, input.content ?? chapter.content, input.note, role)
      res.status(201).json({ versionId })
    } catch (err) {
      next(err)
    }
  })

  // ---------- P20（U1）：版本详情 / 恢复 ----------
  router.get('/:novelId/chapters/:chapterId/versions/:versionId', (req, res, next) => {
    try {
      const chapterId = Number(req.params.chapterId)
      const novelId = Number(req.params.novelId)
      const versionId = Number(req.params.versionId)
      const row = db
        .prepare(`SELECT v.id, v.content, v.note, v.created_at AS createdAt
          FROM chapter_version v JOIN chapter c ON c.id = v.chapter_id
          WHERE v.id = ? AND v.chapter_id = ? AND c.novel_id = ?`)
        .get(versionId, chapterId, novelId) as { id: number; content: string; note: string; createdAt: string } | undefined
      if (!row) {
        res.status(404).json({ error: 'version not found' })
        return
      }
      // v0.17.0（审查 M5）：单版本详情与列表端点字段一致（此前 created_at 直出）
      res.json({ version: row })
    } catch (err) {
      next(err)
    }
  })

  // ---------- v0.24.2（F3）：版本 diff（行级对比「版本 vs 当前」——恢复前检视） ----------
  router.get('/:novelId/chapters/:chapterId/versions/:versionId/diff', (req, res, next) => {
    try {
      const chapterId = Number(req.params.chapterId)
      const novelId = Number(req.params.novelId)
      const versionId = Number(req.params.versionId)
      const row = db
        .prepare(`SELECT v.id, v.content, v.note, v.created_at AS createdAt, c.content AS currentContent
          FROM chapter_version v JOIN chapter c ON c.id = v.chapter_id
          WHERE v.id = ? AND v.chapter_id = ? AND c.novel_id = ?`)
        .get(versionId, chapterId, novelId) as { id: number; content: string; note: string; createdAt: string; currentContent: string } | undefined
      if (!row) {
        res.status(404).json({ error: 'version not found' })
        return
      }
      const diff = diffLines(row.content, row.currentContent)
      res.json({ versionId: row.id, note: row.note, createdAt: row.createdAt, ...diff })
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/chapters/:chapterId/versions/:versionId/restore', snapshotLimit, (req, res, next) => {
    try {
      const protocol = z.object({ expectedContent: z.string(), operationId: z.string().min(1).max(200) }).parse(req.body)
      const chapterId = Number(req.params.chapterId)
      const novelId = Number(req.params.novelId)
      const versionId = Number(req.params.versionId)
      // 同一事务内首次恢复只查一次来源，回执重放允许该版本已按保留策略清理。
      const loadVersion = () => {
        const row = db
          .prepare('SELECT content FROM chapter_version WHERE id = ? AND chapter_id = ?')
          .get(versionId, chapterId) as { content: string } | undefined
        if (!row) throw new VersionRestoreError(404, 'version not found')
        if (!row.content.trim()) throw new VersionRestoreError(400, '不能恢复空正文版本')
        return row
      }
      let changed = false
      const result = commitChapterSave(db, novelId, chapterId, protocol, { kind: 'restore', versionId, ...protocol }, () => {
        const row = loadVersion()
        const restoredWordCount = countCJKChars(row.content)
        const current = db
          .prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?')
          .get(chapterId, novelId) as { content: string }
        changed = current.content !== row.content
        if (current.content.trim()) {
          persistSnapshotVersion(db, chapterId, current.content, '恢复前快照')
        }
        // 整章覆盖时还原该版本的计数，未知来源不推定为 AI 或人工。
        const counts = readVersionWords(db, chapterId, versionId, row.content)
        // 和正文保存一致，新文本回到已写。同文恢复只还原来源，不撤销审核或重新提取。
        db.prepare(
          `UPDATE chapter SET content = ?, word_count = ?, ai_words = ?, human_words = ?,
            status = CASE WHEN ? THEN 'written' ELSE status END, updated_at = datetime('now')
            WHERE id = ? AND novel_id = ?`
        ).run(row.content, restoredWordCount, counts.ai, counts.human, Number(changed), chapterId, novelId)
      }, loadVersion)
      if (changed && !result.replayed) {
        try {
          advanceStageSafely(db, chapterId, 'drafted', { by: 'restore' })
          maybeAutoSettle(db, novelId, chapterId)
        } catch { /* 阶段守卫失败不阻断版本恢复 */ }
      }
      res.json({ ...result, content: result.currentContent, wordCount: countCJKChars(result.currentContent) })
    } catch (err) {
      if (err instanceof VersionRestoreError) {
        res.status(err.status).json({ error: err.message })
        return
      }
      next(err)
    }
  })
}
