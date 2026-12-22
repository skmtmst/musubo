/**
 * 数の帯（[data-kpi-strip]）の上下のすき間と、帯の影・角丸の切れをブラウザの中で測る。
 * 決まり：帯の上（見出し・タブ）と下（ボタン・検索・表・タブ・お知らせ）は 12px 以上あける。
 * 帯とその中のカードの影・角は、親の overflow で切らない。
 * page.evaluate へそのまま渡す（外の変数を使わない）。
 */
export default function scanKpiBandGaps(minGap = 12) {
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    for (let n = el; n; n = n.parentElement) {
      const s = getComputedStyle(n)
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false
    }
    return true
  }
  // 窓・ポップアップ・画面に固定した物（はじめの案内・知らせ・下の帯）は帯の隣の要素として数えない。
  const overlay = (el) => {
    if (el.closest('[role="dialog"], [role="alertdialog"], [role="tooltip"], [role="menu"], [role="listbox"], [popover], [data-first-run-popup]')) return true
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const p = getComputedStyle(n).position
      if (p === 'fixed') return true
    }
    return false
  }
  const describe = (el) => {
    const text = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30)
    return `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''}「${text}」`
  }
  const shadowExtent = (el) => {
    const raw = getComputedStyle(el).boxShadow
    const out = { top: 0, bottom: 0, left: 0, right: 0 }
    if (!raw || raw === 'none') return out
    for (const part of raw.split(/,(?![^(]*\))/)) {
      if (/inset/.test(part)) continue
      const nums = (part.replace(/rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+\([^)]*\)/gi, '').match(/-?[\d.]+px/g) || []).map(parseFloat)
      const [x = 0, y = 0, blur = 0, spread = 0] = nums
      const reach = blur + spread
      out.bottom = Math.max(out.bottom, y + reach)
      out.top = Math.max(out.top, -y + reach)
      out.right = Math.max(out.right, x + reach)
      out.left = Math.max(out.left, -x + reach)
    }
    return out
  }
  const meaningful = (el) => {
    if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'TABLE', 'IMG'].includes(el.tagName)) return true
    if (['tab', 'tablist', 'button', 'searchbox', 'combobox', 'status', 'alert'].includes(el.getAttribute('role') || '')) return true
    if (el.hasAttribute('data-design-part')) return true
    return [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
  }
  // 目に見える範囲。地・枠・影の無い要素（押せる範囲だけ広い「？」など）は、中の文字と絵の範囲で測る。
  const inkRect = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    const painted = !/rgba\([^)]*,\s*0\)$|transparent/.test(s.backgroundColor) || ['Top', 'Bottom', 'Left', 'Right'].some((k) => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== 'none') || (s.boxShadow && s.boxShadow !== 'none') || ['INPUT', 'SELECT', 'TEXTAREA', 'IMG', 'TABLE'].includes(el.tagName)
    if (painted) return r
    let top = Infinity, bottom = -Infinity
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent.trim()) continue
      const range = document.createRange(); range.selectNodeContents(t)
      for (const box of range.getClientRects()) if (box.height > 0) { top = Math.min(top, box.top); bottom = Math.max(bottom, box.bottom) }
    }
    for (const g of el.querySelectorAll('svg, img')) { const b = g.getBoundingClientRect(); if (b.height > 0) { top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom) } }
    return top === Infinity ? r : { top, bottom, left: r.left, right: r.right, width: r.width, height: bottom - top }
  }
  const results = []
  const all = [...document.querySelectorAll('body *')]
  for (const band of document.querySelectorAll('[data-kpi-strip]')) {
    if (!visible(band) || band.parentElement?.closest('[data-kpi-strip]')) continue
    if (band.closest('[role="dialog"], [role="alertdialog"], [data-side-panel]') || overlay(band)) continue
    const r = band.getBoundingClientRect()
    const mid = r.top + r.height / 2
    let below = null, above = null
    for (const el of all) {
      if (band.contains(el) || el.contains(band) || !meaningful(el) || !visible(el) || overlay(el)) continue
      const e = inkRect(el)
      if (e.right <= r.left + 1 || e.left >= r.right - 1) continue
      if (getComputedStyle(el).position === 'fixed') continue
      if (e.top >= mid) { const gap = e.top - r.bottom; if (!below || gap < below.gap) below = { gap, what: describe(el) } }
      else if (e.bottom <= mid) { const gap = r.top - e.bottom; if (!above || gap < above.gap) above = { gap, what: describe(el) } }
    }
    // 影・角の切れ：帯と、その直下のカードの見える範囲を、overflow の親の内側と比べる。
    const parts = [band, ...band.children].filter(visible)
    let extent = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity }
    for (const p of parts) {
      const pr = p.getBoundingClientRect(), s = shadowExtent(p)
      extent = { top: Math.min(extent.top, pr.top - s.top), bottom: Math.max(extent.bottom, pr.bottom + s.bottom), left: Math.min(extent.left, pr.left - s.left), right: Math.max(extent.right, pr.right + s.right) }
    }
    let clipped = null
    for (let n = band.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n)
      if (s.overflowX === 'visible' && s.overflowY === 'visible' && s.clipPath === 'none' && s.contain.indexOf('paint') < 0) continue
      const nr = n.getBoundingClientRect()
      const inner = { top: nr.top + parseFloat(s.borderTopWidth), bottom: nr.bottom - parseFloat(s.borderBottomWidth), left: nr.left + parseFloat(s.borderLeftWidth), right: nr.right - parseFloat(s.borderRightWidth) }
      // 縦に流れる親（auto・scroll）は画面外へ流れただけなので数えない。切るのは hidden・clip だけ。
      const cutsY = s.overflowY === 'hidden' || s.overflowY === 'clip'
      const cut = {
        top: !cutsY ? 0 : Math.max(0, inner.top - extent.top),
        bottom: !cutsY ? 0 : Math.max(0, extent.bottom - inner.bottom),
        left: s.overflowX === 'visible' ? 0 : Math.max(0, inner.left - extent.left),
        right: s.overflowX === 'visible' ? 0 : Math.max(0, extent.right - inner.right),
      }
      const worst = Math.max(cut.top, cut.bottom, cut.left, cut.right)
      if (worst > 0.5 && (!clipped || worst > clipped.px)) clipped = { px: Math.round(worst * 10) / 10, by: `${n.tagName.toLowerCase()}.${String(n.className).split(' ')[0]}`, cut }
    }
    // 帯より後ろに描く不透明な面（表の白い面・フォルダの列など）が、帯の影の範囲に食い込むと影と下の角が隠れる。
    let covered = null
    const following = all.slice(all.indexOf(band) + 1)
    for (const el of following) {
      if (band.contains(el) || el.contains(band)) continue
      const s = getComputedStyle(el)
      const bg = s.backgroundColor
      if (!bg || bg === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(bg) || s.position === 'fixed') continue
      const e = el.getBoundingClientRect()
      if (e.width < 2 || e.height < 2 || !visible(el) || overlay(el)) continue
      if (e.right <= r.left + 1 || e.left >= r.right - 1) continue
      if (e.top >= mid && e.top < extent.bottom - 0.5) {
        const gap = e.top - r.bottom
        if (!covered || gap < covered.gap) covered = { gap, what: `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}（面 ${bg}）` }
      }
    }
    if (covered && (!below || covered.gap < below.gap)) below = { gap: covered.gap, what: covered.what }
    const round = (v) => (v == null ? null : Math.round(v * 10) / 10)
    const problems = []
    if (below && below.gap < minGap - 0.5) problems.push(`下のすき間 ${round(below.gap)}px`)
    if (above && above.gap < minGap - 0.5) problems.push(`上のすき間 ${round(above.gap)}px`)
    if (clipped) problems.push(`影・角が ${clipped.px}px 切れ`)
    if (covered) problems.push(`影・角が後ろの面に隠れる（すき間 ${round(covered.gap)}px）`)
    const chain = []
    for (let n = band, i = 0; n && n !== document.body && i < 5; n = n.parentElement, i++) chain.push(`${n.tagName.toLowerCase()}${n.getAttribute('data-template-region') ? `[${n.getAttribute('data-template-region')}]` : ''}.${String(n.className).split(' ')[0].replace(/__[A-Za-z0-9_-]+$/, '')}`)
    results.push({
      chain: chain.join(' < '),
      cards: band.children.length,
      top: round(r.top), bottom: round(r.bottom),
      gapBelow: round(below?.gap), below: below?.what ?? null,
      gapAbove: round(above?.gap), above: above?.what ?? null,
      clipped, covered: covered ? { gap: round(covered.gap), what: covered.what } : null, problems,
    })
  }
  return results
}

