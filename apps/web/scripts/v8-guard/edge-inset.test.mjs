import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import scan from './edge-inset-browser.mjs'
import { measurePage } from './layout-defects.mjs'

// 板（幅 1000）・題は左 24。帯・カード・知らせを板の直下に置き、内側の余白の有無で判定を確かめる。
const board = body => `<main style="font:16px/20px sans-serif"><div data-page-template="list" style="width:1000px;margin:0;padding:0;background:#fff">
  <header data-template-region="heading" style="padding:16px 24px;box-shadow:0 1px 0 #0001"><h1 data-page-title>タグ</h1></header>
  ${body}
</div></main>`
// Keep the fixture above the detector's 24px height threshold on every OS.
const band = style => `<div id="target" data-kpi-strip style="min-height:40px;display:grid;grid-auto-flow:column;border-block:1px solid #0001;${style}"><div>未使用 63件</div><div>付けている友だち 5人</div></div>`
const card = style => `<section id="target" style="border-radius:12px;box-shadow:0 0 0 1px #0001;height:80px;${style}">中身</section>`
const notice = style => `<div id="target" role="status" style="background:#fff7ed;height:40px;${style}">お知らせ</div>`

test('数の帯・カード・知らせが板の端にくっつくと落ち、題と同じ内側の余白に収めると通る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    for (const [name, part] of [['band', band], ['card', card], ['notice', notice]]) {
      await page.setContent(board(part('margin:0')))
      const broken = await page.evaluate(scan)
      assert.equal(broken.length, 1, name)
      assert.equal(broken[0].kind, 'edge-hug')
      assert.deepEqual(broken[0].measure, { left: 0, right: 0, inset: 24 })
      // 片側だけ（左はそろい、右だけ板の端）も落ちる。
      await page.setContent(board(part('margin:0 0 0 24px')))
      assert.deepEqual((await page.evaluate(scan)).map(f => f.measure.right), [0], name)
      await page.setContent(board(part('margin:0 24px')))
      assert.deepEqual(await page.evaluate(scan), [], name)
    }
  } finally { await browser.close() }
})

test('題も帯も一緒に12px・0pxへ縮める故障を見逃さない', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    for (const inset of [12, 0]) {
      await page.setContent(board(band(`margin:0 ${inset}px`)).replace('padding:16px 24px', `padding:16px ${inset}px`))
      const findings = await page.evaluate(scan)
      assert.ok(findings.some(f => f.text === 'title'))
      assert.ok(findings.some(f => f.text === 'band'))
    }
  } finally { await browser.close() }
})

test('表の行の線・左の列・頭の線は端まで引いてよい', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    await page.setContent(board(`<div style="display:flex"><nav data-template-region="folders" style="width:200px;border-right:1px solid #0001"><div style="border-radius:12px;box-shadow:0 0 0 1px #0001;height:40px;width:200px">すべて</div></nav>
      <table style="width:800px;border-collapse:collapse"><tr style="border-bottom:1px solid #0001"><td style="padding:12px 24px">EC顧客連携済み</td></tr></table></div>`))
    assert.deepEqual(await page.evaluate(scan), [])
    // 下に浮かせて置く追従の帯は決まった浮かせ方（12）なので数えない。
    await page.setContent(board('<div data-shared-part="sticky-bar" style="margin:0 12px;border-radius:12px;box-shadow:0 0 0 1px #0001;height:56px">保存する</div>'))
    assert.deepEqual(await page.evaluate(scan), [])
  } finally { await browser.close() }
})

