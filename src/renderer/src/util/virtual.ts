/**
 * v1.5: fixed-row-height list windowing. Every download card is the same
 * height (the compact row design), so the visible window is plain math:
 * no measurement pass, no layout thrash, 500 rows scroll like 20.
 */

export interface VirtualWindow {
  /** First rendered row index (inclusive). */
  start: number
  /** Last rendered row index (exclusive). */
  end: number
  /** Pixel offset of the first rendered row from the list top. */
  offsetTop: number
  /** Total scrollable height for `total` rows. */
  totalHeight: number
}

export function virtualWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  total: number,
  overscan = 6
): VirtualWindow {
  const totalHeight = Math.max(0, total * rowHeight)
  if (total === 0 || rowHeight <= 0) return { start: 0, end: 0, offsetTop: 0, totalHeight }
  const clampedScroll = Math.min(Math.max(0, scrollTop), Math.max(0, totalHeight - 1))
  const first = Math.floor(clampedScroll / rowHeight)
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight)
  const start = Math.max(0, first - overscan)
  const end = Math.min(total, first + visible + overscan)
  return { start, end, offsetTop: start * rowHeight, totalHeight }
}
