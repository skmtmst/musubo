import { useLayoutEffect, useState, type RefObject } from 'react'

/** 右の列が盤の横に並ぶ、白い板の幅の下限（page-templates.module.css の畳む境界の1つ上）。 */
const SIDE_BY_SIDE_MIN_WIDTH = 1101

/** 右の列が盤の横に並んでいるか。下へ回る幅では、今までの横長のカードのまま使う。 */
export function useSideRail(ref: RefObject<HTMLElement | null>): boolean {
  const [beside, setBeside] = useState(false)
  useLayoutEffect(() => {
    let board = ref.current?.parentElement ?? null
    while (board && !getComputedStyle(board).containerName?.includes('v8-page')) board = board.parentElement
    if (!board || typeof ResizeObserver === 'undefined') return
    const page = board
    const measure = () => setBeside(page.clientWidth >= SIDE_BY_SIDE_MIN_WIDTH)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(page)
    return () => observer.disconnect()
  }, [ref])
  return beside
}
