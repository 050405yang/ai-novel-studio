/** 作者选择的是本次阅读侧重点。正文与对话统计始终保留。 */
export const OPENING_STYLES = {
  'slow-ensemble': { label: '慢热 / 群像', expectConflict: false, expectPower: false },
  'suspense-emotion': { label: '悬疑 / 情感', expectConflict: false, expectPower: false },
  'real-no-power': { label: '现实 / 无超能', expectConflict: true, expectPower: false }
} as const

export type OpeningStyle = keyof typeof OPENING_STYLES
export interface OpeningChapterOption { id: number; chapterNo: number; title: string }
export interface OpeningPreferences {
  openingStyle?: OpeningStyle
  expectConflict?: boolean
  expectPower?: boolean
}

export function isOpeningStyle(value: unknown): value is OpeningStyle {
  return typeof value === 'string' && Object.hasOwn(OPENING_STYLES, value)
}

/** 仅作参考的项目保留观测值，不参与章级提示、汇总或首屏分级。 */
export function isOpeningReference(style: OpeningStyle | undefined, metric: string): boolean {
  return style === 'slow-ensemble' &&
    ['firstDialoguePos', 'dialogueRatio', 'avgDialogueRatio', 'endingHook', 'hookRate'].includes(metric)
}
