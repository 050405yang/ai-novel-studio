import { useId, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  getWritingPractice, PRACTICE_GENRES, PRACTICE_STAGES, suggestPracticeGenre,
  type PracticeGenre, type PracticeStage
} from '../workspace/writingPractice'
import './writing-practice.css'
import { PracticeScratchPad } from './PracticeScratchPad'
import { usePracticeScratch } from './usePracticeScratch'
import './practice-scratch.css'

export interface PracticeChoice {
  novelId: number
  open: boolean
  stage: PracticeStage
  genre?: PracticeGenre
}

interface WritingPracticeProps {
  novelId: number
  initialStage: PracticeStage
  selection?: [PracticeChoice | undefined, (next: PracticeChoice) => void]
}

export function WritingPracticeCard({ novelId, initialStage, selection }: WritingPracticeProps): React.JSX.Element {
  const scratch = usePracticeScratch(novelId)
  const id = useId()
  const client = useQueryClient()
  const local = useState<PracticeChoice>()
  const [current, choose] = selection ?? local
  const choice: PracticeChoice = current?.novelId === novelId ? current : { novelId, open: false, stage: initialStage }
  const { open, stage, genre } = choice
  const toggle = (): void => {
    // 只在首次打开时读取本书已有缓存，切章或折叠不会覆盖手选方向。
    if (!open && !genre) {
      const detail = client.getQueryData<{ novel?: { genre?: string } }>(['novel', novelId])
      choose({ ...choice, open: true, genre: suggestPracticeGenre(detail?.novel?.genre) ?? '慢热' })
    } else choose({ ...choice, open: !open })
  }
  const card = getWritingPractice(stage, genre ?? '慢热')
  const { source } = card
  return (
    <section className="writing-practice" aria-label="写作练习">
      <button
        type="button" className="practice-toggle" data-testid="practice-open"
        aria-controls={id} aria-expanded={open} onClick={toggle}
      >
        <span>写作练习</span>
        <span>{open ? '收起' : '看例句与改法'}<span aria-hidden="true">{open ? ' ▴' : ' ▾'}</span></span>
      </button>
      <div id={id} hidden={!open}>
        {open && (
          <div className="practice-card" data-testid="practice-card">
            <div className="practice-selectors">
              <label>
                创作阶段
                <select data-testid="practice-stage" value={stage} onChange={e => choose({ ...choice, stage: e.target.value as PracticeStage })}>
                  {PRACTICE_STAGES.map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>
                题材或节奏
                <select data-testid="practice-genre" value={genre} onChange={e => choose({ ...choice, genre: e.target.value as PracticeGenre })}>
                  {PRACTICE_GENRES.map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
            </div>
            <h4 aria-live="polite">{card.title}</h4>
            <p>{card.action}</p>
            <div className="practice-example">
              <p><span>原句</span>{card.before}</p>
              <p><span>试改</span>{card.after}</p>
            </div>
            <p><strong>回头读一遍</strong>{card.check}</p>
            <p className="practice-skip"><strong>何时跳过</strong>{card.skipWhen}</p>
            <PracticeScratchPad
              key={`${novelId}-${card.id}`}
              novelId={novelId}
              exerciseId={card.id}
              beforeHint={card.before}
              afterHint={card.after}
              control={scratch}
            />
            <footer>
              <p>练习与例句由工作台原创，供试写参考。不会改稿或调用模型。</p>
              <p>{source.platform} · <span data-testid="practice-role">{source.role}</span>{source.byline !== source.platform && <> · {source.byline}</>}</p>
              <a data-testid="practice-source" href={source.url} target="_blank" rel="noopener noreferrer">
                {source.title}<span aria-hidden="true"> ↗</span>
              </a>
              <p>{source.published === '未标注' ? '发布日期未标注' : source.published + ' 发布'} · {source.verified} 核对</p>
            </footer>
          </div>
        )}
      </div>
    </section>
  )
}
