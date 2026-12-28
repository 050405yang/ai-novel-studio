/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * craft/sceneSim.ts —— 场景推演（P6，按 02 迁移计划「场景/事件推演」补上）。
 *
 * 确定性、只读、零模型：把章节正文按「时间转场 / 地点转场 / 段落」切成场景 beat，
 * 给出每场的出场人物、对话/冲突/转折信号、字数，并诊断静场景（无冲突）、过短过长、无人名等。
 * 用作导演「节拍板」的校验输入（哪一场太平/太长/没人物）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters } from '../consistency/novelChapters'

export interface SceneBeat {
  /** 全书场景序号（1 起，连续） */
  index: number
  chapter: number
  /** 本章第几场（1 起） */
  sceneInChapter: number
  title: string
  startOffset: number
  endOffset: number
  text: string
  wordCount: number
  /** 场景开头的时间提示（如「三日后」「当夜」），没有为 null */
  timeHint: string | null
  /** 场景开头的转场信号来源（time/marker/none） */
  boundaryBy: 'chapter-start' | 'time' | 'transition'
  cast: string[]
  hasDialogue: boolean
  hasConflict: boolean
  hasTurn: boolean
}

export interface SceneProblem {
  code: string
  level: 'warn' | 'info'
  chapter: number | null
  scene: number | null
  detail: string
}

export interface SceneSimResult {
  ok: true
  novelId: number
  scenes: SceneBeat[]
  byChapter: Array<{ chapter: number; scenes: number; words: number }>
  problems: SceneProblem[]
  report: string
}

export interface SceneSimOptions {
  chapter?: number
  cast?: string[]
}

