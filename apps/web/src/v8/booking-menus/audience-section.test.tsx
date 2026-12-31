// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { AudienceSection } from './audience-section'
vi.mock('@/lib/api', () => ({ api: { friends: { list: vi.fn(async () => ({ success: true, data: { items: [{ id: 'unnamed', displayName: null }, { id: 'named', displayName: '花子' }] } })) } } }))
test('表示名を取得していない友だちも見本の選択肢に出る', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(<AudienceSection accountId="a" mode="all" tagIds={[]} onMode={() => {}} onTagIds={() => {}} canEdit={false} friendId="" onFriendId={() => {}} onFriends={() => {}} />) })
    const picker = host.querySelector('button[aria-label="この人で見る"]') ?? host.querySelector('[role="combobox"]')
    await act(async () => { (picker as HTMLElement)?.click() })
    expect(document.body.textContent).toContain('お名前未登録')
    expect(document.body.textContent).not.toContain('お名前未登録さん')
    expect(document.body.textContent).toContain('花子さん')
  } finally { await act(async () => root.unmount()); host.remove() }
})
