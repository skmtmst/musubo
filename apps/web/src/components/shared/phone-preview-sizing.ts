export const PHONE_PREVIEW_MIN_SCALE = 0.4
/** 枠と中身を一緒に縮める。幅と見える高さの両方へ収め、拡大しない。 */
export function phonePreviewScale(width: number, height: number, phoneWidth: number, phoneHeight: number): number {
  if (![width, phoneWidth, phoneHeight].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(height)) return 1
  return Math.max(PHONE_PREVIEW_MIN_SCALE, Math.min(1, width / phoneWidth, height / phoneHeight))
}

/** 通常フローの後続だけを足す。位置を基準にすると、伸長が次の上限を動かしてしまう。 */
export function previewTrailingHeight(node: HTMLElement, boundary: Element): number {
  let height = 0
  for (let child: HTMLElement | null = node; child && child !== boundary; child = child.parentElement) {
    const parent = child.parentElement
    if (!parent) break
    const css = getComputedStyle(parent)
    const siblings = Array.from(parent.children).slice(Array.from(parent.children).indexOf(child) + 1)
    const horizontal = css.display.includes('flex') && css.flexDirection.startsWith('row')
    const following = siblings.filter((el): el is HTMLElement => el instanceof HTMLElement && !horizontal && el.getBoundingClientRect().height > 0 && !['absolute', 'fixed'].includes(getComputedStyle(el).position) && (!css.display.includes('grid') || el.getBoundingClientRect().top >= child.getBoundingClientRect().bottom - 1))
    const gap = /flex|grid/.test(css.display) ? parseFloat(css.rowGap) || parseFloat(css.gap) || 0 : 0
    height += following.reduce((total, el) => {
      const style = getComputedStyle(el)
      return total + el.getBoundingClientRect().height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0) + gap
    }, 0) + (parseFloat(css.paddingBottom) || 0) + (parseFloat(getComputedStyle(child).marginBottom) || 0)
  }
  return height
}

/** 幅の倍率と高さを分ける。高さは表示上の残りをCSS座標へ戻して決める。 */
export function phonePreviewHeight(minimum: number, natural: number, available: number, scale: number): number {
  if (![minimum, natural, available, scale].every(Number.isFinite) || scale <= 0) return minimum
  return Math.max(minimum, Math.min(natural, available / scale))
}

/** 同じ描画フレーム内で下限高を測り、元へ戻す。既存の内側スクロール・余白・配置を保つ。 */
export function phonePreviewNaturalHeight(phone: HTMLElement, content: HTMLElement, minimum: number): number {
  const previous = phone.style.height, transition = phone.style.getPropertyValue('transition'), priority = phone.style.getPropertyPriority('transition')
  const positions: [HTMLElement, number][] = []
  for (let parent = phone.parentElement; parent; parent = parent.parentElement) if (parent.scrollTop > 0) positions.push([parent, parent.scrollTop])
  const page = document.scrollingElement
  if (page instanceof HTMLElement && page.scrollTop > 0 && !positions.some(([el]) => el === page)) positions.push([page, page.scrollTop])
  // 「動きを減らす」の設定では全要素に一瞬の transition が付き、置いた直後は前の高さが返る。測る間だけ止める。
  phone.style.setProperty('transition', 'none', 'important')
  phone.style.height = `${minimum}px`
  try {
    // 入れ子のフォームも、その内側で隠れている量を足す。装飾のoverflow:hiddenは展開しない。
    const scrollAreas = [content, ...content.querySelectorAll<HTMLElement>('*')].filter(el => el === content || (!el.matches('textarea, select, input') && /auto|scroll/.test(getComputedStyle(el).overflowY)))
    return minimum + scrollAreas.reduce((extra, el) => extra + Math.max(0, el.scrollHeight - el.clientHeight), 0)
  } finally {
    phone.style.height = previous
    void phone.offsetHeight
    if (transition) phone.style.setProperty('transition', transition, priority)
    else phone.style.removeProperty('transition')
    // 下限での同期レイアウトにより親のスクロール位置が丸められても、元の高さで復元する。
    for (const [el, top] of positions) if (el.scrollTop !== top) el.scrollTop = top
  }
}

/** stretchで伸びる入れ物の底は使わず、通常フローの中身の下端を取る。 */
function flowBottom(parent: HTMLElement): number {
  const bottom = Array.from(parent.children).reduce((maximum, child) => {
    if (!(child instanceof HTMLElement)) return maximum
    const css = getComputedStyle(child), rect = child.getBoundingClientRect()
    if (css.display === 'none' || ['absolute', 'fixed'].includes(css.position)) return maximum
    const wraps = (css.display === 'contents' || parseFloat(css.flexGrow) > 0) && child.children.length > 0
    if (!wraps && !rect.height) return maximum
    const end = wraps ? flowBottom(child) : rect.bottom
    return Math.max(maximum, end + (parseFloat(css.marginBottom) || 0))
  }, parent.getBoundingClientRect().top)
  return bottom + (parseFloat(getComputedStyle(parent).paddingBottom) || 0)
}

/** 短い入力では保存帯の可視性を保つ。長い入力では画面外の帯の分まで引かない。 */
export function previewFooterBoundary(node: HTMLElement, viewport: number): number {
  const page = node.closest<HTMLElement>('[data-page-template="create"]')
  const footer = page?.querySelector<HTMLElement>('[data-template-region="footer"]')
  if (!footer) return viewport
  const rect = footer.getBoundingClientRect(), css = getComputedStyle(footer)
  if (!rect.height) return viewport
  if (css.position === 'fixed' || css.position === 'sticky') return rect.top > node.getBoundingClientRect().top ? Math.min(viewport, rect.top) : viewport
  const main = page?.querySelector<HTMLElement>('[data-template-region="content"]')
  if (!main) return viewport
  // 長い画面を末尾まで送っても短い入力と誤認しない。先頭表示の座標で判定する。
  let scroll = 0, outside = 0
  for (let parent: HTMLElement | null = main; parent; parent = parent.parentElement) scroll += parent.scrollTop
  for (let parent: HTMLElement | null = page; parent; parent = parent.parentElement) outside += parseFloat(getComputedStyle(parent).paddingBottom) || 0
  const space = rect.height + (parseFloat(css.marginTop) || 0) + (parseFloat(css.marginBottom) || 0) + outside
  return flowBottom(main) + scroll + space <= viewport ? viewport - space : viewport
}
