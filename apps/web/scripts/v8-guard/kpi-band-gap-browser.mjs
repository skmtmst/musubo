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

/**
 * 縦に続く部品（お知らせ・数の帯・道具の段の部品・表・下の注記）の間を測る。page.evaluate へそのまま渡す。
 * 返すのは上下に続く2つの部品と、その間の px。空きすぎ・狭すぎの判定は呼ぶ側の決まりで行う。
 */
export function scanPartGaps() {
  const shown = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    for (let n = el; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false }
    return true
  }
  const overlay = (el) => {
    if (el.closest('[role="dialog"], [role="alertdialog"], [role="tooltip"], [role="menu"], [role="listbox"], [popover], [data-first-run-popup], [data-side-panel]')) return true
    for (let n = el; n && n !== document.body; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return true
    return false
  }
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24)
  const parts = []
  const add = (kind, el, rect) => { if (rect.width > 2 && rect.height > 2) parts.push({ kind, el, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, what: `${kind}「${label(el)}」` }) }
  for (const el of document.querySelectorAll('[data-design-part="notice"]')) if (shown(el) && !overlay(el) && !el.parentElement?.closest('[data-design-part="notice"]') && !el.closest('table, [data-kpi-strip]')) add('notice', el, el.getBoundingClientRect())
  for (const el of document.querySelectorAll('[data-kpi-strip]')) if (shown(el) && !overlay(el) && !el.parentElement?.closest('[data-kpi-strip]')) add('band', el, el.getBoundingClientRect())
  for (const el of document.querySelectorAll('table')) {
    if (!shown(el) || overlay(el) || el.parentElement?.closest('table')) continue
    // 箱の中の表は、見えている箱を部品として扱う（表の下端ではなく箱の下端が隣と向き合う）。
    const box = el.closest('[data-design-part="card"]')
    const target = box ?? el
    if (!parts.some((p) => p.el === target)) add('table', target, target.getBoundingClientRect())
  }
  for (const el of document.querySelectorAll('[role="tablist"]')) if (shown(el) && !overlay(el) && !el.closest('[data-design-part="notice"], table')) add('tabs', el, el.getBoundingClientRect())
  for (const el of document.querySelectorAll('h1')) if (shown(el) && !overlay(el)) { const r = el.getBoundingClientRect(); add('title', el, { top: r.top, bottom: r.bottom, left: r.left, right: Math.max(r.right, r.left + 400), width: r.width, height: r.height }) }
  for (const bar of document.querySelectorAll('[data-template-region="toolbar"]')) {
    if (!shown(bar) || overlay(bar)) continue
    const controls = [...bar.querySelectorAll('input, button, a, [role="combobox"], select')].filter((c) => shown(c) && !c.closest('[data-design-part="notice"], [data-template-region="notice"]'))
    if (!controls.length) continue
    const rs = controls.map((c) => c.getBoundingClientRect())
    // 道具の段の中にお知らせがある時も、部品の行だけを1つの部品として扱う（部品を全部含むいちばん小さい要素）。
    let common = controls[0]
    while (common && common !== bar && !controls.every((c) => common.contains(c))) common = common.parentElement
    add('tools', common || bar, { top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)), left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), width: 10, height: 10 })
  }
  // 型の道具の段の外に画面が置いた検索の行（統括のメンバーなど）。検索欄を含む横並びの行を1つの部品にする。
  for (const input of document.querySelectorAll('input[type="search"], [role="searchbox"], input[placeholder*="探す"], input[placeholder*="検索"]')) {
    if (!shown(input) || overlay(input) || input.closest('[data-template-region="toolbar"], table, [data-design-part="notice"]')) continue
    let row = input.parentElement
    for (let i = 0; i < 4 && row?.parentElement; i++) { const st = getComputedStyle(row.parentElement); if (!st.display.includes('flex') || st.flexDirection.startsWith('column')) break; row = row.parentElement }
    const controls = [...row.querySelectorAll('input, button, a, [role="combobox"], select')].filter(shown)
    const rs = controls.map((c) => c.getBoundingClientRect())
    if (rs.length && !parts.some((p) => p.el === row)) add('tools', row, { top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)), left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), width: 10, height: 10 })
  }
  for (const pager of document.querySelectorAll('[data-template-region="pagination"]')) {
    if (!shown(pager) || overlay(pager)) continue
    let top = Infinity, bottom = -Infinity
    const walker = document.createTreeWalker(pager, NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) { if (!t.textContent.trim() || !shown(t.parentElement)) continue; const range = document.createRange(); range.selectNodeContents(t); for (const b of range.getClientRects()) if (b.height > 0) { top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom) } }
    for (const c of pager.querySelectorAll('button, a, input')) if (shown(c)) { const b = c.getBoundingClientRect(); top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom) }
    if (top < Infinity) add('footer', pager, { top, bottom, left: pager.getBoundingClientRect().left, right: pager.getBoundingClientRect().right, width: 10, height: bottom - top })
  }
  const pairs = []
  for (const a of parts) {
    let next = null
    for (const b of parts) {
      if (a === b || a.el.contains(b.el) || b.el.contains(a.el)) continue
      if (b.top < a.bottom - 1) continue
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      if (overlapX < Math.min(a.right - a.left, b.right - b.left) * 0.5) continue
      if (!next || b.top < next.top) next = b
    }
    // 同じ段に背の高い部品が並ぶ時（3枚のカードの短い1枚）は、段の下端から測る。短い1枚は飛ばす。
    if (next && parts.some((c) => c !== a && c !== next && c.top < a.bottom && c.bottom > a.bottom + 1 && c.bottom <= next.top + 1 && !c.el.contains(a.el) && !a.el.contains(c.el))) next = null
    if (next) {
      // 間に別の見える物（見出し・説明の文）が挟まる時は、続く部品ではない。
      const between = [...document.querySelectorAll('h1, h2, h3, h4, h5, p, label, span, a, button, input, select, img, svg, canvas, li, td, th, [role="tablist"]')].some((el) => {
        if (!shown(el) || overlay(el) || a.el.contains(el) || next.el.contains(el)) return false
        if (['SPAN', 'LI', 'TD', 'TH', 'A'].includes(el.tagName) && !el.textContent.trim()) return false
        const r = el.getBoundingClientRect()
        return r.top >= a.bottom - 1 && r.bottom <= next.top + 1 && Math.min(r.right, a.right) - Math.max(r.left, a.left) > 0
      })
      if (!between) pairs.push({ upper: a.kind, lower: next.kind, gap: Math.round((next.top - a.bottom) * 10) / 10, upperWhat: a.what, lowerWhat: next.what })
    }
  }
  return pairs
}

