/** 見出しだけの読み込み中画面を測らず、対象未指定の案内も完了として扱う。 */
export async function waitForPresentationReady(page, pending, timeout = 5000) {
  // 上限は元の5秒を維持する。時間超過を再試行や既存失敗へ置き換えない。
  const start = performance.now()
  let readySince = null, state
  while (performance.now() - start < timeout) {
    state = await page.evaluate(() => {
      const main = document.querySelector('main')
      const visible = el => Boolean(el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden],[inert],[aria-hidden="true"]')
      const has = selector => Boolean(main && [...main.querySelectorAll(selector)].some(visible))
      return {
        fontsReady: document.fonts.status === 'loaded',
        imagesReady: !main || [...main.querySelectorAll('img')].every(image => {
          // 画面外の遅延画像はまだ要求されない。表示範囲へ入った物だけ待つ。
          const rect = image.getBoundingClientRect()
          const inViewport = rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0
          return image.complete || (image.loading === 'lazy' && !inViewport)
        }),
        content: has('h1,h2,[data-target-missing]'),
        busy: has('[aria-busy="true"],[data-list-state="loading"],[data-page-pending]'),
        failure: /画面を表示できませんでした/.test(document.body.innerText) ? '画面のエラー境界を表示しています'
          : has('[data-list-state="error"],[data-target-missing="error"]') ? '取得失敗の状態を表示しています' : null,
      }
    })
    if (state.failure) throw new Error(state.failure)
    if (state.content && !state.busy && state.fontsReady && state.imagesReady && pending.size === 0) {
      readySince ??= performance.now()
      // 親の応答後に始まる子の取得と描画も待つ（既存の本文待機と同じ安定期間）。
      if (performance.now() - readySince >= 200) return
    } else readySince = null
    await page.waitForTimeout(50)
  }
  const paths = [...pending].slice(0, 3).map(request => new URL(request.url()).pathname)
  throw new Error(`画面の準備が終わりません: content=${state?.content} busy=${state?.busy} fontsReady=${state?.fontsReady} imagesReady=${state?.imagesReady} pendingApi=${pending.size} paths=${JSON.stringify(paths)}`)
}