/** 时间转场起头（句首）：翌日/次日/当夜/三日后/一个月后/清晨… */
const TIME_HINT = /^[\s“"「（(]*((?:翌日|次日|第二[天日]|当夜|当晚|入夜|当天|今夜|夜[里半]|深[夜夜]|清晨|黎明|拂晓|黄昏|傍晚|午后|正午|午[后时]|早上|上午|下午|晚上|天亮|天黑|半[个]?月后|数[日天]后|[一二三四五六七八九十百千万两]+(?:天|日|年|个月|月|个时辰|刻钟?)(?:之?后|前)|[0-9]+(?:天|日|年|个月)(?:之?后|前)|与此同时|另一边|同一时间))/

/** 转场起头（地点/移动）：不多用，只认明显开头 */
const TRANSITION_HINT = /^[\s“"「（(]*(?:回到|来到|抵达|走进|进了|出了|到了|赶往|奔赴|回到|折返|返回|离开)/

/** 对话信号（引号） */
const DIALOGUE = /[“"「『]/

/** 冲突/紧张信号 */
const CONFLICT = /(?:冷笑|咬牙|怒吼|大喝|嘶吼|杀|恨|怒|背叛|威胁|质问|喝[道问]|拍案|甩[袖手]|拳|一脚|巴掌|撕|抓[住紧]|逼近|拦[住下]|冷声|阴笑|嘲|讥|不服|反驳|争[吵执]|斗|打[了起]|血|伤|死|滚|滚开|不服气|竟敢|凭什[么么]|算什么东西|大[胆笑])/

/** 转折信号 */
const TURN = /(?:却|然而|但是|但|没想到|不料|谁知|谁料|突然|猛地|忽然|竟|居然|偏偏|没想到|不[料想]|竟然|原来|反[而倒]|偏偏)/

function countCjk(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) ?? []).length
}

function defaultCast(db: DatabaseSync, novelId: number): string[] {
  try {
    const rows = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
    return rows.map((r) => String(r.name ?? '').trim()).filter(Boolean)
  } catch {
    return []
  }
}

function castIn(text: string, names: string[]): string[] {
  return names.filter((n) => n.length > 0 && text.includes(n))
}

/** 段落拼接为一场的起始/结束偏移（保留原文空白，不业务修改原文）。 */
function buildSceneText(doc: string, from: number, to: number): string {
  return doc.slice(from, to).trim()
}

export function simulateScenes(
  db: DatabaseSync,
  novelId: number,
  options: SceneSimOptions = {}
): SceneSimResult {
  const chapters = loadOrderedNovelChapters(db, novelId).map((c, i) => ({
    number: i + 1,
    title: c.title,
    content: String(c.content ?? ''),
  }))
  const names = options.cast ?? defaultCast(db, novelId)
  const scenes: SceneBeat[] = []
  const problems: SceneProblem[] = []
  const byChapter: SceneSimResult['byChapter'] = []

  for (const ch of chapters) {
    if (options.chapter !== undefined && ch.number !== options.chapter) continue
    // 行偏移按原文逐字符扫描（兼容 \n / \r\n，避免 split 后按 length+1 累计在 CRLF 下错位）
    const offsets: Array<{ from: number; to: number }> = []
    {
      const src = ch.content
      let from = 0
      for (let i = 0; i <= src.length; i++) {
        const atEnd = i === src.length
        if (atEnd || src.charCodeAt(i) === 10) {
          const to = atEnd && src.length > from && src.charCodeAt(src.length - 1) !== 10 ? src.length : i
          const text = src.slice(from, to).replace(/\r$/, '')
          if (text.trim()) offsets.push({ from, to: from + text.length })
          from = i + 1
        }
      }
    }
    if (offsets.length === 0) continue

    // 按「段落(换行)」+ 转场句首 切场
    const blocks: Array<{ from: number; to: number }> = []
    let curFrom = offsets[0].from
    let prevTo = offsets[0].to
    let count = 0
    const flush = (to: number): void => {
      if (count > 0) blocks.push({ from: curFrom, to })
    }
    for (let i = 0; i < offsets.length; i++) {
      const ln = offsets[i]
      const trimmed = ch.content.slice(ln.from, ln.to).trim()
      if (i === 0) {
        prevTo = ln.to
        count = 1
        continue
      }
      const startsNew = TIME_HINT.test(trimmed) || TRANSITION_HINT.test(trimmed)
      if (startsNew) {
        flush(prevTo)
        curFrom = ln.from
        count = 1
      } else {
        count += 1
      }
      prevTo = ln.to
    }
    flush(prevTo)

    let sceneInChapter = 0
    for (const b of blocks) {
      const text = buildSceneText(ch.content, b.from, b.to)
      if (!text) continue
      sceneInChapter += 1
      // 场景自己的首行（时间提示 / 转场来源以它为准）
      const ownFirst = text.split(/\r?\n/)[0]?.trim() ?? ''
      const ownTime = TIME_HINT.exec(ownFirst)
      const cast = castIn(text, names)
      const hasDialogue = DIALOGUE.test(text)
      const hasConflict = CONFLICT.test(text)
      const hasTurn = TURN.test(text)
      const wordCount = countCjk(text)
      const index = scenes.length + 1
      scenes.push({
        index,
        chapter: ch.number,
        sceneInChapter,
        title: ch.title,
        startOffset: b.from,
        endOffset: b.to,
        text,
        wordCount,
        timeHint: ownTime ? ownTime[1] : null,
        boundaryBy: sceneInChapter === 1 ? 'chapter-start' : ownTime ? 'time' : 'transition',
        cast,
        hasDialogue,
        hasConflict,
        hasTurn,
      })
      if (!hasConflict && !hasDialogue) {
        problems.push({ code: 'SCENE_NO_CONFLICT', level: 'info', chapter: ch.number, scene: index, detail: `第${ch.number}章第${sceneInChapter}场无对话无冲突信号（静场）——确认是否需要戏剧张力` })
      }
      if (!cast.length && names.length > 0) {
        problems.push({ code: 'SCENE_NO_CAST', level: 'info', chapter: ch.number, scene: index, detail: `第${ch.number}章第${sceneInChapter}场未出现已知人物` })
      }
      if (wordCount > 3000) {
        problems.push({ code: 'SCENE_LONG', level: 'warn', chapter: ch.number, scene: index, detail: `第${ch.number}章第${sceneInChapter}场约 ${wordCount} 字偏长——考虑拆场或压缩` })
      }
      if (wordCount > 0 && wordCount < 80) {
        problems.push({ code: 'SCENE_SHORT', level: 'info', chapter: ch.number, scene: index, detail: `第${ch.number}章第${sceneInChapter}场仅 ${wordCount} 字偏短` })
      }
      if (!hasTurn && sceneInChapter > 0 && wordCount >= 200) {
        problems.push({ code: 'SCENE_NO_TURN', level: 'info', chapter: ch.number, scene: index, detail: `第${ch.number}章第${sceneInChapter}场没有明显转折信号（却/然而/突然/不料）` })
      }
    }
    byChapter.push({ chapter: ch.number, scenes: sceneInChapter, words: countCjk(ch.content) })
  }

  const lines = [
    `场景推演：共 ${scenes.length} 场` + (options.chapter !== undefined ? `（第 ${options.chapter} 章）` : ''),
    ...byChapter.map((b) => `  第${b.chapter}章：${b.scenes} 场 / ${b.words} 字符`),
    ...problems.slice(0, 30).map((p) => `  [${p.level}] ${p.detail}`),
  ]
  return { ok: true, novelId, scenes, byChapter, problems, report: lines.join('\n') }
}
