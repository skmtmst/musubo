import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq } from './friends-hq-fixture.mjs'
import { mockFetch } from './mock-local.mjs'
for (const width of [1024,1152,1440,1920]) test(`友だち・統括の修正画面の横はみ出し ${width}`,async()=>{
  const browser=await connectGuardBrowser()
  try{
    for(const route of ['/friends?tab=merged','/friends?tab=duplicates','/friends/migrations?tab=uid','/tags/fields/new','/hq','/hq/broadcasts']) {
      const page=await openFriendsHq(browser,route,width)
      try{
        await page.locator('[data-page-template]').first().waitFor()
        const bad=await page.evaluate(()=>{
          const targets=[document.documentElement,...document.querySelectorAll('[data-page-template],nav[aria-label="友だちの画面"] a, [data-list-toolbar] button, [data-list-toolbar] input')]
          return targets.filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&(r.right>innerWidth+1||r.left< -1)}).map(el=>({tag:el.tagName,label:el.getAttribute('aria-label'),right:el.getBoundingClientRect().right}))
        })
        assert.deepEqual(bad,[],`${route}: ${JSON.stringify(bad)}`)
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),route)
      } finally{await page.close()}
    }
  } finally{await browser.close()}
})

async function hqToolbarFetch(method, path) {
  const answered = await mockFetch(method, path)
  if (method === 'GET' && path === '/api/line-accounts' && answered.status === 200) {
    const json = JSON.parse(answered.body)
    if (Array.isArray(json?.data) && json.data.length > 0) {
      json.data[0].tokenExpiry = { status: 'expired', label: 'トークンの期限が切れています', daysLeft: null }
    }
    return { ...answered, body: JSON.stringify(json) }
  }
  return answered
}

