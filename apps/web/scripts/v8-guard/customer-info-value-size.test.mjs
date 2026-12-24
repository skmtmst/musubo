import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'

/*
  顧客情報の欄（友だちの詳細の左の欄）の値の文字。
  CSS の文字を読むのではなく、書き出した画面を実ブラウザで開き、計算後の大きさと太さを測る。
  - 値は左の項目名と同じ大きさ
  - 中身がある値は太字（V8 の太字は 600）、中身が無い値（未設定・なし）は 400
  わざと崩した形（値を大きく・空の値を太く）も、この測り方で見つかることを同じ試験で確かめる。
*/
const BASE = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
const SESSION = { lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' }

/**
 * 欄の中の項目名と値の組を全部測る。値は dd の直下の文字の箱（無ければ dd）。
 * breakIt のときは、測る直前に値を大きく・空の値を太く崩す（見張りが崩れを見つけるかの確かめ）。
 * 画面の CSP で style タグは足せないので要素の style へ書き、描き直しで消える前に同じ処理の中で測る。
 */
function measure(breakIt = false) {
  if (breakIt) {
    for (const panel of document.querySelectorAll('[data-customer-info-panel]')) panel.style.setProperty('--customer-info-value-size', '16px')
    for (const empty of document.querySelectorAll('[data-customer-info-panel] [data-empty-value]')) empty.style.fontWeight = '600'
  }
  const out = []
  const VALUE = '[class*="customer-info-panel_value__"], [data-empty-value]'
  for (const panel of document.querySelectorAll('[data-customer-info-panel]')) {
    const firstLabel = panel.querySelector('dt')
    const panelLabelSize = firstLabel ? getComputedStyle(firstLabel).fontSize : null
    const seen = new Set()
    // 項目名と値の行（dt と dd）。
    for (const dt of panel.querySelectorAll('dt')) {
      const dd = dt.nextElementSibling
      if (!dd || dd.tagName !== 'DD' || !dd.textContent.trim()) continue
      const box = dd.querySelector(':scope > span') ?? dd
      if (box.closest('button, a, [role="button"]')) continue
      seen.add(box)
      const value = getComputedStyle(box)
      out.push({ label: dt.textContent.trim(), labelSize: getComputedStyle(dt).fontSize, size: value.fontSize, weight: Number(value.fontWeight), empty: box.hasAttribute('data-empty-value'), text: box.textContent.trim() })
    }
    // 組の本文に置いた値（リッチメニュー・メモの空など）。大きさは欄の項目名にそろえる。
    for (const box of panel.querySelectorAll(VALUE)) {
      if (seen.has(box) || !box.textContent.trim() || box.closest('button, a, [role="button"], dd')) continue
      const group = box.closest('section')?.getAttribute('aria-label') ?? '組の本文'
      const value = getComputedStyle(box)
      out.push({ label: group, labelSize: panelLabelSize, size: value.fontSize, weight: Number(value.fontWeight), empty: box.hasAttribute('data-empty-value'), text: box.textContent.trim() })
    }
  }
  return out
}

/** 中身が無いことを言う文言。これを中身がある値の形（太字）で出してはいけない。 */
const EMPTY_WORDS = /^(設定なし|未設定|なし|未割り当て|—|-)$|ありません$/

function problems(rows) {
  return rows.flatMap((row) => {
    const found = []
    if (row.size !== row.labelSize) found.push(`${row.label}: 値 ${row.size} ≠ 項目名 ${row.labelSize}`)
    if (row.empty && row.weight !== 400) found.push(`${row.label}: 空の値が ${row.weight}`)
    if (!row.empty && row.weight !== 600) found.push(`${row.label}: 中身がある値が ${row.weight}`)
    if (!row.empty && EMPTY_WORDS.test(row.text)) found.push(`${row.label}: 空の文言「${row.text}」が中身の形`)
    return found
  })
}

test('顧客情報の欄の値は項目名と同じ大きさで、中身がある値だけ 600・空は 400（崩すと見つかる）', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
      try {
        await stubApi(page, mockFetch)
        await page.addInitScript((session) => { for (const [key, value] of Object.entries(session)) localStorage.setItem(key, value) }, SESSION)
        const response = await page.goto(new URL('/friends/detail?id=friend-0', BASE).href)
        assert.ok(response?.ok(), 'built friend detail must exist')
        // 狭い幅では左の欄が［顧客情報］にたたまれる。開いてから測る。
        await page.locator('[data-customer-rail]').waitFor()
        if (await page.locator('[data-customer-rail][data-collapsed]').count()) await page.getByRole('button', { name: '顧客情報', exact: true }).click()
        await page.locator('[data-customer-info-panel] dt').first().waitFor()
        await page.waitForFunction(() => document.querySelectorAll('[data-customer-info-panel] [data-empty-value]').length > 0)
        // 「顧客情報をすべて表示」で開く下の段も同じ決まりで測る。
        const more = page.getByRole('button', { name: '顧客情報をすべて表示' })
        assert.equal(await more.count(), 1, '顧客情報をすべて表示のボタンが無い')
        const beforeMore = (await page.evaluate(measure, false)).length
        await more.click()
        await page.getByRole('button', { name: '顧客情報を閉じる' }).waitFor()
        const rows = await page.evaluate(measure, false)
        assert.ok(rows.length > beforeMore, `下の段を開いても測る数が増えない: ${beforeMore} → ${rows.length}`)
        assert.ok(rows.some((row) => row.label === 'リッチメニュー'), `リッチメニューの値が測れていない: ${JSON.stringify(rows)}`)
        assert.ok(rows.filter((row) => !row.empty).length >= 2, `中身がある値が測れていない: ${JSON.stringify(rows)}`)
        assert.ok(rows.some((row) => row.empty), `空の値が測れていない: ${JSON.stringify(rows)}`)
        assert.deepEqual(problems(rows), [], JSON.stringify(rows))

        // わざと崩す：値を大きく、空の値を太く。測り方がこれを見逃さないこと。
        // 書いた style が計算に反映されるまで、崩して測るを数回くり返す（崩しは何度書いても同じ）。
        let broken = []
        for (let attempt = 0; attempt < 10; attempt += 1) {
          broken = problems(await page.evaluate(measure, true))
          if (broken.some((line) => line.includes('≠ 項目名')) && broken.some((line) => line.includes('空の値が 600'))) break
          await page.waitForTimeout(100)
        }
        assert.ok(broken.some((line) => line.includes('≠ 項目名')), `大きさの崩れを見逃した: ${JSON.stringify(broken)}`)
        assert.ok(broken.some((line) => line.includes('空の値が 600')), `空の値の太さの崩れを見逃した: ${JSON.stringify(broken)}`)
        // 空の文言を中身の形で出す崩れ（「設定なし」を太字の値で出す）も見つかること。
        assert.deepEqual(problems([{ label: 'リッチメニュー', labelSize: '12px', size: '12px', weight: 600, empty: false, text: '設定なし' }]), ['リッチメニュー: 空の文言「設定なし」が中身の形'])
        console.log(JSON.stringify({ width, measured: rows.length, filled: rows.filter((row) => !row.empty).length, empty: rows.filter((row) => row.empty).length, labelSize: rows[0]?.labelSize, brokenFound: broken.length }))
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
