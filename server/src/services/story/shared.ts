/**
 * story/shared.ts —— 素材层共用的小工具（text/list/strings）。
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/story/shared.mjs。
 */

export const text = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
export const list = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
export const strings = (v: unknown, max = 160): string[] =>
  list(v).map((x) => text(x, max)).filter(Boolean)
