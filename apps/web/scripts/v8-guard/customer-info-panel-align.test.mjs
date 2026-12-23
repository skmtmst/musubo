import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'

const ROOT = resolve(import.meta.dirname, '../../../..')

test('顧客情報パネルは幅に関わらず全段の値の左端と文字の大きさ・色・書体をそろえる', async () => {
  const panelCss = readFileSync(join(ROOT, 'apps/web/src/components/shared/customer-info-panel.module.css'), 'utf8')
  const rowsCss = readFileSync(join(ROOT, 'apps/web/src/components/shared/customer-info-rows.module.css'), 'utf8')
    .replace(/\.rows\b/g, '.supportRows')
  const mileageCss = readFileSync(join(ROOT, 'apps/web/src/components/shared/customer-info-mileage.module.css'), 'utf8')
    .replace(/\.empty\b/g, '.mileageEmpty')

  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`
      <style>
        :root {
          --polish-text-body: 13px;
          --text-body: var(--polish-text-body);
          --text-callout: 14px;
          --text-caption: 12px;
          --text-micro: 12px;
          --tpl-inbox-row-preview-lh: 20px;
          --tpl-fdt-small-lh: 18px;
          --tpl-fdt-summary-gap: 16px;
          --tpl-fdt-group-gap: 8px;
          --tpl-customer-label: 72px;
          --polish-space-section: 24px;
          --space-4: 4px;
          --space-8: 8px;
          --space-12: 12px;
          --space-16: 16px;
          --space-24: 24px;
          --radius-flat: 0;
          --color-ink: #1d1d1f;
          --color-ink-secondary: #4a5565;
          --color-ink-faint: #4a5565;
          --color-hairline: #1d1d1f12;
          --color-action: #1d1d1f;
        }
        ${panelCss}
        ${rowsCss}
        ${mileageCss}
      </style>
      <div id="host" style="width: 320px;">
        <div class="panel" data-customer-info-panel data-label-width="wide">
          <section class="section" aria-label="基本">
            <div class="head"><h3>基本</h3></div>
            <dl class="rows">
              <div class="row"><dt>名前</dt><dd><span class="value" data-kind="filled">山田花子</span></dd></div>
              <div class="row"><dt>ふりがな</dt><dd><span class="emptyValue" data-empty-value="">未設定</span></dd></div>
              <div class="row"><dt>アレルギー</dt><dd><div class="allergies"><span class="emptyValue" data-empty-value="">未設定</span></div></dd></div>
            </dl>
          </section>
          <section class="section" aria-label="対応">
            <div class="head"><h3>対応</h3></div>
            <div class="content">
              <dl class="supportRows">
                <dt>状況</dt><dd><span class="value" data-kind="filled">対応中</span></dd>
                <dt>担当</dt><dd><span class="emptyValue" data-empty-value="">未割り当て</span></dd>
                <dt>最後の連絡</dt><dd><span class="emptyValue" data-empty-value="">—</span></dd>
                <dt>次回予約</dt><dd><span class="emptyValue" data-empty-value="">予定なし</span></dd>
                <dt>次の自動配信</dt><dd><span class="emptyValue" data-empty-value="">予定なし</span></dd>
              </dl>
            </div>
          </section>
          <section class="section" aria-label="タグ">
            <div class="head"><h3>タグ</h3></div>
            <div class="content"><span class="emptyValue" data-empty-value="">なし</span></div>
          </section>
          <section class="section" aria-label="マイル">
            <div class="head"><h3>マイル</h3></div>
            <div class="content"><p class="mileageEmpty" data-empty-value="">マイルは使っていません</p></div>
          </section>
          <section class="section" aria-label="リッチメニュー">
            <div class="head"><h3>リッチメニュー</h3></div>
            <div class="content"><span class="emptyValue" data-empty-value="">未設定</span></div>
          </section>
          <section class="section" aria-label="メモ">
            <div class="head"><h3>メモ</h3></div>
            <div class="content"><span class="emptyValue" data-empty-value="">未設定</span></div>
          </section>
        </div>
      </div>
      <div id="standardHost" style="width: 320px; box-sizing: border-box; border-right: 1px solid #1d1d1f12;">
        <div class="panel" data-customer-info-panel>
          <section class="section" aria-label="基本">
            <div class="head"><h3>基本</h3></div>
            <dl class="rows">
              <div class="row"><dt>生年月日</dt><dd><span class="value" data-birthday-value>1988年4月12日（38歳）</span><span style="display:inline-flex;width:16px;height:16px;flex:none;"></span></dd></div>
              <div class="row"><dt>アレルギー</dt><dd><span class="emptyValue" data-empty-value="">未設定</span></dd></div>
            </dl>
          </section>
          <section class="section" aria-label="対応">
            <div class="head"><h3>対応</h3></div>
            <div class="content">
              <dl class="supportRows">
                <dt>最後の連絡</dt><dd><span class="emptyValue" data-empty-value="">—</span></dd>
              </dl>
            </div>
          </section>
        </div>
      </div>
      <div id="outside">
        <dl class="supportRows">
          <dt>接続の状態</dt><dd><span class="value">接続済み</span></dd>
        </dl>
      </div>
    `)

    for (const hostWidth of [320, 220]) {
      await page.evaluate((w) => { document.getElementById('host').style.width = `${w}px` }, hostWidth)
      const measured = await page.evaluate(() => {
        const panel = document.querySelector('#host [data-customer-info-panel]')
        const dts = [...panel.querySelectorAll('dl dt')]
        const dds = [...panel.querySelectorAll('dl dd')]
        const pairs = dts.map((dt, index) => {
          const dd = dds[index]
          const dtRect = dt.getBoundingClientRect()
          const ddRect = dd.getBoundingClientRect()
          const dtStyle = getComputedStyle(dt)
          return {
            label: dt.textContent?.trim(),
            dtRight: dtRect.right,
            dtOverflow: dt.scrollWidth - dt.clientWidth,
            ddLeft: ddRect.left,
            gap: ddRect.left - dtRect.right,
            dtFontSize: dtStyle.fontSize,
            dtColor: dtStyle.color,
          }
        })
        const empties = [...panel.querySelectorAll('[data-empty-value]')].map((el) => {
          const st = getComputedStyle(el)
          return { text: el.textContent?.trim(), fontSize: st.fontSize, fontWeight: st.fontWeight, color: st.color, fontStyle: st.fontStyle }
        })
        const filled = [...panel.querySelectorAll('[data-kind="filled"]')].map((el) => {
          const st = getComputedStyle(el)
          return { text: el.textContent?.trim(), fontSize: st.fontSize, fontWeight: st.fontWeight, color: st.color, fontStyle: st.fontStyle }
        })
        return { pairs, empties, filled }
      })

      const firstLeft = measured.pairs[0].ddLeft
      for (const pair of measured.pairs) {
        assert.ok(Math.abs(pair.ddLeft - firstLeft) <= 1, `幅${hostWidth}: ${pair.label} の値の左端がずれています (${pair.ddLeft} vs ${firstLeft})`)
        assert.ok(pair.dtOverflow <= 1, `幅${hostWidth}: ${pair.label} が項目名列からはみ出しています (overflow=${pair.dtOverflow}px)`)
        assert.ok(pair.gap >= 8 && pair.gap <= 14, `幅${hostWidth}: ${pair.label} と値のすき間が想定外です (${pair.gap}px)`)
        assert.equal(pair.dtFontSize, '12px', `幅${hostWidth}: ${pair.label} の文字サイズ`)
        assert.equal(pair.dtColor, 'rgb(74, 85, 101)', `幅${hostWidth}: ${pair.label} の文字色`)
      }

      assert.equal(measured.empties.length, 10)
      for (const empty of measured.empties) {
        assert.equal(empty.fontSize, '12px', `空値「${empty.text}」は項目名と同じ大きさ`)
        assert.equal(empty.fontWeight, '400', `空値「${empty.text}」は太字にしない`)
        assert.equal(empty.color, 'rgb(74, 85, 101)', `空値「${empty.text}」の文字色`)
        assert.equal(empty.fontStyle, 'normal', `空値「${empty.text}」は斜体にしない`)
      }

      for (const item of measured.filled) {
        assert.equal(item.fontSize, '12px', `値「${item.text}」は項目名と同じ大きさ`)
        assert.equal(item.fontWeight, '600', `値「${item.text}」は太字`)
        assert.equal(item.color, 'rgb(29, 29, 31)', `値「${item.text}」の文字色`)
        assert.equal(item.fontStyle, 'normal', `値「${item.text}」の書体`)
      }
    }

    const standard = await page.evaluate(() => {
      const panel = document.querySelector('#standardHost [data-customer-info-panel]')
      const dts = [...panel.querySelectorAll('dl dt')]
      const dds = [...panel.querySelectorAll('dl dd')]
      const pairs = dts.map((dt, index) => ({
        label: dt.textContent?.trim(),
        dtOverflow: dt.scrollWidth - dt.clientWidth,
        ddLeft: dds[index].getBoundingClientRect().left,
      }))
      const bday = panel.querySelector('[data-birthday-value]')
      return { pairs, bdayClientWidth: bday.clientWidth, bdayScrollWidth: bday.scrollWidth }
    })
    const standardLeft = standard.pairs[0].ddLeft
    for (const pair of standard.pairs) {
      assert.ok(Math.abs(pair.ddLeft - standardLeft) <= 1, `友だち詳細: ${pair.label} の値の左端がずれています (${pair.ddLeft} vs ${standardLeft})`)
      assert.ok(pair.dtOverflow <= 1, `友だち詳細: ${pair.label} が項目名列からはみ出しています (overflow=${pair.dtOverflow}px)`)
    }
    assert.ok(standard.bdayScrollWidth <= standard.bdayClientWidth + 1, `友だち詳細: 生年月日が切れています (scroll=${standard.bdayScrollWidth}, client=${standard.bdayClientWidth})`)

    const outside = await page.evaluate(() => {
      const dt = document.querySelector('#outside dt')
      const val = document.querySelector('#outside .value')
      return { dtFontSize: getComputedStyle(dt).fontSize, valueFontSize: getComputedStyle(val).fontSize }
    })
    assert.equal(outside.dtFontSize, '13px', '顧客パネル外の項目名サイズは従来(13px)を保つ')
    assert.equal(outside.valueFontSize, '13px', '顧客パネル外の値サイズは従来(13px)を保つ')
  } finally {
    await browser.close()
  }
})
