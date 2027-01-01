// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ShopifyConnect from './shopify-connect'
import UberDirectConnect from './uber-direct-connect'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
afterEach(cleanup)
for (const Component of [ShopifyConnect, UberDirectConnect]) {
  it(`${Component.name} は権限なしで解除を開始できない`, () => {
    const connection = { connected: true, published: true, billingApproved: true, legalNotice: true, collections: [], openOrders: 0 }
    render(<Component accountId="a" connection={connection as never} canManage={false} lockedReason="管理者だけが変更できます" onChanged={() => {}} onClose={() => {}} />)
    const button = screen.getByRole('button', { name: '連携を解除する', exact: true })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(screen.queryByText(/連携を解除しますか/)).toBeNull()
  })
}
