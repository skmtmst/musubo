// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/lib/api'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { FollowupLeftNote, followupLeftOf, resetFollowupLeft } from './followup-left'

afterEach(() => {
  cleanup()
  clearToastsForTest()
  resetFollowupLeft()
  vi.restoreAllMocks()
})

it('知らせを送れない返事の本文が技術文でも、共通の理由と次の行動を実際の知らせへ表示する', async () => {
  vi.spyOn(api.conversionApprovals, 'approve').mockRejectedValue(
    new ApiError(503, 'API error: 500', 'approval_notice_none'),
  )
  const settled = vi.fn()
  render(<><FollowupLeftNote accountId="shop" items={[{ id: 'event', label: '見本の紹介', action: 'approved', message: '知らせが残っています' }]} onSettled={settled} /><ToastHost /></>)
  fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' }))
  expect(await screen.findByText('見本の紹介 の成果：LINEの知らせに失敗しました。時間をおいて、もう一度お試しください。')).toBeTruthy()
  expect(screen.getByRole('status', { name: '知らせ' }).textContent).not.toContain('API error: 500')
  await waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
  expect(api.conversionApprovals.approve).toHaveBeenCalledExactlyOnceWith('event', 'approved')
})


it('後の処理が残った返事の本文が技術文でも、判断済みの理由と次に押す操作を表示する', () => {
  const message = followupLeftOf(new ApiError(409, 'API error: 500', 'approval_followup_incomplete'))
  const text = '判断は保存しました。後の処理（報酬の記録・マイル・案件の動作）が終わっていません。「残りの処理をやり直す」を押してください。'
  render(<FollowupLeftNote accountId="shop" items={[{ id: 'event', label: '見本の紹介', action: 'approved', message: message! }]} onSettled={vi.fn()} />)
  expect(screen.getByText(`見本の紹介 の成果：${text}`)).toBeTruthy()
  expect(screen.queryByText('API error: 500')).toBeNull()
})
