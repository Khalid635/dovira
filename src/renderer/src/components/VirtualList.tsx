import { useEffect, useRef, useState, type ReactNode } from 'react'
import { virtualWindow } from '../util/virtual'

/**
 * v1.5: fixed-height virtualized list. Only the rows inside (and just
 * outside) the viewport exist in the DOM, so a 500-row library scrolls
 * like a 20-row one. Row height is constant by design (compact cards).
 */
export default function VirtualList<T>({
  items,
  rowHeight,
  renderItem,
  onDropToEnd,
  dropActive = false
}: {
  items: T[]
  rowHeight: number
  renderItem: (item: T, index: number) => ReactNode
  onDropToEnd?: () => void
  dropActive?: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(600)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = (): void => setViewport(el.clientHeight || 600)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const win = virtualWindow(scrollTop, viewport, rowHeight, items.length)

  return (
    <div
      ref={ref}
      className="dl-scroller"
      data-testid="download-scroller"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onDragOver={(e) => {
        if (dropActive) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }
      }}
      onDrop={(e) => {
        if (dropActive && onDropToEnd) {
          e.preventDefault()
          onDropToEnd()
        }
      }}
    >
      <div style={{ height: win.totalHeight, position: 'relative' }}>
        <div style={{ transform: `translateY(${win.offsetTop}px)` }}>
          {items.slice(win.start, win.end).map((item, i) => (
            <div key={win.start + i} style={{ height: rowHeight, paddingBottom: 8 }}>
              {renderItem(item, win.start + i)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
