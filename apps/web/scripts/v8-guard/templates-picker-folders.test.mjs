import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'
import { mockFetch } from './mock-local.mjs'
const answer = data => ({ status: 200, body: JSON.stringify({ success: true, data }) })
async function fixture(method, path) {
  const url = new URL(path, 'http://localhost')
  if (url.pathname === '/api/rich-menu-groups/lane-menu') return answer({
    id: 'lane-menu', accountId: 'visual-qa-account', name: '通常メニュー', chatBarText: 'メニュー', size: 'large',
    isDefaultForAll: true, status: 'draft', targetingPriority: 1, targetingEnabled: false, targetingCondition: null,
    folderId: null, displayOrder: 1, version: 1, publishingGeneration: 0, defaultPageId: 'p1', pages: [{
      id: 'p1', orderIndex: 0, name: 'トップ', aliasId: 'a1', lineRichmenuId: null, imageR2Key: null,
      imageContentType: null, areas: [{ id: 'area1', boundsX: 0, boundsY: 0, boundsWidth: 833, boundsHeight: 843,
        actionType: 'postback', actionData: {}, intent: 'template', label: '予約案内', tagIds: [], scoreChange: null,
        templateId: null, formId: null, trackedLinkId: null }],
    }],
  })
  if (url.pathname === '/api/templates') return answer([
    { id: 'lane-booking', name: '予約確認', folderId: 'lane-folder', messageType: 'text', messageContent: '予約確認です' },
    { id: 'lane-other', name: '未分類の案内', folderId: null, messageType: 'text', messageContent: '案内です' },
  ])
  if (url.pathname === '/api/folders' && url.searchParams.get('kind') === 'template') return answer([{ id: 'lane-folder', name: '予約・確認', color: '#059669' }])
  return mockFetch(method, path)
}
for (const width of [1152, 1440]) test(`リッチメニューのテンプレートをフォルダで選ぶ ${width}`, async () => {
  const { browser, page } = await templatePage('/rich-menus/new?id=lane-menu&step=buttons', width, fixture)
  try {
    await page.getByRole('button', { name: '送るテンプレート：選択する' }).click()
    const dialog = page.getByRole('dialog', { name: 'テンプレートを選ぶ' })
    await dialog.getByRole('navigation', { name: 'フォルダ' }).getByRole('button', { name: /予約・確認/ }).click()
    assert.equal(await dialog.getByRole('radio', { name: '予約確認', exact: true }).count(), 1)
    assert.equal(await dialog.getByRole('radio', { name: '未分類の案内', exact: true }).count(), 0)
    await capture(page, '2fa55a1e-picker-folder', width)
  } finally { await page.close(); await browser.close() }
})
