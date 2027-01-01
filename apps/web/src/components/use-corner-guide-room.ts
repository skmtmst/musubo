import { useLayoutEffect, type RefObject } from 'react'

/** 板の下端から、右下の案内役（むすぼん）の頭の少し上までの高さ。CSS の --corner-guide-room と同じ値。 */
export const CORNER_GUIDE_ROOM = 80

/**
 * 内容で高さが決まる板に、案内役の分の余白が要るか。
 * `natural` は余白を除いた内容の高さ、`available` は板が使える高さ。
 * 短い一覧は案内役に届かないので、余白を足して白い板を伸ばさない。
 */
export function needsCornerRoom(natural: number, available: number): boolean {
  return natural > available - CORNER_GUIDE_ROOM
}

/**
 * いちばん下まで送った時に、右下の案内役の下へ文字や押す物が残らないよう、型（PageFrame）に余白を頼む。
 * 画面の下端まで伸びる型は常に余白を持ち、内容で終わる型（一覧など）は内容が届く時だけ持つ。画面ごとに余白は書かない。
 */
export function useCornerGuideRoom(main: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const board = main.current
    const content = board?.querySelector<HTMLElement>(':scope > [data-design-shell]')
    if (!board || !content || !active) return
    const update = () => {
      const applied = board.dataset.cornerGuide === 'reserved' && content.querySelector(':scope [data-page-template][data-height-mode="content"]') ? CORNER_GUIDE_ROOM : 0
      const available = window.innerHeight - board.getBoundingClientRect().top
      const next = needsCornerRoom(content.offsetTop + content.offsetHeight - applied, available) ? 'reserved' : 'clear'
      if (board.dataset.cornerGuide !== next) board.dataset.cornerGuide = next
    }
    update()
    /* 余白を足すと見張っている高さが変わる。見張りの中で変えるとブラウザがエラーを出すので、次の描画で変える。 */
    let frame = 0
    let moves = 0
    const remeasure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        update()
        /* 後から一覧の中身が動くと、案内役が測った後に押す物が下へ来る。案内役が見張る印（data-state）を変えて測り直してもらう。
           resize を知らせると、開いているメニューや説明が閉じるので使わない。 */
        moves += 1
        board.dataset.state = `content-${moves}`
      })
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure)
    /* 板が画面いっぱいの時は、行の高さが決まり直しても板の高さは変わらない。行の印も見張る。 */
    const rows = new MutationObserver(remeasure)
    rows.observe(content, { subtree: true, attributes: true, attributeFilter: ['data-list-content-lines'] })
    observer?.observe(content)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      rows.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', update)
      delete board.dataset.cornerGuide
      delete board.dataset.state
    }
  }, [main, active])
}
