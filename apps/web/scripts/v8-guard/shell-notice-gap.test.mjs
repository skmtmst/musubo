import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

/**
 * 全画面の上に出るお知らせ（いつもと違うログイン・新しいバージョン）は、
 * 板の上端・下の見出しにくっつけない。共通のお知らせは前後の余白を持たないので、外枠の指定が勝つこと。
 */
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/:global\(([^)]+)\)/g, '$1')
const shell = read('../../src/components/app-shell.module.css')
const notice = read('../../src/components/shared/notice.module.css')
const vars = ':root{--polish-space-card:16px;--polish-space-section:24px;--space-8:8px}*{box-sizing:border-box}body{margin:0}'

const measure = async (template, order) => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 800 } })
    await page.setContent(`<html><head><style>${vars}</style>${order.map((css) => `<style>${css}</style>`).join('')}</head><body>
<main class="main"><div class="notice securityNotice">お知らせ</div><div class="content" style="padding:0"><div data-page-template="${template}">画面</div></div></main></body></html>`)
    return await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
      const main = document.querySelector('.main')
      const top = rect('.main').top + main.clientTop
      return { above: rect('.notice').top - top, below: rect('.content').top - rect('.notice').bottom }
    })
  } finally {
    await browser.close()
  }
}

for (const [name, order] of [['お知らせのCSSが先', [notice, shell]], ['お知らせのCSSが後', [shell, notice]]]) {
  test(`お知らせの上と下にすき間がある（${name}）`, async () => {
    assert.deepEqual(await measure('list', order), { above: 16, below: 8 })
    assert.deepEqual(await measure('inbox', order), { above: 16, below: 16 })
  })
}