function measureHqToolbar() {
  const bars = [...document.querySelectorAll('[data-list-toolbar]')]
  const bar = bars[0]
  if (!bar) return null
  const barRect = bar.getBoundingClientRect()
  const visible = (el) => {
    if (!el) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const folder = [...bar.querySelectorAll('button')].find((el) => visible(el) && (el.getAttribute('aria-label') || '').includes('フォルダ'))
  const searchBox = bar.querySelector('[data-toolbar-search]')
  const searchInput = bar.querySelector('input[type="search"]')
  const favorite = bar.querySelector('button[aria-label^="よく使う絞り込み"]')
  const viewGroup = bar.querySelector('[role="group"][aria-label="表示の切り替え"]')
  const cardBtn = bar.querySelector('button[aria-label="カード"]')
  const tableBtn = bar.querySelector('button[aria-label="表"]')
  const sort = bar.querySelector('button[aria-label="アカウントの並び順"]')
  const size = bar.querySelector('button[aria-label="アカウントの表示件数"]')
  const units = [
    ...(folder ? [{ key: 'folder', el: folder }] : []),
    { key: 'search', el: searchBox || searchInput },
    { key: 'favorite', el: favorite },
    { key: 'view', el: viewGroup },
    { key: 'sort', el: sort },
    { key: 'size', el: size },
  ]
  const controls = [
    ...(folder ? [{ key: 'folder', el: folder }] : []),
    { key: 'searchInput', el: searchInput },
    { key: 'favorite', el: favorite },
    { key: 'card', el: cardBtn },
    { key: 'table', el: tableBtn },
    { key: 'sort', el: sort },
    { key: 'size', el: size },
  ]
  if (units.some((item) => !visible(item.el)) || controls.some((item) => !visible(item.el))) {
    return { missing: [...units, ...controls].filter((item) => !visible(item.el)).map((item) => item.key) }
  }
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, centerY: r.top + r.height / 2 }
  }
  const unitBoxes = units.map((item) => ({ key: item.key, ...box(item.el) }))
  const controlBoxes = controls.map((item) => ({ key: item.key, ...box(item.el) }))
  const centers = controlBoxes.map((item) => item.centerY)
  const centerSpread = Math.max(...centers) - Math.min(...centers)
  const overlaps = []
  for (let i = 1; i < unitBoxes.length; i++) {
    if (unitBoxes[i].left < unitBoxes[i - 1].right - 1) {
      overlaps.push([unitBoxes[i - 1].key, unitBoxes[i].key, unitBoxes[i - 1].right, unitBoxes[i].left])
    }
  }
  const overflows = unitBoxes.filter((item) => item.left < barRect.left - 1 || item.right > barRect.right + 1 || item.right > innerWidth + 1)
  const wrappedButtons = [folder, favorite, sort, size].filter(Boolean).filter((btn) => {
    const r = btn.getBoundingClientRect()
    if (r.height > 40) return true
    const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (!(node.textContent || '').trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const lines = [...range.getClientRects()].filter((rect) => rect.width > 0.5 && rect.height > 0.5)
      if (lines.length > 1) return true
    }
    return false
  }).map((btn) => (btn.textContent || '').trim())
  const notice = [...document.querySelectorAll('[data-design-part="notice"]')].find((el) => !el.closest('article') && (el.textContent || '').includes('表示中のLINE接続の期限'))
  const noticeBox = notice ? box(notice) : null
  const pageEl = document.querySelector('.v8-page')
  return {
    toolbarCount: bars.length,
    fit: bar.getAttribute('data-toolbar-fit'),
    singleRowAttr: bar.hasAttribute('data-toolbar-single-row'),
    pageWidth: pageEl ? pageEl.getBoundingClientRect().width : null,
    hasFolderPicker: Boolean(folder),
    searchWidth: (searchBox || searchInput).getBoundingClientRect().width,
    centerSpread,
    overlaps,
    overflows,
    wrappedButtons,
    docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    filterActive: favorite.getAttribute('data-filter-active') === 'true',
    cardChecked: cardBtn.getAttribute('aria-pressed') === 'true',
    noticeInsideBar: notice ? bar.contains(notice) : null,
    noticeBelowBar: noticeBox ? noticeBox.top >= barRect.bottom - 1 : false,
    noticeFullWidth: noticeBox ? noticeBox.width >= barRect.width - 2 : false,
  }
}

function assertHqSingleRow(state, label) {
  assert.ok(state && !state.missing, `${label}: 必要な操作が揃う ${JSON.stringify(state)}`)
  assert.ok(state.centerSpread <= 4, `${label}: 操作の縦位置が1行にそろう (spread=${state.centerSpread})`)
  assert.equal(state.toolbarCount, 1, `${label}: 道具の段は1つ`)
  assert.equal(state.singleRowAttr, true, `${label}: singleRow 属性を持つ`)
  assert.notEqual(state.fit, 'wrap', `${label}: 折り返し判定にならない`)
  assert.deepEqual(state.overlaps, [], `${label}: 操作どうしが重ならない`)
  assert.deepEqual(state.overflows, [], `${label}: 道具の段からはみ出さない`)
  assert.deepEqual(state.wrappedButtons, [], `${label}: ボタンの途中で改行しない`)
  assert.equal(state.docOverflow, false, `${label}: 画面の横はみ出しがない`)
  assert.ok(state.searchWidth >= 119, `${label}: 検索欄が最小幅以上を保つ (${state.searchWidth})`)
  assert.equal(state.noticeInsideBar, false, `${label}: 期限の知らせは道具の段の外にある`)
  assert.equal(state.noticeBelowBar, true, `${label}: 期限の知らせが道具の段の下にある`)
  assert.equal(state.noticeFullWidth, true, `${label}: 期限の知らせが全幅で並ぶ`)
}

