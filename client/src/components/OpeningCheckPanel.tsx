import { useId, useState } from 'react'
import { OPENING_STYLES, type OpeningStyle, type OpeningChapterOption } from '../../../shared/src/openingCheck'
import './opening-check.css'

export interface OpeningChoice {
  openingStyle?: OpeningStyle
  chapterIds: number[]
  expectConflict: boolean
  expectPower: boolean
}

const QUESTIONS: Record<OpeningStyle | 'default', string> = {
  default: '读完这一章，读者知道主角想做什么、被什么挡住了吗？',
  'slow-ensemble': '找出一个改变关系的小动作。下次见面时，谁会因此换一种态度？',
  'suspense-emotion': '哪句话有第二层意思？在揭晓前，读者能找到一处让人起疑的细节吗？',
  'real-no-power': '主角得在什么利益和什么代价之间做选择？试着把代价写成一件具体的事。'
}

interface Props {
  chapters: OpeningChapterOption[]
  value: OpeningChoice
  onChange: (value: OpeningChoice) => void
}

export function OpeningCheckPanel({ chapters, value, onChange }: Props): React.JSX.Element {
  const group = useId()
  const [search, setSearch] = useState('')
  const { openingStyle, chapterIds } = value
  const custom = chapterIds.length > 0
  const selected = chapters.filter(c => chapterIds.includes(c.id))
  const visible = custom ? selected : chapters.slice(0, 3)
  const chooseStyle = (style?: OpeningStyle): void => {
    const defaults = style ? OPENING_STYLES[style] : { expectConflict: true, expectPower: true }
    onChange({ chapterIds, openingStyle: style, expectConflict: defaults.expectConflict, expectPower: defaults.expectPower })
  }
  const toggle = (id: number): void => {
    // 已清空或删除的章节不占名额。作者主动改选前仍保留自选状态，避免回退到默认章节。
    const ids = new Set(selected.map(c => c.id))
    if (!ids.delete(id) && ids.size < 3) ids.add(id)
    onChange({ ...value, chapterIds: chapters.filter(c => ids.has(c.id)).map(c => c.id) })
  }
  return (
    <fieldset className="opening-check" data-testid="opening-check">
      <legend>这次想检查什么？</legend>
      <details className="opening-check-range">
        <summary>
          {custom ? '自选' : '默认读前 3 章有正文的章节'}
          {visible.length > 0 && ' · ' + visible.map(c => '第' + c.chapterNo + '章').join('、')}
          <span className="opening-check-action">换章节</span>
        </summary>
        <p>可勾选 1～3 章，按书中顺序检查。空章会跳过，少于 3 章不扣分。清空选择可恢复默认。</p>
        {chapters.length > 8 && (
          <input type="search" aria-label="按章号或标题查找" placeholder="按章号或标题查找" value={search} onChange={event => setSearch(event.target.value)} />
        )}
        <div className="opening-check-chapters">
          {chapters.map(c => {
            const checked = chapterIds.includes(c.id)
            const name = '第' + c.chapterNo + '章 ' + c.title
            if (!checked && chapters.length > 8 && !name.includes(search.trim())) return null
            return (
              <label className="opening-check-chapter" key={c.id}>
                <input type="checkbox" checked={checked} disabled={!checked && selected.length >= 3} onChange={() => toggle(c.id)} />
                <span>{name}</span>
              </label>
            )
          })}
        </div>
        <div className="opening-check-row">
          <span role="status">{selected.length === 3 ? '已选满 3 章，取消一章后可再选。' : '已自选 ' + selected.length + ' 章'}</span>
          <button type="button" className="sm" disabled={!custom && !search} onClick={() => { setSearch(''); onChange({ ...value, chapterIds: [] }) }}>恢复默认章节</button>
        </div>
      </details>
      <div className="opening-check-row" role="radiogroup" aria-label="开篇写法">
        <label><input type="radio" name={group} checked={!openingStyle} onChange={() => chooseStyle()} />常规</label>
        {(Object.keys(OPENING_STYLES) as OpeningStyle[]).map(style => (
          <label key={style}><input type="radio" name={group} checked={openingStyle === style} onChange={() => chooseStyle(style)} />{OPENING_STYLES[style].label}</label>
        ))}
      </div>
      <p className="opening-check-question">{QUESTIONS[openingStyle ?? 'default']}</p>
      <div className="opening-check-row">
        <label><input data-testid="golden-conflict" type="checkbox" checked={value.expectConflict} onChange={e => onChange({ ...value, expectConflict: e.target.checked })} />开篇需要直接冲突</label>
        <label><input data-testid="golden-power" type="checkbox" checked={value.expectPower} onChange={e => onChange({ ...value, expectPower: e.target.checked })} />主角有特殊能力</label>
      </div>
      <p>{openingStyle === 'slow-ensemble' && '对话和章末钩子仅供参考，不计入待修。'}可以手动调整。关键词可能漏掉暗线，也可能误判。仅影响本次复核，不改正文。</p>
    </fieldset>
  )
}
