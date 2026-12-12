import test from 'node:test'
import assert from 'node:assert/strict'
import { assessKpiNumberPresence, inspectKpiNumberPresence } from './kpi-number-presence.mjs'
import { connectGuardBrowser } from './browser-session.mjs'

const visible = (overrides = {}) => ({
  expected: true, text: '7', nodePresent: true, fontSize: 34, opacity: 1,
  glyphs: [{ text: '7', width: 21, height: 41, visibleWidth: 21, visibleHeight: 36 }],
  ...overrides,
})

test('実画面の反例：0pxの7は、0pxの窓の内側でも欠落として検出する', () => {
  const missing = visible({ fontSize: 0, glyphs: [{ text: '7', width: 0, height: 0, visibleWidth: 0, visibleHeight: 0 }] })
  assert.ok(assessKpiNumberPresence(missing).includes('zero-font'))
  assert.ok(assessKpiNumberPresence(missing).includes('missing-glyph'))
})

test('見える0・途中の縮んだ桁・本当の値の代わりに描く装飾を欠落としない', () => {
  assert.deepEqual(assessKpiNumberPresence(visible()), [])
  assert.deepEqual(assessKpiNumberPresence(visible({ text: '0' })), [])
  assert.deepEqual(assessKpiNumberPresence(visible({ glyphs: [{ width: 21, height: 18, visibleWidth: 21, visibleHeight: 18 }] })), [])
})

test('透明・完全に切られた桁・数字ノードや文字の欠落も検出する', () => {
  assert.ok(assessKpiNumberPresence(visible({ opacity: 0 })).includes('transparent'))
  assert.ok(assessKpiNumberPresence(visible({ glyphs: [{ width: 21, height: 41, visibleWidth: 0, visibleHeight: 36 }] })).includes('clipped-glyph'))
  assert.ok(assessKpiNumberPresence(visible({ nodePresent: false })).includes('missing-node'))
  assert.ok(assessKpiNumberPresence(visible({ text: '', glyphs: [] })).includes('missing-text'))
})

test('未取得・読み込み中・意図して隠したカードは数字の欠落として数えない', () => {
  assert.deepEqual(assessKpiNumberPresence(visible({ expected: false, text: '—', glyphs: [] })), [])
})

test('ほぼ読めない縮小・単位と札のはみ出しや重なりも見つける', () => {
  assert.ok(assessKpiNumberPresence(visible({ fontSize: 3.2 })).includes('unreadable-font'))
  assert.ok(assessKpiNumberPresence(visible({ unitOutside: true })).includes('unit-outside'))
  assert.ok(assessKpiNumberPresence(visible({ unitOverlap: true })).includes('unit-overlap'))
  assert.ok(assessKpiNumberPresence(visible({ badgeOverlap: true })).includes('badge-overlap'))
})

test('実ブラウザで採取から判定まで：0px・小さい字・途中の装飾・0・未取得・読み込み中', { skip: !process.env.V8_GUARD_BROWSER_WS }, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const card = (title, body, attributes = '') => `<div data-design-version="v8" data-kpi-presentation="band" ${attributes} style="width:200px"><span data-kpi-label>${title}</span>${body}</div>`
    const number = (text, style = '') => `<span data-kpi-value><span data-kpi-number style="${style}">${text}</span></span>`
    await page.setContent(`<style>body{font-size:34px}p{margin:0}.fit{container-type:inline-size}.fit [data-kpi-number]{font-size:min(34px,calc((100cqi - 62px)/0.62))}</style><main>
      ${card('0px', `<p class="fit" style="width:57.65625px">${number('7')}</p>`)}
      ${card('小さすぎる', `<p class="fit" style="width:64px">${number('7')}</p>`)}
      ${card('0', number('0'))}
      ${card('装飾', '<span data-kpi-value><span data-kpi-number style="opacity:0">7</span><span data-kpi-roll style="font-size:34px;display:block;transform:rotateX(-60deg)">7</span></span>')}
      ${card('未取得', number('—'))}
      ${card('読み込み中', '<div data-kpi-skeleton></div>', 'aria-busy="true"')}
      ${card('単位はみ出し', number('7') + '<span data-kpi-unit style="position:relative;left:210px">人</span>')}
      ${card('単位と札', number('7') + '<span style="position:relative;display:inline-block;width:60px"><span data-kpi-unit style="position:absolute;left:0">人</span><span data-kpi-badge style="position:absolute;left:0">+2</span></span>')}
      ${card('数字と札', '<span style="position:relative;display:block;height:40px">' + number('7') + '<span data-kpi-badge style="position:absolute;left:0;top:0">+2</span></span>')}
      ${card('ノード欠落', '<span data-kpi-value></span><span data-kpi-unit>人</span>')}
    </main>`)
    const rows = (await page.evaluate(inspectKpiNumberPresence)).map(row => ({ ...row, failures: assessKpiNumberPresence(row) }))
    const get = title => rows.find(row => row.title === title)
    assert.ok(get('0px').failures.includes('zero-font'))
    assert.ok(get('0px').failures.includes('missing-glyph'))
    assert.ok(get('小さすぎる').failures.includes('unreadable-font'))
    for (const title of ['0', '装飾', '未取得', '読み込み中']) assert.deepEqual(get(title).failures, [], title)
    assert.equal(get('装飾').surface, 'overlay')
    assert.ok(get('ノード欠落').failures.includes('missing-node'))
    assert.ok(get('単位はみ出し').failures.includes('unit-outside'))
    assert.ok(get('単位と札').failures.includes('unit-overlap'))
    assert.ok(get('数字と札').failures.includes('badge-overlap'))
    await page.close()
  } finally { await browser.close() }
})