for (const width of [1024, 1152, 1280, 1440]) test(`統括のアカウント一覧の道具の段が1行にそろい期限の知らせが下に収まる ${width}`, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await openFriendsHq(browser, '/hq', width, hqToolbarFetch)
    try {
      await page.locator('[data-list-toolbar]').first().waitFor()
      await page.locator('[data-design-part="notice"]').first().waitFor()
      const state = await page.evaluate(measureHqToolbar)
      assertHqSingleRow(state, `width=${width}`)
      assert.equal(state.cardChecked, true, `width=${width}: 既定の表示はカード`)
      assert.equal(state.filterActive, false, `width=${width}: 既定は絞り込み未選択`)
      if (state.pageWidth !== null && state.pageWidth < 1100) {
        assert.equal(state.hasFolderPicker, true, `width=${width}: 狭い白い板ではフォルダ選択も同じ1行に収まる`)
      }

      // 故障対照：2段に落ちた場合は縦位置の検査が赤になることを確かめて元へ戻す。
      await page.locator('[data-list-toolbar] [role="group"][aria-label="表示の切り替え"]').evaluate((el) => {
        el.style.position = 'relative'
        el.style.top = '44px'
      })
      const dropped = await page.evaluate(measureHqToolbar)
      assert.throws(() => assertHqSingleRow(dropped, `fault-${width}`), /縦位置が1行にそろう/)
      await page.locator('[data-list-toolbar] [role="group"][aria-label="表示の切り替え"]').evaluate((el) => {
        el.style.removeProperty('position')
        el.style.removeProperty('top')
      })
      assertHqSingleRow(await page.evaluate(measureHqToolbar), `restored-${width}`)

      if (width === 1152) {
        await page.locator('[data-list-toolbar] button[aria-label^="よく使う絞り込み"]').click()
        await page.getByRole('menuitem', { name: /要確認/ }).click()
        const filtered = await page.evaluate(measureHqToolbar)
        assertHqSingleRow(filtered, 'filtered-1152')
        assert.equal(filtered.filterActive, true, '要確認を選ぶと選択中の印がつく')

        await page.locator('button[aria-label="表"]').click()
        await page.locator('tbody tr').first().waitFor()
        const tableToolbar = await page.evaluate(measureHqToolbar)
        const tableUrl = await page.evaluate(() => location.search)
        assertHqSingleRow(tableToolbar, 'table-1152')
        assert.match(tableUrl, /view=table/, '表に切り替えるとURLに保持される')
      }
    } finally {
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

function measureStandardToolbar(noticeText) {
  const bars = [...document.querySelectorAll('[data-shared-part="list-toolbar"]')]
  const bar = bars[0]
  if (!bar) return null
  const barRect = bar.getBoundingClientRect()
  const visible = (el) => {
    if (!el) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const folder = [...bar.querySelectorAll('button')].find((el) => visible(el) && (el.getAttribute('aria-label') || '') === 'フォルダ')
  const searchBox = bar.querySelector('[data-toolbar-search]')
  const searchInput = bar.querySelector('input[type="search"]')
  const favorite = bar.querySelector('button[aria-label^="よく使う絞り込み"]')
  const sort = bar.querySelector('button[aria-label="並び"]')
  const size = bar.querySelector('button[aria-label="表示件数"]')
  const units = [
    ...(folder ? [{ key: 'folder', el: folder }] : []),
    { key: 'search', el: searchBox || searchInput },
    { key: 'favorite', el: favorite },
    { key: 'sort', el: sort },
    { key: 'size', el: size },
  ]
  const controls = [
    ...(folder ? [{ key: 'folder', el: folder }] : []),
    { key: 'searchInput', el: searchInput },
    { key: 'favorite', el: favorite },
    { key: 'sort', el: sort },
    { key: 'size', el: size },
  ]
  if (units.some((item) => !visible(item.el)) || controls.some((item) => !visible(item.el))) {
    return { missing: [...units, ...controls].filter((item) => !visible(item.el)).map((item) => item.key) }
  }
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, centerY: r.top + r.height / 2 }
  }
  const unitBoxes = units.map((item) => ({ key: item.key, ...box(item.el) }))
  const controlBoxes = controls.map((item) => ({ key: item.key, ...box(item.el) }))
  const centers = controlBoxes.map((item) => item.centerY)
  const centerSpread = Math.max(...centers) - Math.min(...centers)
  const overlaps = []
  for (let i = 1; i < unitBoxes.length; i++) {
    if (unitBoxes[i].left < unitBoxes[i - 1].right - 1) {
      overlaps.push([unitBoxes[i - 1].key, unitBoxes[i].key, unitBoxes[i - 1].right, unitBoxes[i].left])
    }
  }
  const overflows = unitBoxes.filter((item) => item.left < barRect.left - 1 || item.right > barRect.right + 1 || item.right > innerWidth + 1)
  const wrappedButtons = [folder, favorite, sort, size].filter(Boolean).filter((btn) => {
    const r = btn.getBoundingClientRect()
    if (r.height > 40) return true
    const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (!(node.textContent || '').trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const lines = [...range.getClientRects()].filter((rect) => rect.width > 0.5 && rect.height > 0.5)
      if (lines.length > 1) return true
    }
    return false
  }).map((btn) => (btn.textContent || '').trim())
  const notice = noticeText
    ? [...document.querySelectorAll('[data-design-part="notice"]')].find((el) => visible(el) && (el.textContent || '').includes(noticeText))
    : null
  const noticeBox = notice ? box(notice) : null
  const pageEl = document.querySelector('.v8-page')
  return {
    toolbarCount: bars.length,
    fit: bar.getAttribute('data-toolbar-fit'),
    singleRowAttr: bar.hasAttribute('data-toolbar-single-row'),
    pageWidth: pageEl ? pageEl.getBoundingClientRect().width : null,
    hasFolderPicker: Boolean(folder),
    searchWidth: (searchBox || searchInput).getBoundingClientRect().width,
    centerSpread,
    overlaps,
    overflows,
    wrappedButtons,
    docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    filterActive: favorite.getAttribute('data-filter-active') === 'true',
    sortText: (sort.textContent || '').trim(),
    sizeText: (size.textContent || '').trim(),
    noticeInsideBar: notice ? bar.contains(notice) : null,
    noticeBelowBar: noticeBox ? noticeBox.top >= barRect.bottom - 1 : null,
    noticeFullWidth: noticeBox ? noticeBox.width >= barRect.width - 2 : null,
  }
}

function assertStandardSingleRow(state, label) {
  assert.ok(state && !state.missing, `${label}: 必要な操作が揃う ${JSON.stringify(state)}`)
  assert.ok(state.centerSpread <= 4, `${label}: 操作の縦位置が1行にそろう (spread=${state.centerSpread})`)
  assert.equal(state.toolbarCount, 1, `${label}: 道具の段は1つ`)
  assert.equal(state.singleRowAttr, true, `${label}: singleRow 属性を持つ`)
  assert.notEqual(state.fit, 'wrap', `${label}: 折り返し判定にならない`)
  assert.deepEqual(state.overlaps, [], `${label}: 操作どうしが重ならない`)
  assert.deepEqual(state.overflows, [], `${label}: 道具の段からはみ出さない`)
  assert.deepEqual(state.wrappedButtons, [], `${label}: ボタンの途中で改行しない`)
  assert.equal(state.docOverflow, false, `${label}: 画面の横はみ出しがない`)
  assert.ok(state.searchWidth >= 119, `${label}: 検索欄が最小幅以上を保つ (${state.searchWidth})`)
}

for (const width of [1024, 1152, 1280, 1440]) test(`成果地点一覧の道具の段が1行にそろう ${width}`, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await openFriendsHq(browser, '/affiliates?tab=points', width)
    try {
      await page.locator('[data-shared-part="list-toolbar"]').first().waitFor()
      const state = await page.evaluate(measureStandardToolbar, null)
      assertStandardSingleRow(state, `conversions-width=${width}`)
      assert.equal(state.filterActive, false, `width=${width}: 既定は絞り込み未選択`)
      assert.ok(state.sortText.includes('件数が多い順'), `width=${width}: 既定の並びは件数が多い順 (${state.sortText})`)
      assert.match(state.sizeText, /20\s*件表示/, `width=${width}: 既定の件数は20件表示`)
      if (state.pageWidth !== null && state.pageWidth < 1100) {
        assert.equal(state.hasFolderPicker, true, `width=${width}: 狭い白い板ではフォルダ選択も同じ1行に収まる`)
      }

      await page.locator('[data-shared-part="list-toolbar"] [data-list-sort]').evaluate((el) => {
        el.style.position = 'relative'
        el.style.top = '44px'
      })
      const dropped = await page.evaluate(measureStandardToolbar, null)
      assert.throws(() => assertStandardSingleRow(dropped, `conversions-fault-${width}`), /縦位置が1行にそろう/)
      await page.locator('[data-shared-part="list-toolbar"] [data-list-sort]').evaluate((el) => {
        el.style.removeProperty('position')
        el.style.removeProperty('top')
      })
      assertStandardSingleRow(await page.evaluate(measureStandardToolbar, null), `conversions-restored-${width}`)

      if (width === 1152) {
        await page.locator('[data-shared-part="list-toolbar"] button[aria-label^="よく使う絞り込み"]').click()
        await page.getByRole('menuitem', { name: /有効/ }).first().click()
        const filtered = await page.evaluate(measureStandardToolbar, null)
        assertStandardSingleRow(filtered, 'conversions-filtered-1152')
        assert.equal(filtered.filterActive, true, '状態を選ぶと選択中の印がつく')

        await page.locator('[data-shared-part="list-toolbar"] button[aria-label="並び"]').click()
        await page.getByRole('option', { name: '名前順' }).click()
        await page.waitForFunction(() => location.search.includes('sort=name'))
        const sorted = await page.evaluate(measureStandardToolbar, null)
        assertStandardSingleRow(sorted, 'conversions-sorted-1152')
      }
    } finally {
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

for (const width of [1024, 1152, 1280, 1440]) test(`統括の一括配信一覧の道具の段が1行にそろいフォルダ失敗の知らせが下に収まる ${width}`, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await openFriendsHq(browser, '/hq/broadcasts', width)
    try {
      await page.locator('[data-shared-part="list-toolbar"]').first().waitFor()
      const state = await page.evaluate(measureStandardToolbar, null)
      assertStandardSingleRow(state, `hq-broadcasts-width=${width}`)
      assert.equal(state.filterActive, false, `width=${width}: 既定は絞り込み未選択`)
      assert.ok(state.sortText.includes('新しい順'), `width=${width}: 既定の並びは新しい順 (${state.sortText})`)
      assert.match(state.sizeText, /20\s*件表示/, `width=${width}: 既定の件数は20件表示`)
      if (state.pageWidth !== null && state.pageWidth < 1100) {
        assert.equal(state.hasFolderPicker, true, `width=${width}: 狭い白い板ではフォルダ選択も同じ1行に収まる`)
      }

      await page.locator('[data-shared-part="list-toolbar"] [data-list-sort]').evaluate((el) => {
        el.style.position = 'relative'
        el.style.top = '44px'
      })
      const dropped = await page.evaluate(measureStandardToolbar, null)
      assert.throws(() => assertStandardSingleRow(dropped, `hq-broadcasts-fault-${width}`), /縦位置が1行にそろう/)
      await page.locator('[data-shared-part="list-toolbar"] [data-list-sort]').evaluate((el) => {
        el.style.removeProperty('position')
        el.style.removeProperty('top')
      })
      assertStandardSingleRow(await page.evaluate(measureStandardToolbar, null), `hq-broadcasts-restored-${width}`)

      if (width === 1152) {
        await page.locator('[data-shared-part="list-toolbar"] button[aria-label^="よく使う絞り込み"]').click()
        await page.getByRole('menuitem', { name: /送信済み/ }).first().click()
        const filtered = await page.evaluate(measureStandardToolbar, null)
        assertStandardSingleRow(filtered, 'hq-broadcasts-filtered-1152')
        assert.equal(filtered.filterActive, true, '状態を選ぶと選択中の印がつく')

        await page.locator('[data-shared-part="list-toolbar"] button[aria-label="並び"]').click()
        await page.getByRole('option', { name: '古い順' }).click()
        await page.waitForFunction(() => location.search.includes('sortKey=oldest'))
        const sorted = await page.evaluate(measureStandardToolbar, null)
        assertStandardSingleRow(sorted, 'hq-broadcasts-sorted-1152')
      }
    } finally {
      await page.close()
    }

    if (width === 1152 || width === 1440) {
      const noticePage = await openFriendsHq(browser, '/hq/broadcasts', width, async (method, path) => {
        if (method === 'GET' && path.split('?')[0] === '/api/hq/broadcasts/folders') {
          return { status: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: false, error: 'offline' }) }
        }
        return mockFetch(method, path)
      })
      try {
        await noticePage.locator('[data-shared-part="list-toolbar"]').first().waitFor()
        await noticePage.locator('[data-design-part="notice"]').first().waitFor()
        const noticeState = await noticePage.evaluate(measureStandardToolbar, 'フォルダを読み込めませんでした')
        assertStandardSingleRow(noticeState, `hq-broadcasts-notice-${width}`)
        assert.equal(noticeState.noticeInsideBar, false, `width=${width}: フォルダの知らせは道具の段の外にある`)
        assert.equal(noticeState.noticeBelowBar, true, `width=${width}: フォルダの知らせが道具の段の下にある`)
        assert.equal(noticeState.noticeFullWidth, true, `width=${width}: フォルダの知らせが全幅で並ぶ`)
      } finally {
        await noticePage.close()
      }
    }
  } finally {
    await browser.close()
  }
})

