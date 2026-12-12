/** 数の帯の札つきマスを、文字の一致だけでなく描画の有無でも点検する。 */
export function assessKpiNumberPresence(number) {
  if (!number.expected) return []
  if (!number.nodePresent) return ['missing-node']
  const expectedDigits = (number.text.match(/[0-9]/g) ?? []).length
  if (!expectedDigits) return ['missing-text']
  const failures = []
  if (!Number.isFinite(number.fontSize) || number.fontSize <= 0) failures.push('zero-font')
  else if (number.fontSize < 12) failures.push('unreadable-font')
  if (number.opacity <= 0) failures.push('transparent')
  if (number.glyphs.length !== expectedDigits || number.glyphs.some(glyph => glyph.width < 0.5 || glyph.height < 0.5)) failures.push('missing-glyph')
  if (number.glyphs.some(glyph => glyph.visibleWidth < 0.5 || glyph.visibleHeight < 0.5)) failures.push('clipped-glyph')
  if (number.badgeOverlap) failures.push('badge-overlap')
  if (number.unitOutside) failures.push('unit-outside')
  if (number.unitOverlap) failures.push('unit-overlap')
  return failures
}

/** page.evaluateへそのまま渡せる、外の変数に依存しない描画の採取。 */
export function inspectKpiNumberPresence() {
  const rect = element => {
    const r = element.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }
  const opacity = element => {
    let value = 1
    for (let node = element; node; node = node.parentElement) {
      const css = getComputedStyle(node)
      if (css.display === 'none' || css.visibility !== 'visible') return 0
      value *= Number(css.opacity)
    }
    return value
  }
  return [...document.querySelectorAll('[data-design-version][data-kpi-presentation]')].flatMap(card => {
    // 数字の幅で除外しない。カードが表示されているのに数字だけ0pxのケースを残す。
    if (!card.getClientRects().length || card.closest('[hidden]')) return []
    const actual = card.querySelector('[data-kpi-number]')
    const value = card.querySelector('[data-kpi-value]')
    const overlay = value?.querySelector('[data-kpi-roll]')
    const surface = overlay && opacity(overlay) > 0 ? overlay : actual
    const text = actual?.textContent ?? ''
    const primaryText = card.querySelector('[data-kpi-text-value]')
    const loading = card.getAttribute('aria-busy') === 'true' || Boolean(card.querySelector('[data-kpi-skeleton]'))
    const numericSlot = Boolean(value || card.querySelector('[data-kpi-unit]'))
    const expected = !loading && !primaryText && numericSlot && (!actual || text.trim() === '' || /[0-9]/.test(text))
    const badges = [...card.querySelectorAll('[data-kpi-delta-slot]:not(:empty),[data-kpi-badge]')].filter(element => element.getClientRects().length && element.textContent.trim())
    const glyphs = []
    if (surface) {
      const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        for (let i = 0; i < node.textContent.length; i++) {
          if (!/[0-9]/.test(node.textContent[i])) continue
          const range = document.createRange()
          range.setStart(node, i); range.setEnd(node, i + 1)
          const r = range.getBoundingClientRect()
          let left = r.left, right = r.right, top = r.top, bottom = r.bottom
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const css = getComputedStyle(parent), clip = parent.getBoundingClientRect()
            if (css.overflowX !== 'visible') { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
            if (css.overflowY !== 'visible') { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
            if (parent === card) break
          }
          glyphs.push({ text: node.textContent[i], width: r.width, height: r.height, visibleWidth: Math.max(0, right - left), visibleHeight: Math.max(0, bottom - top), rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })
        }
      }
    }
    const badgeOverlap = glyphs.some(glyph => badges.some(badge => {
      const r = badge.getBoundingClientRect(), g = glyph.rect
      return Math.min(g.right, r.right) - Math.max(g.left, r.left) > 1 && Math.min(g.bottom, r.bottom) - Math.max(g.top, r.top) > 1
    }))
    const unit = card.querySelector('[data-kpi-unit]'), unitRect = unit ? rect(unit) : null, cardRect = rect(card)
    const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
    const unitOutside = unitRect && (unitRect.left < cardRect.left - 0.5 || unitRect.right > cardRect.right + 0.5 || unitRect.top < cardRect.top - 0.5 || unitRect.bottom > cardRect.bottom + 0.5)
    const unitOverlap = unitRect && (glyphs.some(glyph => overlaps(glyph.rect, unitRect)) || badges.some(badge => overlaps(rect(badge), unitRect)))
    return [{ title: card.querySelector('[data-kpi-label]')?.textContent, presentation: card.getAttribute('data-kpi-presentation'), text, expected, nodePresent: Boolean(actual), surface: surface === overlay ? 'overlay' : 'actual', fontSize: surface ? parseFloat(getComputedStyle(surface).fontSize) : 0, opacity: surface ? opacity(surface) : 0, glyphs, badgeOverlap, unitOutside: Boolean(unitOutside), unitOverlap: Boolean(unitOverlap), unit: unitRect, badges: badges.map(badge => ({ text: badge.textContent, rect: rect(badge) })), card: cardRect }]
  })
}
