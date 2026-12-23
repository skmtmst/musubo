/**
 * 読み込み中の表示（骨組み・「読み込んでいます」）が、読み込み後の本文と同じ幅・同じ左右の余白で出ているか。
 * 題（h1）より下の本文に置く読み込み中を測る（カード・右の欄・窓・表の中・題の横の「読み直しています」は除く）。page.evaluate へそのまま渡す。
 *
 * - 中身の幅＝板（[data-page-template] か板の枠）の左右から、題（題の段があればその内側の左端）の左の余白と同じだけ内側。
 * - 表の行のように板の端まで敷く形（一覧の表は左右 0 で板の端まで）は、その辺だけ板の端にぴったりなら良し。
 * - 幅が縮む＝中身の幅の半分未満で、しかも入れ物の中身の幅より 1 割以上細い（入れ物いっぱいに広がっていない）。
 */
export default function scanLoadingWidth() {
  const shown = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; for (let n = el; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden') return false } return true }
  const h1 = [...document.querySelectorAll('h1')].find(shown)
  // 題をまだ出さずに読み込む画面は、白い板（main）と板の内側の余白（[data-design-shell] の左の余白）で測る。
  const shell = h1 ? null : document.querySelector('main [data-design-shell]')
  const frame = h1 ? h1.closest('[data-page-template], [data-page-frame], main') : shell?.closest('main')
  if (!frame) return { measured: false, items: [] }
  const f = frame.getBoundingClientRect()
  const head = h1 ? h1.getBoundingClientRect() : { bottom: f.top }
  // 題の前にアイコンや写真が付く段もあるので、題の段（header）があればその内側の左端で測る。
  const row = h1?.closest('header')
  const rowLeft = row && frame.contains(row) ? row.getBoundingClientRect().left + (Number.parseFloat(getComputedStyle(row).paddingLeft) || 0) : null
  const inset = h1 ? Math.min(head.left, rowLeft ?? head.left) - f.left : Number.parseFloat(getComputedStyle(shell).paddingLeft) || 0
  const content = { left: f.left + inset, right: f.right - inset }
  const avail = content.right - content.left
  const nested = '[data-design-part="card"], [role="dialog"], [role="alertdialog"], aside, table, [data-side-panel], [data-template-region="folders"], [data-template-region="aside"], [data-template-region="preview"], [data-kpi-strip], [role="menu"], [role="listbox"]'
  const states = '[data-list-state="loading"], [aria-busy="true"], [data-skeleton-shape]'
  const items = []
  for (const el of document.querySelectorAll(states)) {
    if (!shown(el) || el.parentElement?.closest(states)) continue
    if (el.closest(nested) || !frame.contains(el)) continue
    const r = el.getBoundingClientRect()
    if (r.top < head.bottom) continue
    const parent = el.parentElement
    const ps = getComputedStyle(parent)
    const room = parent.getBoundingClientRect().width - (Number.parseFloat(ps.paddingLeft) || 0) - (Number.parseFloat(ps.paddingRight) || 0) - (Number.parseFloat(ps.borderLeftWidth) || 0) - (Number.parseFloat(ps.borderRightWidth) || 0)
    const flushLeft = Math.abs(r.left - f.left) <= 1.5
    const flushRight = Math.abs(r.right - f.right) <= 1.5
    const problems = []
    if (r.width < avail * 0.5 && r.width < room * 0.9) problems.push(`幅が縮む ${Math.round(r.width)}/${Math.round(avail)}px`)
    if (!flushLeft && r.left < content.left - 1.5) problems.push(`左の余白に ${Math.round(content.left - r.left)}px はみ出す`)
    if (!flushRight && r.right > content.right + 1.5) problems.push(`右の余白に ${Math.round(r.right - content.right)}px はみ出す`)
    if (flushLeft && !flushRight && r.width < avail * 0.5 && r.width < room * 0.9) problems.push('板の左端に寄ったまま細い')
    const chain = []
    for (let n = parent, i = 0; n && n !== frame && i < 3; n = n.parentElement, i++) chain.push(String(n.className).split(' ')[0].replace(/__[A-Za-z0-9_-]+$/, ''))
    items.push({ byHeading: Boolean(h1), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), frameLeft: Math.round(f.left), frameRight: Math.round(f.right), contentLeft: Math.round(content.left), contentRight: Math.round(content.right), room: Math.round(room), template: frame.getAttribute('data-page-template') ?? '', parent: chain.join(' < '), problems })
  }
  return { measured: true, items }
}
