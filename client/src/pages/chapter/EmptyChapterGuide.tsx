import { BookOpenText, ListPlus, Plus } from 'lucide-react'

/** D158：空章节页中央引导——「写下一章」落点不再死胡同（新建第一章 / 按卷纲生成清单 / 选择左侧章节）。 */
export function EmptyChapterGuide({
  hasChapters,
  hasVolumes,
  busy,
  onNewChapter,
  onGenerateFromVolumes
}: {
  hasChapters: boolean
  hasVolumes: boolean
  busy: boolean
  onNewChapter: () => void
  onGenerateFromVolumes: () => void
}): React.JSX.Element {
  return (
    <div className="chapter-empty-guide" role="region" aria-label="开始写作">
      <div className="chapter-empty-card">
        <div className="chapter-empty-icon" aria-hidden="true">
          <BookOpenText size={22} />
        </div>
        {hasChapters ? (
          <>
            <h2>选择左侧章节开始写作</h2>
            <p className="muted">
              左侧章节列表里已有章节，点选任意一章即可继续；也可以直接新建一章。
            </p>
            <div className="chapter-empty-actions">
              <button className="primary" disabled={busy} onClick={onNewChapter}>
                <Plus size={14} className="icon-gap" />
                新建章节
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>还没开始写第一章</h2>
            <p className="muted">
              直接新建第一章开始写；如果已经规划好卷纲，也可以按卷纲生成章节清单再逐章推进。
            </p>
            <div className="chapter-empty-actions">
              <button className="primary" disabled={busy} onClick={onNewChapter}>
                <Plus size={14} className="icon-gap" />
                新建第一章
              </button>
              {hasVolumes && (
                <button disabled={busy} onClick={onGenerateFromVolumes}>
                  <ListPlus size={14} className="icon-gap" />
                  按卷纲生成章节清单
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