/**
 * 帯の直後で、左のフォルダの列の先頭（［〇〇を作る］）と右の道具の段の先頭の部品の上端がそろっているか。
 * フォルダの列が出ていない幅（畳んだ時）は null。
 */
export function scanFolderToolbarAlign() {
  const shown = (el) => { const r = el?.getBoundingClientRect(); return r && r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden' }
  const folders = document.querySelector('[data-template-region="folders"]')
  const toolbar = document.querySelector('[data-template-region="toolbar"]')
  if (!shown(folders) || !shown(toolbar)) return null
  if (!folders.closest('[data-template-region="body"]')?.previousElementSibling?.matches('[data-template-region="stats"]')) return null
  const first = [...folders.querySelectorAll('a, button')].find(shown)
  // 右は道具の段の先頭の部品（検索・ボタン）。段の先頭に知らせが来る画面は、知らせが上の段になる別の並びなので比べない。
  const control = [...toolbar.querySelectorAll('input, button, a, [role="combobox"]')].find(shown)
  if (!first || !control) return null
  const right = control.getBoundingClientRect().top
  if ([...toolbar.querySelectorAll('[data-template-region="notice"], [role="note"], [role="status"], [data-design-part="notice"]')].some((n) => shown(n) && n.getBoundingClientRect().top <= right)) return null
  const left = first.getBoundingClientRect().top
  return { left: Math.round(left * 10) / 10, right: Math.round(right * 10) / 10, diff: Math.round((left - right) * 10) / 10 }
}
