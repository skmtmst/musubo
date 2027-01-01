// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CancelReservationDialog, CancelClassDialog } from './booking-confirm-dialogs'
afterEach(cleanup)
it('予約を取り消す窓を閉じても確定しない', () => {
 const close = vi.fn(), confirm = vi.fn()
 render(<CancelReservationDialog open title="予約" subtitle="対象" facts={[]} fullAmount={null} messageFor={() => ''} onClose={close} onConfirm={confirm} />)
 expect(screen.queryByRole('button', { name: 'やめる', exact: true })).toBeNull()
 fireEvent.click(screen.getAllByRole('button', { name: '閉じる', exact: true }).at(-1)!)
 expect(close).toHaveBeenCalledOnce(); expect(confirm).not.toHaveBeenCalled()
})
it('休講の窓も閉じるで戻れる', () => {
 const close = vi.fn()
 render(<CancelClassDialog open subtitle="対象" facts={[]} counts={{members:0,paid:0,paidAmount:0,tickets:0,unpaid:0}} messageFor={() => ''} onClose={close} onConfirm={() => {}} />)
 expect(screen.queryByRole('button', { name: 'やめる', exact: true })).toBeNull()
 fireEvent.click(screen.getAllByRole('button', { name: '閉じる', exact: true }).at(-1)!)
 expect(close).toHaveBeenCalledOnce()
})
