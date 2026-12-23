import { readUiSource as readFileSync } from '../scripts/test-ui-source.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STEPS as FRIEND_ADD_STEPS } from '@/v8/friend-add/editor-model'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')

const FRIENDS_PAGE = read('app/friends/page.tsx')
const ADV_SEARCH = read('components/friends/advanced-search-dialog.tsx')
const SAVED_SEARCH = read('components/friends/saved-search-dialog.tsx')
const SINGLE_ACTIONS = read('components/friends/single-friend-actions.tsx')
const FRIEND_TABLE = read('components/friends/friend-list-table.tsx')
const CHATS = read('app/chats/page.tsx')
const DASHBOARD_EDITOR = read('v8/dashboard/dashboard-editor.tsx')
const DASHBOARD = read('app/page.tsx')
const TEMPLATE_EDIT = read('v8/template-edit/message.tsx')
const REMINDER_EDIT = read('app/reminders/edit/edit-v8.tsx')
// 友だち追加の作る・直すの入口は src/v8/friend-add/editor.tsx（古い editor-v8.tsx はもう描かれない）。
const FRIEND_ADD_EDITOR = read('v8/friend-add/editor.tsx')

/*
 * V8 の最後の細かい板（last-boards-4）。作ってある画面には板IDを付け、
 * 無いものだけ作る。中身の数値は API の実データを出す。
 */
describe('最後の細かい板の印', () => {
  it('V8の友だち一覧にywJ5Hを付ける', () => {
    expect(FRIENDS_PAGE).toContain('boardId="x6QsVz"')
  })

  it('一覧から開く窓にCYJ0Lを付ける', () => {
    expect(ADV_SEARCH).toMatch(/(?:data-design-node|boardId|designNode)="CYJ0L"/)
    expect(SAVED_SEARCH).toMatch(/(?:data-design-node|boardId|designNode)="CYJ0L"/)
    expect(SINGLE_ACTIONS).toMatch(/(?:data-design-node|boardId|designNode)="CYJ0L"/)
    expect(FRIEND_TABLE).toMatch(/(?:data-design-node|boardId|designNode)="CYJ0L"/)
  })

  it('受信箱にeovoG・ダッシュボードにd8X09・mcOqKを付ける', () => {
    expect(CHATS).toMatch(/(?:data-design-node|boardId|designNode)="eovoG"/)
    expect(DASHBOARD).toMatch(/(?:data-design-node|boardId|designNode)="WQmep"/)
    expect(DASHBOARD_EDITOR).toMatch(/(?:data-design-node|boardId|designNode)="mcOqK"/)
  })

  it('1152の幅違いを動的に選ぶ（a1k3d・r1l0bT・xHpkS）', () => {
    expect(TEMPLATE_EDIT).toContain("narrow ? 'a1k3d' : 'u5YC6'")
    expect(TEMPLATE_EDIT).toContain('boardId={boardId}')
    expect(REMINDER_EDIT).toContain("narrowBoard ? 'r1l0bT' : 'p5YuP'")
    expect(REMINDER_EDIT).toContain('boardId={boardId}')
    expect(FRIEND_ADD_EDITOR).toContain("boardId={step === 'routes' && narrow ? 'xHpkS' :")
    expect(FRIEND_ADD_STEPS.find((step) => step.key === 'routes')).toEqual({ key: 'routes', label: '友だち追加URL', node: 'h8uNW' })
  })

  it('予約して送る小窓にMyJP7を付ける', () => {
    expect(SINGLE_ACTIONS).toContain('designNode="MyJP7"')
    expect(SINGLE_ACTIONS).toContain('予約して送る')
    expect(SINGLE_ACTIONS).toContain('api.chats.schedule')
  })
})
