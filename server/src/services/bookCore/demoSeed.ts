import type { DatabaseSync } from 'node:sqlite'
import {
  DEMO_TITLE, DEMO_NOVEL, DEMO_CHAPTERS, DEMO_CONTRACT_PARTS, DEMO_WORLD_ENTRIES, DEMO_WORLD_FACTS,
  DEMO_CHARACTERS, DEMO_RELATIONS, DEMO_VOLUME_PLAN, DEMO_CHAPTER_OUTLINES
} from '../../data/demoNovel'
import { saveContractPart } from './contracts'
import { saveLengthPolicy } from './contracts'

function hanCount(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}

export function seedDemoNovel(db: DatabaseSync): { novelId: number; title: string } {
  db.exec('BEGIN')
  try {
    const n = db
      .prepare("INSERT INTO novel (title, inspiration, status, genre, framing_json, guidance) VALUES (?, ?, 'draft', ?, ?, ?)")
      .run(
        DEMO_NOVEL.title, DEMO_NOVEL.inspiration, DEMO_NOVEL.genre,
        JSON.stringify(DEMO_NOVEL.framing), DEMO_NOVEL.guidance
      )
    const novelId = Number(n.lastInsertRowid)
    db.prepare('INSERT INTO world (novel_id, manual_json, factions_json) VALUES (?, ?, ?)').run(
      novelId,
      JSON.stringify({ 物忆: '触碰旧物可读取残留情感记忆，每次读取消耗精神', 临江古玩街: '临江老城旧货集散地，黄昏灯笼亮起' }),
      JSON.stringify([{ name: '陈记漆器铺', desc: '城南老字号漆器铺，三十年前铺址在城北', stance: '知情但有所保留' }])
    )
    for (const part of DEMO_CONTRACT_PARTS) {
      saveContractPart(db, novelId, part.key, { body: part.body, state: part.state })
    }
    saveLengthPolicy(db, novelId, { target: 2000, min: 1800, max: 3200 })

    const volId = Number(
      db.prepare('INSERT INTO volume (novel_id, title, order_index, strategy_json) VALUES (?, ?, 0, ?)').run(
        novelId, DEMO_VOLUME_PLAN.title,
        JSON.stringify({ theme: '古玩街入局与调包案第一层真相', coreConflict: '林默追查真相 vs 幕后势力掩盖', chaptersPerVolume: 12 })
      ).lastInsertRowid
    )
    db.prepare(
      `INSERT INTO volume_plan (volume_id, sections_json, timeline_json, state, version, updated_at)
       VALUES (?, ?, ?, ?, 1, datetime('now'))`
    ).run(volId, JSON.stringify(DEMO_VOLUME_PLAN.sections), JSON.stringify(DEMO_VOLUME_PLAN.timeline), DEMO_VOLUME_PLAN.state)

    const entryIdByName = new Map<string, number>()
    for (const e of DEMO_WORLD_ENTRIES) {
      const rid = db
        .prepare(
          `INSERT INTO world_entry (novel_id, name, type, aliases_json, description, status, first_chapter, tags_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
        )
        .run(novelId, e.name, e.type, JSON.stringify(e.aliases), e.description, e.status, e.firstChapter, JSON.stringify(e.tags))
      entryIdByName.set(e.name, Number(rid.lastInsertRowid))
    }

    const chapterIds: number[] = []
    for (let i = 0; i < DEMO_CHAPTERS.length; i++) {
      const ch = DEMO_CHAPTERS[i]
      const words = hanCount(ch.content)
      const rid = db
        .prepare(
          `INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, word_count, ai_words, stage, stage_history_json)
           VALUES (?, ?, ?, ?, '{}', ?, 'written', ?, ?, 'drafted', ?)`
        )
        .run(
          novelId, volId, ch.title, ch.summary, ch.content, words, words,
          JSON.stringify([{ from: 'planned', to: 'drafted', at: new Date().toISOString(), by: 'demo-seed' }])
        )
      const chapterId = Number(rid.lastInsertRowid)
      chapterIds.push(chapterId)
      const out = DEMO_CHAPTER_OUTLINES[i]
      if (out) {
        db.prepare(
          `INSERT INTO chapter_outline (chapter_id, locator_json, units_json, state, version, updated_at)
           VALUES (?, ?, ?, ?, 1, datetime('now'))`
        ).run(chapterId, JSON.stringify(out.locator), JSON.stringify(out.units), out.state)
      }
      const f = [
        { content: '夹层铜片刻着「丙辰」，指向三十年前', status: 'laid' },
        { content: '怀表表盖内侧的地址暗语「城北库房，东三排」', status: 'laid' },
        { content: '黑伞人所持铜铃与楠木盒云纹同源', status: 'laid' }
      ][i]
      db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, ?, 'laid')").run(novelId, chapterId, f.content)
    }

    for (const f of DEMO_WORLD_FACTS) {
      db.prepare('INSERT INTO world_fact (novel_id, entry_id, chapter_id, fact, evidence_quote) VALUES (?, ?, ?, ?, ?)').run(
        novelId, entryIdByName.get(f.entry) ?? null, chapterIds[Math.min(f.chapter - 1, chapterIds.length - 1)] ?? null, f.fact, f.evidenceQuote
      )
    }

    const charIdByName = new Map<string, number>()
    for (const c of DEMO_CHARACTERS) {
      const rid = db
        .prepare(
          `INSERT INTO character (novel_id, name, status, profile_json, aliases_json, role_type, appearance, personality, goal, weakness, background, arc_json, voice, first_chapter, importance, tags_json)
           VALUES (?, ?, 'roster', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          novelId, c.name, JSON.stringify({ role: c.roleType, identity: c.roleType, personality: c.personality, goal: c.goal, weakness: c.weakness }),
          JSON.stringify(c.aliases), c.roleType, c.appearance, c.personality, c.goal, c.weakness, c.background,
          JSON.stringify(c.arc), c.voice, c.firstChapter, c.importance, JSON.stringify(c.tags)
        )
      charIdByName.set(c.name, Number(rid.lastInsertRowid))
    }
    for (const r of DEMO_RELATIONS) {
      const fromId = charIdByName.get(r.from)
      const toId = charIdByName.get(r.to)
      if (!fromId || !toId) continue
      db.prepare('INSERT INTO character_relation (novel_id, from_id, to_id, relation, note, since_chapter) VALUES (?, ?, ?, ?, ?, ?)').run(
        novelId, fromId, toId, r.relation, r.note, r.sinceChapter
      )
    }
    db.exec('COMMIT')
    return { novelId, title: DEMO_TITLE }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