for (const width of [1024, 1152, 1440, 1920]) {
  test(`重複検出一覧は全幅で根拠とアカウントを省略せず見出しも1行に保つ ${width}`, async () => {
    const browser = await connectGuardBrowser()
    try {
      for (const route of ['/duplicates', '/friends?tab=duplicates']) {
        const page = await openFriendsHq(browser, route, width)
        try {
          await page.locator('table[aria-label="重複の候補"]').waitFor()
          const measureDuplicates = () => page.evaluate(() => {
            const table = document.querySelector('table[aria-label="重複の候補"]')
            const wrappedHeaders = [...table.querySelectorAll('thead th')].filter((th) => {
              const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT)
              for (let node; (node = walker.nextNode());) {
                if (!node.textContent.trim() || node.parentElement?.closest('.sr-only')) continue
                const range = document.createRange()
                range.selectNodeContents(node)
                const lines = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5)
                if (lines.length > 1) return true
              }
              return false
            }).map((th) => th.textContent.trim())
            const clippedCells = [...table.querySelectorAll('tbody td *')].filter((el) => {
              if (el.closest('.sr-only')) return false
              const cs = getComputedStyle(el)
              return (cs.textOverflow === 'ellipsis' || cs.overflowX === 'hidden') && el.scrollWidth > el.clientWidth + 1
            }).map((el) => ({ text: el.textContent.trim(), cw: el.clientWidth, sw: el.scrollWidth }))
            const wrappedCells = [...table.querySelectorAll('tbody td *')].filter((el) => {
              if (el.children.length || !el.textContent.trim() || el.closest('.sr-only')) return false
              const range = document.createRange()
              range.selectNodeContents(el)
              const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5).map((r) => Math.round(r.top)))
              return tops.size > 1
            }).map((el) => el.textContent.trim())
            return {
              docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
              wrappedHeaders,
              clippedCells,
              wrappedCells,
            }
          })
          const clean = await measureDuplicates()
          assert.equal(clean.docOverflow, false, `${route} ${width}: 横はみ出しがない`)
          assert.deepEqual(clean.wrappedHeaders, [], `${route} ${width}: 見出しを折り返さない`)
          assert.deepEqual(clean.clippedCells, [], `${route} ${width}: セルの文字を省略しない`)
          assert.deepEqual(clean.wrappedCells, [], `${route} ${width}: セルの文字を途中で折り返さない`)

          // 固定の幅では並べ方が変わると足りてしまう。列ごとに、いま出ている一番長い文字より狭くして崩す。
          for (const [column, label] of [[3, '根拠'], [4, 'アカウント']]) {
            const narrow = await page.evaluate((nth) => {
              const cells = [...document.querySelectorAll(`table[aria-label="重複の候補"] tbody td:nth-child(${nth})`)]
              const widths = cells.flatMap((cell) => {
                const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
                const found = []
                for (let node; (node = walker.nextNode());) {
                  const range = document.createRange()
                  range.selectNodeContents(node)
                  found.push(range.getBoundingClientRect().width)
                }
                return found
              })
              const style = getComputedStyle(cells[0])
              return Math.floor(Math.max(...widths) + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight) - 8)
            }, column)
            const squeezed = `table[aria-label="重複の候補"] col:nth-child(${column}) { width: ${narrow}px !important; }`
            const clip = await page.addStyleTag({ content: squeezed })
            assert.ok((await measureDuplicates()).clippedCells.length > 0, `${route} ${width}: ${label}の列幅不足の省略を検出する`)
            await clip.evaluate((el) => el.remove())

            const wrap = await page.addStyleTag({
              content: `${squeezed} table[aria-label="重複の候補"] tbody td:nth-child(${column}) * { white-space: normal !important; }`,
            })
            assert.ok((await measureDuplicates()).wrappedCells.length > 0, `${route} ${width}: ${label}の途中の折り返しを検出する`)
            await wrap.evaluate((el) => el.remove())

            const restored = await measureDuplicates()
            assert.deepEqual([restored.clippedCells, restored.wrappedCells], [[], []], `${route} ${width}: 復元後に${label}の崩れがない`)
          }
        } finally {
          await page.close()
        }
      }
    } finally {
      await browser.close()
    }
  })
}

