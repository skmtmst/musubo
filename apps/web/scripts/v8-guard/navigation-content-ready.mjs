export function trackPendingApiRequests(page) {
  const pending = new Set()
  const navigations = new Set()
  const withoutHash = url => { const parsed = new URL(url); parsed.hash = ''; return parsed.href }
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.add(request)
    if (new URL(request.url()).pathname.startsWith('/api/')) pending.add(request)
  })
  const readyToCommit = new Set()
  page.on('response', response => {
    const request = response.request()
    if (!navigations.has(request)) return
    const status = response.status()
    const disposition = response.headers()['content-disposition'] ?? ''
    if (status !== 204 && status !== 205 && (status < 300 || status === 304 || status >= 400) && !/^\s*attachment(?:\s*;|\s*$)/i.test(disposition)) {
      readyToCommit.add(request)
    }
  })
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) return
    for (const request of readyToCommit) {
      if (withoutHash(frame.url()) !== withoutHash(request.url())) continue
      pending.clear()
      navigations.delete(request)
      readyToCommit.delete(request)
      break
    }
  })
  const finish = request => {
    pending.delete(request)
    navigations.delete(request)
    readyToCommit.delete(request)
  }
  page.on('requestfinished', finish)
  page.on('requestfailed', finish)
  return pending
}

export async function waitForNavigationContent(page, pending, timeout = 5000) {
  const start = Date.now()
  let readySince = null, state
  while (Date.now() - start < timeout) {
    state = await page.evaluate(() => {
      const main = document.querySelector('main')
      return {
        text: Boolean(main?.innerText.trim()),
        busy: Boolean(main && [...main.querySelectorAll('[aria-busy="true"]')]
          .some(element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')),
      }
    })
    if (state.text && !state.busy && pending.size === 0) {
      readySince ??= Date.now()
      // 親の応答後に子が問い合わせを始める時間も見張る。
      if (Date.now() - readySince >= 200) return
    } else readySince = null
    await page.waitForTimeout(50)
  }
  const paths = [...pending].slice(0, 3).map(request => new URL(request.url()).pathname)
  throw new Error(`本文の準備が終わりません: text=${state?.text} busy=${state?.busy} pendingApi=${pending.size} paths=${JSON.stringify(paths)}`)
}
