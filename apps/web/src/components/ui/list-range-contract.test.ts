import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { join } from 'node:path'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { describe, expect, it } from 'vitest'
import Pagination, { CursorPagination } from '../shared/pagination'
import ListRange from './list-range'
import { Pager as NenPager } from '../../v8/nen-campaigns/list'

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')

const LIST_RANGE_FILES: Array<[string, string]> = [
  ['友だち一覧', '../friends/friend-list-table.tsx'],
  ['リッチメニュー', '../../app/rich-menus/page.tsx'],
  ['回答フォーム 回答一覧', '../../app/form-submissions/responses/page.tsx'],
  ['コンテンツ管理', '../../app/contents/page.tsx'],
  ['運営へのお知らせ', '../../v8/settings/line-notifications/operator-tab.tsx'],
  ['NENキャンペーン 送った履歴', '../../v8/nen-campaigns/list.tsx'],
  ['コンバージョン', '../../v8/conversions/list.tsx'],
  ['EC連携 取り込みの記録', '../../v8/settings/ec-commerce/screen.tsx'],
  ['EC連携 会員のつき合わせ', '../../app/ec-commerce/identity-candidates/page.tsx'],
  ['EC連携 定期便', '../../v8/settings/ec-commerce/subscriptions.tsx'],
  ['予約メニュー', '../../app/booking/menus/page.tsx'],
  ['ウェビナー', '../../v8/webinars/list.tsx'],
  ['運営 監査ログ', '../../v8/ops/audit.tsx'],
  ['運営 お問い合わせ', '../../v8/ops/support.tsx'],
  ['自動化の実行記録', '../../v8/automations/runs.tsx'],
  ['友だち詳細 回答一覧', '../../app/friends/detail/page.tsx'],
  ['スタッフの操作記録', '../staff/login-audit.tsx'],
]

const RAW_PATTERNS = [
  /件 \/ 全/,
  /全\{[^}]+\}件中/,
  /個中|個を表示|つのうち/,
]

describe('件数表示とページ送りの統一契約', () => {
  it('ListRange・Pagination・NenPager・CursorPaginationが統一書式で件数とページ送りを描画する', () => {
    const rangeHtml = renderToStaticMarkup(React.createElement(ListRange, { total: 42, first: 21, last: 40 }))
    expect(rangeHtml).toContain('42件中')
    expect(rangeHtml).toContain('21〜40件')

    const emptyRangeHtml = renderToStaticMarkup(React.createElement(ListRange, { total: 0, first: 0, last: 0 }))
    expect(emptyRangeHtml).toContain('0件')

    const paginationHtml = renderToStaticMarkup(
      React.createElement(Pagination, { page: 6, pageCount: 7, onPageChange: () => {}, range: { total: 325, first: 251, last: 300 } }),
    )
    expect(paginationHtml).toContain('325件中 251〜300件')

    expect(renderToStaticMarkup(React.createElement(NenPager, { total: 25, page: 2, size: 20, onPage: () => {} }))).toContain('25件中 21〜25件')
    expect(renderToStaticMarkup(React.createElement(NenPager, { total: 0, page: 1, size: 20, onPage: () => {} }))).toContain('0件')

    const singleCursorHtml = renderToStaticMarkup(
      React.createElement(CursorPagination, { page: 1, pageSize: 20, shown: 5, total: 5, hasNext: false, onPrevious: () => {}, onNext: () => {} }),
    )
    expect(singleCursorHtml).toContain('5件中 1〜5件')
    expect(singleCursorHtml).not.toContain('aria-current="page"')

    const multiCursorHtml = renderToStaticMarkup(
      React.createElement(CursorPagination, { page: 1, pageSize: 20, shown: 20, total: 45, hasNext: true, onPrevious: () => {}, onNext: () => {} }),
    )
    expect(multiCursorHtml).toContain('45件中 1〜20件')
    expect(multiCursorHtml).toContain('前のページ')
    expect(multiCursorHtml).toContain('次のページ')
  })

  it.each(LIST_RANGE_FILES)('%s に旧い件数表記の残骸がない', (_name, rel) => {
    const source = read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<!:)\/\/[^\n]*/g, '')
    for (const pattern of RAW_PATTERNS) {
      expect(source, `${rel} が ${pattern} を含む`).not.toMatch(pattern)
    }
  })

  it('単一ページ非表示の分岐や旧カーソル番号直書きを残さない', () => {
    for (const rel of ['../../v8/ops/audit.tsx', '../../app/rich-menus/page.tsx', '../../v8/conversions/list.tsx']) {
      expect(read(rel)).not.toContain('pageCount > 1 ?')
    }
    expect(read('../../v8/friend-add/list.tsx')).not.toContain('aria-current="page">{cursorPage}')
  })
})