test('紹介者の詳細引き出しの支払いタブは段の間隔を16pxにそろえる', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const page = await openFriendsHq(browser, '/affiliates', width)
      try {
        const firstRowLink = page.locator('main table tbody tr a').first()
        await firstRowLink.waitFor()
        await firstRowLink.click()
        const dialog = page.locator('[role="dialog"]').first()
        await dialog.waitFor()
        await dialog.getByRole('tab', { name: '支払い', exact: true }).click()
        await dialog.locator('section[aria-label="今回の締め"]').waitFor()
        const measurePaymentGap = () => page.evaluate(() => {
          const dlg = document.querySelector('[role="dialog"]')
          const current = dlg?.querySelector('section[aria-label="今回の締め"]')
          const next = current?.nextElementSibling
          if (!current || !next) return null
          return Math.round((next.getBoundingClientRect().top - current.getBoundingClientRect().bottom) * 10) / 10
        })
        const gap = await measurePaymentGap()
        assert.ok(gap !== null && Math.abs(gap - 16) <= 1, `width=${width}: 支払いタブの段間が16px (${gap})`)

        const fault = await page.addStyleTag({
          content: '[role="dialog"] [hidden] + *, [role="dialog"] [data-detail-content] [data-detail-content] { gap: 0px !important; }',
        })
        assert.equal(await measurePaymentGap(), 0, `width=${width}: 段間0pxの密着を検出する`)
        await fault.evaluate((el) => el.remove())
        assert.ok(Math.abs((await measurePaymentGap()) - 16) <= 1, `width=${width}: 復元後に16pxへ戻る`)
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
})
