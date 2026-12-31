// @vitest-environment happy-dom
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import Dialog from './dialog'
import QrStoppedNotice from '../dashboard/qr-stopped-notice'
afterEach(cleanup)
it('解除の見出しを知らせで包まず、理由と失敗の知らせを同じ窓に出す', () => {
  render(<Dialog open title="統合を解除" tone="destructive" error="保存できませんでした"><label>解除する理由<textarea /></label></Dialog>)
  const heading = screen.getByRole('heading', { name: '統合を解除' })
  expect(heading.closest('[data-design-part="notice"]')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('保存できませんでした')
  expect(screen.getByRole('textbox')).toBeTruthy()
})

it('停止中の経路は処理失敗ではなく注意として知らせる', () => {
 render(<QrStoppedNotice />)
 const notice = screen.getByRole('alert')
 expect(notice.textContent).toContain('注意：')
 expect(notice.textContent).not.toContain('失敗')
})