test('題が印の分だけ右にある板でも、標準の内側の余白（24）を守るカードは通し、24 より端へ寄ると落ちる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    const avatarBoard = style => `<style>:root{--tpl-list-inset:24px}</style><main><div data-page-template="detail" style="width:1000px;background:#fff">
      <header data-template-region="heading" style="display:flex;gap:16px;padding:16px 24px"><span style="width:48px;height:48px"></span><h1 data-page-title>Kenta</h1></header>
      ${card(style)}</div></main>`
    await page.setContent(avatarBoard('margin:0 24px'))
    assert.deepEqual(await page.evaluate(scan), [])
    await page.setContent(avatarBoard('margin:0 16px'))
    assert.deepEqual((await page.evaluate(scan)).map(f => f.measure), [{ left: 16, right: 16, inset: 24 }])
  } finally { await browser.close() }
})

test('崩れの見張り（layout-defects）がこの判定を含む', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    await page.setContent(board(band('margin:0')))
    assert.ok((await measurePage(page)).some(f => f.kind === 'edge-hug'))
    await page.setContent(board(band('margin:0 24px')))
    assert.ok(!(await measurePage(page)).some(f => f.kind === 'edge-hug'))
  } finally { await browser.close() }
})

test('表の線は端まで伸びても中身と道具には内側の余白が要る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 600 } })
    await page.setContent(board('<div data-template-region="toolbar" style="height:40px">道具</div><table style="width:100%;border-collapse:collapse"><tr><td>名前</td></tr></table>'))
    assert.ok((await page.evaluate(scan)).some(f => f.text === 'toolbar'))
    assert.ok((await page.evaluate(scan)).some(f => f.text === 'table-content'))
    await page.locator('[data-template-region="toolbar"]').evaluate(el => { el.style.marginInline = '24px' })
    await page.locator('td').evaluate(el => { el.style.paddingInline = '24px' })
    assert.deepEqual(await page.evaluate(scan), [])
  } finally { await browser.close() }
})

test('横送りできる比較表は窓の内側の余白で測り、窓自体の右端越えは落とす', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 600 } })
    await page.setContent(board('<div id="scroll" style="width:952px;margin:0 24px;overflow-x:auto"><table style="width:1600px;border-collapse:collapse"><tr><td style="padding:12px 24px">比較の項目</td></tr></table></div>'))
    assert.deepEqual(await page.evaluate(scan), [])
    await page.locator('#scroll').evaluate(el => { el.style.width = '1000px' })
    assert.ok((await page.evaluate(scan)).some(f => f.text === 'table-content'))
  } finally { await browser.close() }
})

test('タグの数の帯は1024・1152・1440で題と道具の内側の端との差が0', async () => {
  const { openPage } = await import('./browser-env.mjs')
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1024, 1152, 1440]) {
      const page = await openPage(browser, { baseUrl: process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310', route: '/tags', width, stable: true })
      const measured = await page.evaluate(() => {
        const frame = document.querySelector('[data-page-template]')
        const heading = frame.querySelector('[data-template-region="heading"]')
        const band = frame.querySelector('[data-kpi-strip]')
        const tools = frame.querySelector('[data-template-region="toolbar"]')
        if (!heading || !band || !tools) throw new Error('題・帯・道具がありません')
        const h = heading.getBoundingClientRect(), b = band.getBoundingClientRect(), t = tools.getBoundingClientRect()
        return { left: b.left - h.left - parseFloat(getComputedStyle(heading).paddingLeft), right: t.right - parseFloat(getComputedStyle(tools).paddingRight) - b.right }
      })
      assert.deepEqual(measured, { left: 0, right: 0 }, String(width))
      await page.close()
    }
  } finally { await browser.close() }
})


test('受信箱の会話一覧の題は16pxを守り、縮小や他の型への持ち出しは落ちる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 600 } })
    const inbox = (inset, kind = 'inbox', pane = true) => `<main><div data-page-template="${kind}" style="width:1000px;background:#fff"><div ${pane ? 'data-inbox-v4="conversation-list"' : ''} style="padding-left:${inset}px"><h1 data-page-title style="margin:0">共有メール</h1></div>${card('margin:0 24px')}</div></main>`
    await page.setContent(inbox(16))
    assert.deepEqual(await page.evaluate(scan), [])
    for (const inset of [12, 0]) {
      await page.setContent(inbox(inset))
      assert.ok((await page.evaluate(scan)).some(f => f.text === 'title'))
    }
    for (const [kind, pane] of [['list', true], ['inbox', false]]) {
      await page.setContent(inbox(16, kind, pane))
      assert.ok((await page.evaluate(scan)).some(f => f.text === 'title'))
    }
    await page.setContent(inbox(16).replace('margin:0 24px', 'margin:0 16px'))
    assert.ok((await page.evaluate(scan)).some(f => f.text === 'card'))
  } finally { await browser.close() }
})

// 板（x=100、幅1000）の中に、板と同じ地の枠を置く。枠は地が同じなので目には見えない。
const nested = ({ frame, part, ground = '#fafafb', surface = 'box-shadow:0 0 0 1px #0001', title = 24 }) => `<style>body{margin:0;background:#f2f3f5}</style>
  <main style="position:relative;width:1000px;margin-left:100px;background:#fafafb;font:16px/20px sans-serif;${surface}"><div id="frame" data-page-template="restaurant" style="background:${ground};${frame}">
  <header data-template-region="heading" style="padding:16px 0"><h1 data-page-title style="position:absolute;left:${title}px;margin:0">予約台帳</h1><div style="height:20px"></div></header>${part}</div></main>`

test('余白は目に見える板の端から測り、内側へ寄せた枠の分も数える', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    const measures = async html => { await page.setContent(html); return (await page.evaluate(scan)).map(f => [f.text, f.measure.left, f.measure.right]) }
    for (const [name, part] of [['band', band], ['card', card], ['notice', notice]]) {
      assert.deepEqual(await measures(nested({ frame: 'margin:0 24px', part: part('margin:0') })), [], `${name}：枠が24寄り中身が0`)
      assert.deepEqual(await measures(nested({ frame: 'margin:0', part: part('margin:0') })), [[name, 0, 0]], `${name}：枠も中身も0`)
      assert.deepEqual(await measures(nested({ frame: 'margin:0', part: part('margin:0 24px') })), [], `${name}：枠が0で中身が24`)
      assert.deepEqual(await measures(nested({ frame: 'margin:0 24px 0 0', part: part('margin:0') })), [[name, 0, 24]], `${name}：左だけ0`)
      assert.deepEqual(await measures(nested({ frame: 'margin:0 0 0 24px', part: part('margin:0') })), [[name, 24, 0]], `${name}：右だけ0`)
      assert.deepEqual(await measures(nested({ frame: 'margin:0 24px', part: part('margin:0 -24px') })), [[name, 0, 0]], `${name}：枠は24寄り中身が板の端まで広がる`)
      assert.deepEqual(await measures(nested({ frame: 'margin:0 12px', part: part('margin:0') })), [[name, 12, 12]], `${name}：枠の寄りが足りない`)
    }
  } finally { await browser.close() }
})

test('枠が板からはみ出すと、中身の余白が足りていても落ちる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 600 } })
    const texts = async (frame, part) => { await page.setContent(nested({ frame, part: band(part) })); return (await page.evaluate(scan)).map(f => [f.text, f.measure.left, f.measure.right]) }
    assert.deepEqual(await texts('margin:0 -24px', 'margin:0 24px'), [['frame', -24, -24], ['band', 0, 0]])
    assert.deepEqual(await texts('margin:0 -24px', 'margin:0 48px'), [['frame', -24, -24]])
    assert.deepEqual(await texts('margin:0 -24px 0 0', 'margin:0 48px 0 24px'), [['frame', 0, -24]])
    assert.deepEqual(await texts('margin:0 0 0 -24px', 'margin:0 24px 0 48px'), [['frame', -24, 0]])
  } finally { await browser.close() }
})

test('枠が自分の地・線・影で見えている時は、寄せた分を足さず枠の端から測る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    const seen = async options => { await page.setContent(nested({ part: band('margin:0'), title: 48, ...options })); return (await page.evaluate(scan)).map(f => [f.text, f.measure.left, f.measure.right]) }
    assert.deepEqual(await seen({ frame: 'margin:0 24px', ground: '#fff' }), [['band', 0, 0]], '地の色が違う')
    assert.deepEqual(await seen({ frame: 'margin:0 24px;border:1px solid #ccc' }), [['band', 1, 1]], '左右に線がある')
    assert.deepEqual(await seen({ frame: 'margin:0 24px;box-shadow:0 1px 2px #0003' }), [['band', 0, 0]], '影がある')
    // 外側へ見えない印（内側だけの影・透けた地）は、枠を板にしない。
    assert.deepEqual(await seen({ frame: 'margin:0 24px;box-shadow:inset 0 1px 0 #0001' }), [], '内側だけの影')
    assert.deepEqual(await seen({ frame: 'margin:0 24px', ground: 'transparent' }), [], '透けた地')
    // 見える面がどこにも無ければ、枠の端から測る。
    await page.setContent(nested({ part: band('margin:0'), title: 48, frame: 'margin:0 24px', ground: 'transparent', surface: 'background:none' }))
    assert.deepEqual((await page.evaluate(scan)).map(f => [f.text, f.measure.left, f.measure.right]), [['band', 0, 0]])
  } finally { await browser.close() }
})

// 枠は見えないまま左右24内側に寄り、帯は枠の端に付く。見える境界の有無だけを変えて端の取り方を確かめる。
const readEdges = async (page, html) => { await page.setContent(html); return (await page.evaluate(scan)).map(f => [f.text, f.measure.left, f.measure.right]) }
const plainMain = (surface, { page = '', frame = '', wrap = '' } = {}) => `<style>body{margin:0;${page}}</style>
  <main style="position:relative;width:1000px;margin-left:100px;font:16px/20px sans-serif;${surface}"><div style="${wrap}"><div data-page-template="list" style="margin:0 24px;${frame}">
  <header data-template-region="heading"><h1 data-page-title style="margin:0;position:relative;left:24px">タグ</h1></header>${band('margin:0')}</div></div></main>`

test('外側の面が目に見えない時は板と数えず、枠の端から測る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    for (const surface of [
      'background:rgba(255,255,255,0)', 'border:1px solid transparent', 'border:0 solid #000', 'outline:1px solid transparent',
      'box-shadow:0 0 #0000', 'box-shadow:0 0 0 0 #000', 'box-shadow:0 0 0 1px transparent', 'box-shadow:0 1px 0 #0002', 'box-shadow:0 4px 2px -4px #000',
      'box-shadow:inset 0 1px 0 #0002', 'box-shadow:inset 0 0 0 1px #0000', 'background:#fff', 'background:rgba(255,255,255,.5)',
    ]) assert.deepEqual(await readEdges(page, plainMain(surface)), [['band', 0, 0]], surface)
    // body が透けていても、後ろは白として比べる。
    assert.deepEqual(await readEdges(page, plainMain('background:#fff', { page: 'background:transparent' })), [['band', 0, 0]])
    // 同じ外側が本当に見えていれば、寄せた24を余白に数える。
    for (const surface of ['background:#fafafb', 'background:oklch(0.9 0.05 200)', 'border:1px solid #ccc', 'outline:1px solid #ccc', 'box-shadow:0 0 0 1px #0002', 'box-shadow:0 1px 2px #0003', 'box-shadow:inset 0 0 0 1px #0002', 'box-shadow:0 0 #0000, 0 0 0 1px #0002'])
      assert.deepEqual(await readEdges(page, plainMain(surface)), [], surface)
  } finally { await browser.close() }
})

test('枠の線が外枠・全周の内側の線・片側だけの線でも、その端で止まる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    const seen = frame => readEdges(page, plainMain('background:#fafafb', { page: 'background:#f2f3f5', frame }))
    assert.deepEqual(await seen('outline:1px solid #ccc'), [['band', 0, 0]])
    assert.deepEqual(await seen('box-shadow:inset 0 0 0 1px #0002'), [['band', 0, 0]])
    assert.deepEqual(await seen('background-image:linear-gradient(#eee,#ddd)'), [['band', 0, 0]])
    // 片側だけの線・影は、その側だけの端になる。反対側は外の板まで測る。
    assert.deepEqual(await seen('border-left:1px solid #ccc'), [['band', 1, 24]])
    assert.deepEqual(await seen('border-right:1px solid #ccc'), [['band', 24, 1]])
    assert.deepEqual(await seen('box-shadow:-1px 0 0 #0002'), [['band', 0, 24]])
    assert.deepEqual(await seen('box-shadow:1px 0 0 #0002'), [['band', 24, 0]])
    assert.deepEqual(await seen('box-shadow:inset 1px 0 0 #0002'), [['band', 0, 24]])
    assert.deepEqual(await seen('box-shadow:inset -1px 0 0 #0002'), [['band', 24, 0]])
    // 枠と main の間にある面でも止まる。左の線は間の面、右は外の板。
    assert.deepEqual(await readEdges(page, plainMain('background:#fafafb', { page: 'background:#f2f3f5', wrap: 'margin-left:24px;border-left:1px solid #ccc', frame: 'margin:0 24px 0 0' })), [['band', 1, 24]])
  } finally { await browser.close() }
})

test('型の枠が main を包む時も止まり、見える main か枠の端から測る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    const outside = (body, frame, main, part) => `<style>body{margin:0;${body}}</style><div data-page-template="list" style="width:1000px;margin-left:100px;${frame}"><main style="${main}"><h1 data-page-title style="margin:0 0 0 24px">タグ</h1>${band(part)}</main></div>`
    for (const body of ['', 'background:#f2f3f5']) {
      assert.deepEqual(await readEdges(page, outside(body, '', '', 'margin:0')), [['band', 0, 0]])
      assert.deepEqual(await readEdges(page, outside(body, '', '', 'margin:0 24px')), [])
      assert.deepEqual(await readEdges(page, outside(body, 'padding:0 24px;box-sizing:border-box', 'border:1px solid #ccc', 'margin:0')), [['band', 1, 1]])
    }
  } finally { await browser.close() }
})

test('読み込み失敗の1枚（PageLoadFrame 内の ListState）は権限なしの1枚と同じ左右24の内側に収まる', async () => {
  const { mockFetch } = await import('./mock-local.mjs')
  const baseUrl = process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310'
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const measureState = async (status) => {
        const apiFetch = async (method, path) => {
          if (method === 'GET' && path.startsWith('/api/hq/billing/musubo/resumption')) {
            return {
              status,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ success: false, error: status === 403 ? 'forbidden' : 'server error' }),
            }
          }
          return mockFetch(method, path)
        }
        const page = await openPage(browser, { baseUrl, route: '/hq/billing/resume/complete', width, settleMs: 1200, apiFetch })
        try {
          await page.waitForSelector('[data-target-missing]')
          const box = await page.evaluate(() => {
            const frame = document.querySelector('[data-page-template]')
            const heading = frame.querySelector('[data-template-region="heading"]')
            const card = frame.querySelector('[data-target-missing]')
            const f = frame.getBoundingClientRect()
            const h = heading.getBoundingClientRect()
            const c = card.getBoundingClientRect()
            const headPadLeft = parseFloat(getComputedStyle(heading).paddingLeft)
            const headPadRight = parseFloat(getComputedStyle(heading).paddingRight)
            return {
              left: Math.round(c.left - f.left),
              right: Math.round(f.right - c.right),
              headingInnerLeft: Math.round(h.left + headPadLeft - f.left),
              headingInnerRight: Math.round(f.right - (h.right - headPadRight)),
            }
          })
          const findings = await page.evaluate(scan)
          return { box, findings }
        } finally {
          await page.close()
        }
      }
      const forbidden = await measureState(403)
      const serverError = await measureState(500)
      assert.deepEqual(forbidden.findings, [], `403 ${width}`)
      assert.deepEqual(serverError.findings, [], `500 ${width}`)
      assert.equal(serverError.box.left, 24, `500 left ${width}`)
      assert.equal(serverError.box.right, 24, `500 right ${width}`)
      assert.deepEqual(serverError.box, forbidden.box, `500 と 403 の左右余白一致 ${width}`)

      const wrappedPage = await openPage(browser, {
        baseUrl,
        route: '/webhooks/edit?id=wh-1',
        width,
        settleMs: 600,
        apiFetch: async (method, path) => {
          if (method === 'GET' && path.startsWith('/api/staff/me')) {
            return {
              status: 200,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                success: true,
                data: {
                  id: 'staff-view',
                  name: '閲覧担当',
                  role: 'staff',
                  accountScope: 'all',
                  permissions: ['webhooks', '/webhooks'],
                  permissionViewKeys: ['webhooks', '/webhooks'],
                },
              }),
            }
          }
          if (method === 'GET' && path.includes('/webhooks') && path.includes('wh-1')) {
            return {
              status: 200,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                success: true,
                data: { id: 'wh-1', name: 'Slack通知', url: 'https://hooks.example.com', eventTypes: ['friend.added'], maxRetries: 3, isActive: true },
              }),
            }
          }
          return mockFetch(method, path)
        },
      })
      try {
        await wrappedPage.evaluate(() => {
          localStorage.setItem('lh_staff_role', 'staff')
          localStorage.setItem('lh_staff_permissions', JSON.stringify(['webhooks', '/webhooks']))
          localStorage.setItem('lh_staff_view_permissions', JSON.stringify(['webhooks', '/webhooks']))
        })
        await wrappedPage.reload({ waitUntil: 'domcontentloaded' })
        await wrappedPage.waitForSelector('[data-page-template] [data-design-part="notice"]')
        const noticeBox = await wrappedPage.evaluate(() => {
          const frame = document.querySelector('[data-page-template]')
          const notice = frame.querySelector('[data-design-part="notice"]')
          const f = frame.getBoundingClientRect()
          const n = notice.getBoundingClientRect()
          return { left: Math.round(n.left - f.left), right: Math.round(f.right - n.right) }
        })
        assert.deepEqual(noticeBox, { left: 24, right: 24 }, `PageLoadFrame wrapped notice ${width}`)
        assert.deepEqual(await wrappedPage.evaluate(scan), [], `PageLoadFrame wrapped findings ${width}`)
      } finally {
        await wrappedPage.close()
      }
    }
  } finally {
    await browser.close()
  }
})

test('列型の表・平らにした表包みのお知らせ・狭い設定の隣本文も板の端にくっつかない', async () => {
  const { mockFetch } = await import('./mock-local.mjs')
  const baseUrl = process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310'
  const browser = await connectGuardBrowser()
  try {
    for (const route of ['/webhooks?tab=interactions', '/webinars', '/nen-campaigns?tab=columns', '/line-notifications/operator/new']) {
      for (const width of [1024, 1152, 1440]) {
        const page = await openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: mockFetch })
        try {
          assert.deepEqual(await page.evaluate(scan), [], `${width} ${route}`)
        } finally {
          await page.close()
        }
      }
    }
  } finally {
    await browser.close()
  }
})

test('数の帯と同じ段に置いた閲覧のみの帯は左右24を二重に足さず帯と端がそろう', async () => {
  const { mockFetch } = await import('./mock-local.mjs')
  const baseUrl = process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310'
  const viewerApiFetch = async (method, path) => {
    const res = await mockFetch(method, path)
    if (method === 'GET' && path.startsWith('/api/staff/me') && res.status === 200) {
      const j = JSON.parse(res.body)
      j.data = {
        ...j.data,
        role: 'staff',
        readOnly: true,
        permissions: [],
        permissionViewKeys: ['/conversions?tab=affiliates', '/conversions'],
      }
      return { ...res, body: JSON.stringify(j) }
    }
    return res
  }
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const page = await openPage(browser, { baseUrl, route: '/affiliates?tab=payment', width, stable: true, requireSuccess: true, apiFetch: viewerApiFetch })
      try {
        await page.evaluate(() => {
          localStorage.setItem('lh_staff_role', 'staff')
          localStorage.setItem('lh_staff_permissions', '[]')
          localStorage.setItem('lh_staff_view_permissions', JSON.stringify(['affiliates']))
        })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.waitForSelector('[data-kpi-strip]')
        const box = await page.evaluate(() => {
          const frame = document.querySelector('[data-page-template]')
          const band = frame.querySelector('[data-kpi-strip]')
          const ro = [...frame.querySelectorAll('[data-design-part="notice"]')].find((n) => n.textContent?.includes('閲覧のみで見ています'))
          const f = frame.getBoundingClientRect()
          const b = band.getBoundingClientRect()
          const r = ro.getBoundingClientRect()
          return {
            bandLeft: Math.round(b.left - f.left),
            bandRight: Math.round(f.right - b.right),
            noticeLeft: Math.round(r.left - f.left),
            noticeRight: Math.round(f.right - r.right),
          }
        })
        assert.deepEqual(box, { bandLeft: 24, bandRight: 24, noticeLeft: 24, noticeRight: 24 }, `${width}`)
        assert.deepEqual(await page.evaluate(scan), [], `findings ${width}`)
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
})

test('説明だけを型へ渡す一覧は空の道具領域を畳み、数の帯と検索の間隔および見出しの説明表示を保つ', async () => {
  const { mockFetch } = await import('./mock-local.mjs')
  const baseUrl = process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310'
  const browser = await connectGuardBrowser()
  const measureNenGap = () => {
    const band = document.querySelector('[data-kpi-strip]')
    const input = document.querySelector('input[type="search"], input[placeholder*="探す"], input[placeholder*="検索"]')
    const searchBox = input?.closest('[data-toolbar-search]') || input?.parentElement || input
    const region = document.querySelector('[data-template-region="toolbar"]')
    const b = band.getBoundingClientRect()
    const s = searchBox.getBoundingClientRect()
    const r = region.getBoundingClientRect()
    return {
      display: getComputedStyle(region).display,
      regionHeight: Math.round(r.height),
      gap: Math.round(s.top - b.bottom),
    }
  }
  try {
    for (const route of ['/nen/members', '/nen-campaigns?tab=columns', '/nen/health', '/nen/pets']) {
      const page = await openPage(browser, { baseUrl, route, width: 1152, stable: true, requireSuccess: true, apiFetch: mockFetch })
      try {
        const clean = await page.evaluate(measureNenGap)
        assert.equal(clean.display, 'none', `${route} display`)
        assert.equal(clean.regionHeight, 0, `${route} regionHeight`)
        assert.ok(Math.abs(clean.gap - 24) <= 1, `${route} gap=${clean.gap}`)

        await page.getByRole('button', { name: 'この画面の説明' }).click()
        const explVisible = await page.evaluate(() => {
          const el = document.querySelector('[data-screen-explanation]')
          return Boolean(el && el.getBoundingClientRect().height > 0 && el.textContent.trim().length > 10)
        })
        assert.equal(explVisible, true, `${route} explanation popover`)

        if (route === '/nen/members') {
          const fault = await page.addStyleTag({ content: '[data-template-region="toolbar"][data-explanation-only]{display:flex!important}' })
          const broken = await page.evaluate(measureNenGap)
          assert.ok(broken.regionHeight >= 20 && broken.gap >= 44, `fault detected: ${JSON.stringify(broken)}`)
          await fault.evaluate((el) => el.remove())
          const restored = await page.evaluate(measureNenGap)
          assert.equal(restored.display, 'none')
          assert.ok(Math.abs(restored.gap - 24) <= 1)
        }
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
})

test('一覧の本文に置いた道具の段と失敗・権限不足の状態表示も白い板の左右24pxにそろう', async () => {
  const { mockFetch } = await import('./mock-local.mjs')
  const baseUrl = process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310'
  const browser = await connectGuardBrowser()
  const measureToolbarAndState = () => {
    const frame = document.querySelector('[data-page-template]')
    const toolbar = frame.querySelector('[data-shared-part="list-toolbar"]')
    const input = frame.querySelector('input[type="search"], input[placeholder*="探す"], input[placeholder*="検索"]')
    const searchBox = input?.closest('[data-toolbar-search]') || input
    const state = frame.querySelector('[data-list-state]')
    const f = frame.getBoundingClientRect()
    const t = toolbar.getBoundingClientRect()
    const s = searchBox.getBoundingClientRect()
    const st = state ? state.getBoundingClientRect() : null
    return {
      toolbarLeft: Math.round(t.left - f.left),
      toolbarRight: Math.round(f.right - t.right),
      searchLeft: Math.round(s.left - f.left),
      stateLeft: st ? Math.round(st.left - f.left) : null,
      stateRight: st ? Math.round(f.right - st.right) : null,
    }
  }
  try {
    for (const width of [1152, 1440]) {
      for (const route of ['/nen/members', '/nen-campaigns', '/nen-campaigns?tab=columns', '/nen/health', '/nen/pets']) {
        const page = await openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: mockFetch })
        try {
          const box = await page.evaluate(measureToolbarAndState)
          assert.equal(box.toolbarLeft, 24, `${route} ${width} toolbarLeft`)
          assert.equal(box.toolbarRight, 24, `${route} ${width} toolbarRight`)
          assert.equal(box.searchLeft, 24, `${route} ${width} searchLeft`)
          assert.deepEqual(await page.evaluate(scan), [], `${route} ${width} findings`)

          if (route === '/nen/health' && width === 1440) {
            const fault = await page.addStyleTag({ content: '[data-shared-part="list-toolbar"]{margin-inline:0!important;padding-inline:24px!important}' })
            const broken = await page.evaluate(measureToolbarAndState)
            assert.equal(broken.toolbarLeft, 0)
            assert.equal(broken.toolbarRight, 0)
            await fault.evaluate((el) => el.remove())
          }
        } finally {
          await page.close()
        }
      }

      const colErrorPage = await openPage(browser, {
        baseUrl,
        route: '/nen-campaigns?tab=columns',
        width,
        settleMs: 800,
        apiFetch: async (method, path) => {
          if (path.includes('/nen') && path.includes('column')) {
            return { status: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: false, error: 'server error' }) }
          }
          return mockFetch(method, path)
        },
      })
      try {
        await colErrorPage.waitForSelector('[data-list-state="error"]')
        const box = await colErrorPage.evaluate(measureToolbarAndState)
        assert.deepEqual(box, { toolbarLeft: 24, toolbarRight: 24, searchLeft: 24, stateLeft: 24, stateRight: 24 }, `columns error ${width}`)
        assert.deepEqual(await colErrorPage.evaluate(scan), [], `columns error findings ${width}`)
      } finally {
        await colErrorPage.close()
      }

      const forbiddenPage = await openPage(browser, {
        baseUrl,
        route: '/nen/health',
        width,
        settleMs: 800,
        apiFetch: async (method, path) => {
          if (path.includes('/nen') && path.includes('health')) {
            return { status: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: false, error: 'forbidden' }) }
          }
          return mockFetch(method, path)
        },
      })
      try {
        await forbiddenPage.waitForSelector('[data-list-state="forbidden"]')
        const box = await forbiddenPage.evaluate(measureToolbarAndState)
        assert.deepEqual(box, { toolbarLeft: 24, toolbarRight: 24, searchLeft: 24, stateLeft: 24, stateRight: 24 }, `health forbidden ${width}`)
        assert.deepEqual(await forbiddenPage.evaluate(scan), [], `health forbidden findings ${width}`)
      } finally {
        await forbiddenPage.close()
      }
    }
  } finally {
    await browser.close()
  }
})