/**
 * 名前（[data-list-name] か統括のカードの名前）のすぐ下の2行目の文字が、名前の文字の左端とそろっているか。
 * 色の丸が無いのに字下げだけ残っている所・丸があるのに字下げが無い所を拾う。page.evaluate へそのまま渡す。
 */
export function scanNameSubAlign() {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden' }
  const textLeft = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let left = Infinity
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent.trim() || !shown(t.parentElement) || t.parentElement.closest('.sr-only, [aria-hidden="true"][data-folder-dot]')) continue
      const range = document.createRange(); range.selectNodeContents(t)
      for (const b of range.getClientRects()) if (b.width > 0) left = Math.min(left, b.left)
    }
    return left
  }
  const out = []
  const names = [...document.querySelectorAll('[data-list-name], [class*="cardName"] > p[class*="name"]')]
  for (const name of names) {
    if (!shown(name) || name.closest('[role="dialog"], [role="menu"], [role="listbox"]')) continue
    const sub = name.nextElementSibling
    if (!sub || !shown(sub) || !sub.textContent.trim()) continue
    // 札（地や枠のある分類・タグ）は文字の行ではないので比べない。
    if (!/rgba\([^)]*,\s*0\)$|transparent/.test(getComputedStyle(sub).backgroundColor) || sub.querySelector('[data-folder-dot], [class*="pill"], [class*="Pill"]')) continue
    const nameText = name.querySelector('[class*="name"]') ?? name
    const a = textLeft(nameText), b = textLeft(sub)
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue
    const nr = name.getBoundingClientRect(), sr = sub.getBoundingClientRect()
    if (sr.top < nr.bottom - 2) continue // 横並び（同じ行）は対象外
    out.push({ name: (nameText.textContent || '').trim().slice(0, 20), sub: sub.textContent.trim().slice(0, 20), diff: Math.round((b - a) * 10) / 10, dot: Boolean(name.querySelector('[data-folder-dot]')) })
  }
  return out
}
