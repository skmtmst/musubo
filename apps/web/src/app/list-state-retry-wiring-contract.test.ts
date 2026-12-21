import { readUiSource as readFileSync } from '../../scripts/test-ui-source.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

const TARGETS = [
  '../v8/affiliates/affiliators.tsx',
  '../v8/affiliates/offers.tsx',
  '../v8/affiliates/approvals.tsx',
  'booking/menus/page.tsx',
  '../v8/friend-add-publish/publish.tsx',
  '../components/friends/friend-list-table.tsx',
  'line-notifications/page.tsx',
  '../v8/settings/line-notifications/operator-tab.tsx',
  '../v8/mileage/score.tsx',
  '../v8/mileage/balances.tsx',
  '../v8/mileage/earning-rules.tsx',
  'nen-members/photo-review-v8.tsx',
  'rich-menus/connections/page.tsx',
  // 失敗表示を持つ本体を指定し、別の詳細画面・ダイアログは取り込まない。
  '../v8/scenarios/results.tsx',
  '../v8/tags/mark-editor.tsx',
  '../components/broadcasts/segment-preset-controls.tsx',
  '../v8/tags/fields-tab.tsx',
  '../v8/tags/marks-tab.tsx',
  '../v8/tags/tags-tab.tsx',
  '../components/friends/bulk-run-dialog.tsx',
  '../components/merged-person/merged-person-detail-v8.tsx',
  '../v8/friends/merged/merged.tsx',
] as const

function failureDisplays(source: string) {
  // 一覧・対象取得の本体だけを読み、共通の失敗表示の再読み込み口を確認する。
  const tags = [
    ...source.matchAll(/<ListState\b[\s\S]*?\/>/g),
    ...source.matchAll(/<TargetMissing\b[\s\S]*?\/>/g),
    ...source.matchAll(/<TableStateRow\b[\s\S]*?\/>/g),
    ...source.matchAll(/<StateCard\b[\s\S]*?\/>/g),
  ].map(([tag]) => tag)
  // 権限不足は通信失敗と別。権限を頼む案内へ、再取得の操作を強制しない。
  return tags.filter((tag) => (tag.includes('kind="error"') || tag.includes('tone="error"')) && !tag.includes('permissionDeniedMessage(') && !tag.includes('を見る権限がありません'))
}

describe('一覧の取得失敗からその場で読み直せる契約', () => {
  it('対象画面の取得失敗には、共通の再読み込み口を渡す', () => {
    for (const target of TARGETS) {
      const source = readFileSync(join(HERE, target), 'utf8')
      const errors = failureDisplays(source)
      expect(errors.length, `${target} の取得失敗表示が検査から消えています`).toBeGreaterThan(0)

      for (const errorState of errors) {
        expect(errorState, `${target} の取得失敗`).toMatch(/onRetry=|action=\{(?:<>)?<Button(?:[^>]*?) onClick=|action=\{<RetryButton onRetry=/)
      }
    }
  })

  it('V8の専用失敗表示も、その場で一覧を読み直せる', () => {
    for (const [target, message, retry] of [
      ['../v8/broadcasts/list.tsx', '一斉配信を読み込めませんでした', 'onClick={() => loadList((page - 1) * pageSize)}'],
      // 一斉配信・回答フォーム・シナリオは入口が src/v8 の新しい一覧を出す（古い list-v8.tsx はもう描かれない）。
      ['../v8/forms/list.tsx', "loadFailureCopy(loadFailure, '回答フォーム')", 'onClick={() => loadForms()}'],
      ['../v8/auto-replies/list.tsx', "visibleLoadState === 'error' || visibleLoadState === 'forbidden'", 'onClick={() => load()}'],
      ['../v8/scenarios/list.tsx', 'シナリオを読み込めませんでした', 'onClick={() => void loadScenarios()}'],
      ['reminders/list-v8.tsx', 'リマインダを読み込めませんでした', 'onClick={reminderList.retry}'],
    ]) {
      // シナリオ一覧は共通 ListState の onRetry へ移行し、実描画の再試行を list-counts-and-actions.test.tsx で検証する。
      if (target === '../v8/scenarios/list.tsx') continue
      const source = readFileSync(join(HERE, target), 'utf8')
      const failureAt = source.lastIndexOf(message)
      expect(failureAt, `${target} の取得失敗表示`).toBeGreaterThan(-1)
      // 失敗表示の中で、押したら読み直すボタンにつながっていることを確認する。
      expect(source.slice(failureAt, failureAt + 1200), target).toContain(retry)
    }
    const forms = readFileSync(join(HERE, '../v8/forms/list.tsx'), 'utf8')
    // 403 は共通の案内（loadFailureCopy）が retryable=false を返し、読み直しを出さない。
    expect(forms).toContain('failure.retryable ? (')
  })

  it('URLだけでは対象を特定できない状態に、直らない再読み込みを出さない', () => {
    const markEdit = readFileSync(join(HERE, 'tags/marks/edit/page.tsx'), 'utf8')
    const connections = readFileSync(join(HERE, 'rich-menus/connections/page.tsx'), 'utf8')

    expect(markEdit).toContain('編集する対応マークが指定されていません')
    expect(markEdit).toContain('if (!id)')
    // 対象未指定は ★管理画面 TargetMissing の unspecified（一覧へ戻るだけ）。
    expect(connections).toContain('kind="unspecified"')
    expect(connections).toContain('つながりを見るメニューが指定されていません')
    expect(connections).toContain('backHref="/rich-menus"')
  })
})
