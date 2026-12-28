import type { DatabaseSync } from 'node:sqlite'
import type { DailyWritingGoal } from '../../../shared/src/types'

/** 仅在 commitChapterSave 去重、比对成功后的事务内调用。先计分，再写正文并由触发器抬峰值。 */
export function writeWithDailyGrowth(
  db: DatabaseSync, novelId: number, chapterId: number, before: number, after: number, inserted: number,
  write: () => void
): void {
  if (inserted > 0 && after > before) {
    const row = db.prepare(`SELECT d.today, g.target, coalesce(p.words, 0) AS peak
      FROM writing_goal g CROSS JOIN writing_local_day d
      LEFT JOIN writing_chapter_peak p ON p.chapter_id = ? AND p.day = d.today
      WHERE g.novel_id = ?`).get(chapterId, novelId) as { today: string; target: number; peak: number } | undefined
    if (row) {
      db.prepare('INSERT INTO writing_save_day(singleton, day) VALUES (1, ?)').run(row.today)
      const growth = Math.min(inserted, after - Math.max(before, row.peak))
      if (growth > 0) {
        db.prepare(`INSERT INTO writing_day(novel_id, day, target, words) VALUES (?, ?, ?, ?)
          ON CONFLICT(novel_id, day) DO UPDATE SET words = words + excluded.words, target = excluded.target`)
          .run(novelId, row.today, row.target, growth)
      }
      write()
      db.prepare('DELETE FROM writing_save_day WHERE singleton = 1').run()
      return
    }
  }
  write()
}

function localDay(db: DatabaseSync): string {
  return (db.prepare('SELECT today FROM writing_local_day').get() as { today: string }).today
}

export function getDailyGoal(db: DatabaseSync, novelId: number, date = localDay(db)): DailyWritingGoal {
  const current = db.prepare(`SELECT d.today AS date, date(d.today, '-1 day') AS yesterday,
      g.target, coalesce(w.words, 0) AS todayWords
    FROM (SELECT ? AS today) d
    LEFT JOIN writing_goal g ON g.novel_id = ?
    LEFT JOIN writing_day w ON w.novel_id = g.novel_id AND w.day = d.today`).get(date, novelId) as {
    date: string; yesterday: string; target: number | null; todayWords: number
  }
  const { target, todayWords } = current
  if (target === null) return { date, target, todayWords: 0, streak: 0 }
  let streak = todayWords >= target ? 1 : 0
  let expected = current.yesterday
  // 按主键从昨天倒读到首个缺日或未达标日。按公历逐日倒退，避开夏令时和本地午夜偏差。
  const previous = db.prepare(`SELECT day, date(day, '-1 day') AS previousDay, words >= target AS reached
    FROM writing_day WHERE novel_id = ? AND day < ? ORDER BY day DESC`)
  for (const row of previous.iterate(novelId, date)) {
    if (!row.reached || row.day !== expected) break
    streak++
    expected = String(row.previousDay)
  }
  return { date, target, todayWords, streak }
}

export function setDailyGoal(db: DatabaseSync, novelId: number, target: number | null): DailyWritingGoal {
  db.exec('BEGIN IMMEDIATE')
  try {
    const date = localDay(db)
    if (target === null) {
      db.prepare('DELETE FROM writing_goal WHERE novel_id = ?').run(novelId)
    } else {
      db.prepare(`INSERT INTO writing_goal(novel_id, target) VALUES (?, ?)
        ON CONFLICT(novel_id) DO UPDATE SET target = excluded.target`).run(novelId, target)
      db.prepare(`UPDATE writing_day SET target = ?
        WHERE novel_id = ? AND day = ?`).run(target, novelId, date)
    }
    const result = getDailyGoal(db, novelId, date)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
