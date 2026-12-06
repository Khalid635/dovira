/**
 * v1.5: multi-selection state for the download list. Pure functions over
 * id arrays (the store keeps them as arrays so zustand state stays
 * serializable and easy to prune).
 */

export interface SelectionState {
  selected: string[]
  /** Shift-click range anchor (last plain-clicked id), or null. */
  anchor: string | null
}

export const EMPTY_SELECTION: SelectionState = { selected: [], anchor: null }

/**
 * Click on a row's checkbox. Plain click toggles one id and re-anchors;
 * shift-click selects the whole range between the anchor and this id
 * (in the current visible order) and keeps the anchor.
 */
export function toggleSelect(
  state: SelectionState,
  id: string,
  orderedIds: string[],
  shiftKey: boolean
): SelectionState {
  if (shiftKey && state.anchor && orderedIds.includes(state.anchor) && orderedIds.includes(id)) {
    const a = orderedIds.indexOf(state.anchor)
    const b = orderedIds.indexOf(id)
    const [lo, hi] = a <= b ? [a, b] : [b, a]
    const range = orderedIds.slice(lo, hi + 1)
    const merged = [...new Set([...state.selected, ...range])]
    return { selected: merged, anchor: state.anchor }
  }
  const has = state.selected.includes(id)
  return {
    selected: has ? state.selected.filter((x) => x !== id) : [...state.selected, id],
    anchor: id
  }
}

/** Select every currently visible id (Ctrl+A / header checkbox). */
export function selectAll(state: SelectionState, visibleIds: string[]): SelectionState {
  return { selected: [...new Set([...state.selected, ...visibleIds])], anchor: state.anchor }
}

/** Drop ids that no longer exist (after removes / refresh). */
export function pruneSelection(state: SelectionState, existingIds: string[]): SelectionState {
  const alive = new Set(existingIds)
  const selected = state.selected.filter((id) => alive.has(id))
  return {
    selected,
    anchor: state.anchor && alive.has(state.anchor) ? state.anchor : null
  }
}

export interface BatchCounts {
  total: number
  pausable: number
  resumable: number
  retryable: number
  removable: number
}

/** Which batch actions make sense for the current selection. */
export function batchCounts(
  downloads: { id: string; status: string }[],
  selected: string[]
): BatchCounts {
  const sel = new Set(selected)
  const rows = downloads.filter((d) => sel.has(d.id))
  return {
    total: rows.length,
    pausable: rows.filter((d) => d.status === 'downloading').length,
    resumable: rows.filter((d) => d.status === 'paused').length,
    retryable: rows.filter((d) => d.status === 'failed' || d.status === 'cancelled').length,
    removable: rows.length
  }
}
