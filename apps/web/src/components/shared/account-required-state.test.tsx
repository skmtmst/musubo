// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import AccountRequiredState from './account-required-state'
import ListState from './list-state'

afterEach(cleanup)

/* 使っている 9 か所（友だち追加時・ウェビナー・テンプレート・外部連携4画面・ユーザー管理・電話の画面・ダッシュボードの受信）は、どれも hasAccounts だけを渡す。 */
it.each([
  [true, '上のバーでLINE公式アカウントを選んでください', '選んだアカウントの内容をここに出します。'],
  [false, 'LINE公式アカウントが登録されていません', 'LINE公式アカウントを登録すると使えます。'],
])('アカウントが登録済み=%s のとき、店を選ぶ・登録する案内に合う説明を出し、空の表示の既定の説明を出さない', (hasAccounts, title, description) => {
  render(<AccountRequiredState hasAccounts={hasAccounts} />)
  expect(screen.getByText(title)).toBeTruthy()
  expect(screen.getByText(description)).toBeTruthy()
  expect(screen.queryByText('条件を変えるか、新しく作成してください。')).toBeNull()
})

it('card を渡すと、画面の代わりの白いカード（題・説明・操作1つ）で出し、空の表示の既定の説明を出さない', () => {
  render(<AccountRequiredState card={{ title: 'この友だちは「見本 本店」の友だちです', description: '切り替えると、この画面をそのまま開きます。', action: <button type="button">見本 本店 に切り替える</button> }} />)
  expect(screen.getByRole('heading', { level: 1, name: 'この友だちは「見本 本店」の友だちです' })).toBeTruthy()
  expect(screen.getByText('切り替えると、この画面をそのまま開きます。')).toBeTruthy()
  expect(screen.getByRole('button', { name: '見本 本店 に切り替える' })).toBeTruthy()
  expect(document.querySelector('[data-design="Empty"]')).not.toBeNull()
  expect(screen.queryByText('条件を変えるか、新しく作成してください。')).toBeNull()
})

it('ほかの空の表示の既定の説明は変えない', () => {
  render(<ListState kind="empty" />)
  expect(screen.getByText('条件を変えるか、新しく作成してください。')).toBeTruthy()
})
