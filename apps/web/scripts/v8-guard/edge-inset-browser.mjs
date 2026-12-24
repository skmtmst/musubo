/**
 * 白い板の中の主な塊（数の帯・カード・知らせ）が、板の左右の内側の余白からはみ出して
 * 板の端にくっついていないかを測る。内側の余白は題の左端と、型の標準の
 * 内側の余白（--tpl-list-inset）。題が印や左の設定メニューの分だけ右にある画面でも、
 * 標準の余白を守っている塊は通す。
 * 端は、目に見える境界（外側と違う地・その側の線・外枠の線・その側に出る影）で、左右別々に測る。
 * 型の枠が板と同じ地のまま内側に寄る時は、その寄せ幅を余白に含める。枠が板からはみ出せば、枠そのものを落とす。
 * 表は行の線を板の端まで引き、中身を内側に置く作りなので数えない（中身の切れは別の見張り）。
 * page.evaluate で単独に動く。見本の座標や許可表は持たない。
 */
export default function scanEdgeInset() {
  const findings = []
  const main = document.querySelector('main')
  if (!main) return findings
  const styles = new Map()
  const css = el => { if (!styles.has(el)) styles.set(el, getComputedStyle(el)); return styles.get(el) }
  const title = main.querySelector('[data-page-title]') || main.querySelector('[data-template-region="heading"] :is(h1,h2)') || main.querySelector('h1') || main.querySelector('h2')
  if (!title) return findings
  // 白い板＝題を包む白地のうち一番外側（型の PageFrame も、型を使わない画面の板も同じ見つけ方）。
  let frame = title.closest('[data-page-template]')
  if (!frame) for (let p = title.parentElement; p && p !== main.parentElement; p = p.parentElement) if (css(p).backgroundColor === 'rgb(255, 255, 255)') frame = p
  if (!frame) return findings
  const side = (c, s) => c[`border${s}Style`] !== 'none' && parseFloat(c[`border${s}Width`]) > 0
  const painted = c => c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent'
  // 色の書き方（rgb・oklch・color など）によらず、描いた結果の赤・緑・青・不透明度で読む。
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  const inks = new Map()
  const ink = color => {
    if (!inks.has(color)) { pen.clearRect(0, 0, 1, 1); pen.fillStyle = color; pen.fillRect(0, 0, 1, 1); inks.set(color, [...pen.getImageData(0, 0, 1, 1).data]) }
    return inks.get(color)
  }
  const shown = color => ink(color)[3] > 0
  // 重なった地の見える色。html・body に地が無ければ、ブラウザの白。
  const ground = el => {
    if (!el) return [255, 255, 255]
    const [r, g, b, a] = ink(css(el).backgroundColor), behind = ground(el.parentElement)
    return [r, g, b].map((v, i) => behind[i] + (v - behind[i]) * a / 255)
  }
  // 影がその側に見える幅。ずれ・ぼかし・広がりを足し引きし、上や下だけの線は左右 0 になる。
  const shadowAt = (c, s) => c.boxShadow !== 'none' && c.boxShadow.split(/,(?![^()]*\))/).some(shadow => {
    const inner = /\binset\b/.test(shadow)
    const [x, , blur, spread] = [...shadow.matchAll(/(-?[\d.]+(?:e-?\d+)?)px/g)].map(m => +m[1])
    const toward = (s === 'Left') === inner ? x : -x
    return blur + spread + toward > 0 && shown(shadow.replace(/-?[\d.]+(?:e-?\d+)?px|\binset\b/g, '').trim())
  })
  const edgeAt = (el, s) => {
    const c = css(el)
    if (c.display === 'contents') return false
    if (side(c, s) && c[`border${s}Style`] !== 'hidden' && shown(c[`border${s}Color`])) return true
    if (c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0 && shown(c.outlineColor)) return true
    if (shadowAt(c, s) || c.backgroundImage !== 'none') return true
    const behind = ground(el.parentElement)
    return ground(el).some((v, i) => Math.abs(v - behind[i]) >= 0.5)
  }
  // 左と右は別々に、内側から外へ最初に見える端を探す。どこにも無い側は枠の端。
  const inMain = main.contains(frame)
  const [first, last] = inMain ? [frame, main] : [main, frame]
  const boardAt = s => { for (let p = first; p; p = p === last ? null : p.parentElement) if (edgeAt(p, s)) return p; return frame }
  const board = { left: boardAt('Left').getBoundingClientRect().left, right: boardAt('Right').getBoundingClientRect().right }
  const frameBox = frame.getBoundingClientRect()
  if (inMain && (frameBox.left < board.left - 1 || frameBox.right > board.right + 1)) findings.push({ kind: 'edge-hug', target: '[data-page-template]', text: 'frame', measure: { left: Math.round(frameBox.left - board.left), right: Math.round(board.right - frameBox.right), inset: 0 } })
  const inset = title.getBoundingClientRect().left - board.left
  // 型の標準24pxを基準にする。検査される側のCSS変数が壊れても基準を一緒に縮めない。
  const need = 24
  // 受信箱の題は、型が持つ会話一覧の頭（標準16px）に置く。帯やカードの24pxは変えない。
  const inboxTitle = frame.matches('[data-page-template="inbox"]') && title.closest('[data-inbox-v4="conversation-list"]')
  const titleNeed = inboxTitle ? 16 : need
  if (inset < titleNeed - 1) findings.push({ kind: 'edge-hug', target: '[data-page-title]', text: 'title', measure: { left: Math.round(inset), inset: Math.round(titleNeed) } })
  const visible = el => {
    for (let p = el; p; p = p.parentElement) {
      const c = css(p)
      if (c.display === 'none' || c.visibility === 'hidden' || +c.opacity === 0) return false
    }
    const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1
  }
  const selector = el => {
    const parts = []
    for (let p = el; p && p !== frame; p = p.parentElement) {
      const cls = typeof p.className === 'string' ? p.className.trim().split(/\s+/)[0] || '' : ''
      parts.unshift(p.tagName.toLowerCase() + (cls ? '.' + cls.replace(/__[A-Za-z0-9_-]+$/, '') : ''))
    }
    return parts.slice(-4).join(' > ')
  }
  const kind = el => {
    if (el.matches('[data-template-region="toolbar"]')) return 'toolbar'
    if (el.matches('[data-kpi-strip]')) return el.parentElement?.closest('[data-kpi-strip]') ? null : 'band'
    const c = css(el)
    if (el.matches('[role="alert"],[role="status"],[data-shared-part*="notice"]')) return painted(c) || side(c, 'Left') || c.boxShadow !== 'none' ? 'notice' : null
    const framed = c.boxShadow !== 'none' || ['Top', 'Right', 'Bottom', 'Left'].every(s => side(c, s))
    return framed && parseFloat(c.borderTopLeftRadius) >= 8 ? 'card' : null
  }
  // 左の列・頭・窓・メニュー・表・押せる部品・お客さまの見え方・下に浮かせて置く追従の帯は、
  // 端に付く（または決まった浮かせ方をする）のが作りどおりか、別の見張りの対象。
  const SKIP = '[data-shared-part="sticky-bar"],[data-template-region="folders"],[data-template-region="heading"],[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],nav,table,[data-line-preview-part],[class*="line-preview_phoneRoot__"],[class*="liff-phone-frame_"],button,a,input,select,textarea,label'
  for (const el of frame.querySelectorAll('*')) {
    if (el.closest(SKIP)) continue
    const k = kind(el)
    if (!k || !visible(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width < 200 || r.height < 24) continue
    const left = r.left - board.left, right = board.right - r.right
    if (left < need - 1 || right < need - 1) findings.push({ kind: 'edge-hug', target: selector(el), text: k, measure: { left: Math.round(left), right: Math.round(right), inset: Math.round(need) } })
  }
  // 表の線は端まで引いても、中身には題と同じ内側の余白が必要。
  for (const table of frame.querySelectorAll('table')) {
    if (!visible(table) || table.closest('[role="dialog"],[data-line-preview-part]')) continue
    for (const row of table.rows) {
      const cells = [...row.cells].filter(visible)
      if (!cells.length) continue
      const first = cells[0], last = cells.at(-1)
      let contentLeft = first.getBoundingClientRect().left + parseFloat(css(first).paddingLeft), contentRight = last.getBoundingClientRect().right - parseFloat(css(last).paddingRight)
      for (let parent = table.parentElement; parent && parent !== frame; parent = parent.parentElement) {
        if (['auto','scroll'].includes(css(parent).overflowX) && parent.scrollWidth > parent.clientWidth) {
          const clip = parent.getBoundingClientRect()
          contentLeft = Math.max(contentLeft, clip.left + parent.clientLeft)
          contentRight = Math.min(contentRight, clip.left + parent.clientLeft + parent.clientWidth)
        }
      }
      const left = contentLeft - board.left
      const right = board.right - contentRight
      if (left < need - 1 || right < need - 1) findings.push({ kind: 'edge-hug', target: selector(row), text: 'table-content', measure: { left: Math.round(left), right: Math.round(right), inset: Math.round(need) } })
    }
  }
  return findings
}
