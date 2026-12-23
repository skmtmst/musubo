/** ページ末尾に置く保存・操作帯が浮いたり本文スクロールに閉じ込められたりしていないか検査する。 */
export default function scanViewportFooter() {
  const findings = []
  const frames = document.querySelectorAll('main#main-content > [data-design-shell] > [data-page-template][data-has-footer]')
  for (const frame of frames) {
    const target = frame.getAttribute('data-design-node') || frame.getAttribute('data-page-template')
    const footers = [...frame.querySelectorAll(':scope > [data-template-region="footer"]')].filter(el => el.getBoundingClientRect().height > 0)
    if (footers.length === 0) continue
    const footer = footers[0]
    const bars = footer.querySelectorAll(':scope > [data-shared-part="sticky-bar"]')
    const bodies = frame.querySelectorAll(':scope > [data-template-region="body"], :scope > [data-template-region="create-flow"] > [data-template-region="body"]')
    const fail = (kind, measure) => findings.push({ kind, target, measure })
    if (footers.length !== 1 || bars.length !== 1) {
      fail('viewport-footer-regions', { bodies: bodies.length, footers: footers.length, bars: bars.length })
      continue
    }
    const bar = bars[0]
    const footerStyle = getComputedStyle(footer)
    const barStyle = getComputedStyle(bar)
    if (footerStyle.position !== 'static' || barStyle.position !== 'static') {
      fail('viewport-footer-floating', { footerPosition: footerStyle.position, barPosition: barStyle.position })
    }
    if (barStyle.boxShadow !== 'none') {
      fail('viewport-footer-floating-shadow', { boxShadow: barStyle.boxShadow })
    }
    const f = frame.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    const barRect = bar.getBoundingClientRect()
    if (barRect.left < f.left - 1 || barRect.right > f.right + 1) {
      fail('viewport-footer-bar-overflow', { bar: barRect.toJSON(), frame: f.toJSON() })
    }
    const body = bodies[0]
    if (body) {
      const bodyStyle = getComputedStyle(body)
      if (['auto', 'scroll'].includes(bodyStyle.overflowY)) {
        fail('viewport-footer-body-trap', { overflowY: bodyStyle.overflowY })
      }
      const b = body.getBoundingClientRect()
      if (b.bottom > Math.min(footerRect.top, barRect.top) + 2) {
        fail('viewport-footer-body-overlap', { body: b.toJSON(), footer: footerRect.toJSON(), bar: barRect.toJSON() })
      }
    }
  }
  return findings
}
