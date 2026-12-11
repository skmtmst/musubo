// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ mode: 'customer_choice' as string | null, save: vi.fn(), depositSave: vi.fn(), initialDeposit: false, timeBand: 'dinner' }))
vi.mock('@/lib/api', async (load) => {
  const actual = await load<typeof import('@/lib/api')>()
  return { ...actual, bookingApi: { ...actual.bookingApi,
    getPaymentConfig: async () => ({ success: true, data: { mode: 'onsite', provider: 'stripe', holdMinutes: 10, keyConfigured: true, testMode: true } }),
    saveMenuPayment: (...args: unknown[]) => net.save(...args),
  } }
})
vi.mock('@/lib/api/helpers/booking-payment-admin', async (load) => {
  const actual = await load<typeof import('@/lib/api/helpers/booking-payment-admin')>()
  return { ...actual, bookingPaymentAdminApi: { ...actual.bookingPaymentAdminApi,
    connection: async () => ({ success: true, data: { connected: true, testMode: true } }),
    menuOverrides: async () => ({ success: true, data: { menus: [{ menuId: 'm1', mode: net.mode }] } }),
  } }
})
vi.mock('@/lib/api/helpers/booking-advanced', () => ({ bookingAdvancedApi: {
  saveMenuDeposit: (...args: unknown[]) => net.depositSave(...args),
  menuDeposit: async () => ({ data: { kind: net.initialDeposit ? 'percent' : 'none', value: net.initialDeposit ? 30 : null, inherit: !net.initialDeposit, conditions: { always: !net.initialDeposit, minPeople: null, weekdays: net.initialDeposit ? [5,6] : null, timeBand: net.initialDeposit ? net.timeBand : null }, version: 1 } }),
} }))
const { BookingMenuPaymentCard, useMenuDeposit } = await import('./menu-deposit')
const { useMenuPayment } = await import('./menu-payment')
function Form({ readOnly = false }: { readOnly?: boolean }) {
  const payment = useMenuPayment('booking', 'a', 'm1')
  const deposit = useMenuDeposit('a', 'm1')
  return <><BookingMenuPaymentCard payment={payment} deposit={deposit} price={8800} readOnly={readOnly} /><button onClick={() => void Promise.all([payment.save(), deposit.save()])}>保存する</button></>
}
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} }))); net.initialDeposit = false; net.timeBand = 'dinner'; net.mode = 'customer_choice'; net.depositSave.mockReset().mockImplementation(async (_account, _menu, body) => ({ data: { ...body, version: 2 } })); net.save.mockReset().mockResolvedValue({ success: true }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('お客さまが選ぶ設定を読み戻せ、閲覧でも店頭払いと取り違えない', async () => {
  const view = render(<Form />)
  const choice = await screen.findByRole('checkbox', { name: /お客さまが選ぶ/ }) as HTMLInputElement
  expect(choice.checked).toBe(true)
  expect((screen.getByRole('radio', { name: /いつもの方法/ }) as HTMLInputElement).checked).toBe(false)
  view.rerender(<Form readOnly />)
  expect(await screen.findByText('お客さまが選ぶ')).toBeTruthy()
})

it('デポジットの選択と共存し、先払いか店頭払いをお客さまが選べる設定も保存できる', async () => {
  net.mode = null
  render(<Form />)
  fireEvent.click(await screen.findByRole('radio', { name: /お店で払う/ }))
  const choice = await screen.findByRole('checkbox', { name: /お客さまが選ぶ/ }) as HTMLInputElement
  fireEvent.click(choice)
  expect(choice.checked).toBe(true)
  expect(screen.getByRole('radio', { name: /デポジット/ })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  await waitFor(() => expect(net.save).toHaveBeenCalledWith('a', 'm1', { mode: 'customer_choice', provider: 'stripe' }))
})

for (const name of ['先払い', 'お店で払う', 'いつもの方法']) {
  it(`デポジットから${name}へ戻して有効な解除設定を保存する`, async () => {
    net.initialDeposit = true
    net.mode = 'online'
    net.depositSave.mockResolvedValue({ data: { kind: 'none', value: null, inherit: true, version: 2 } })
    render(<Form />)
    fireEvent.click(await screen.findByRole('radio', { name: /デポジット/ }))
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(name) }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
    await waitFor(() => expect(net.depositSave).toHaveBeenCalledWith('a', 'm1', expect.objectContaining({ kind: 'none', value: null, inherit: name === 'いつもの方法', conditions: { always: true, minPeople: null, weekdays: null, timeBand: null } })))
  })
}

it('金・土の夜を17時から日終端の条件として保存する', async () => {
  render(<Form />)
  fireEvent.click(await screen.findByRole('radio', { name: /デポジット/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: '金・土の夜' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  await waitFor(() => expect(net.depositSave).toHaveBeenCalledWith('a','m1',expect.objectContaining({ conditions: { always:false, minPeople:null, weekdays:[5,6], timeBand:'17:00-24:00' } })))
})
it.each([['17:00-24:00',true],['18:00-22:00',false],['dinner',false]])('読み戻した%sを金土の夜と取り違えない', async (timeBand,checked) => {
  net.initialDeposit = true; net.timeBand = timeBand
  render(<Form />)
  expect((await screen.findByRole('checkbox',{name:'金・土の夜'}) as HTMLInputElement).checked).toBe(checked)
})

it('金土の夜を外し、ほかの条件がなければいつもに戻す', async () => {
 render(<Form />)
 fireEvent.click(await screen.findByRole('radio',{name:/デポジット/}))
 const night=screen.getByRole('checkbox',{name:'金・土の夜'})
 fireEvent.click(night);fireEvent.click(night)
 expect((screen.getByRole('checkbox',{name:'いつも'}) as HTMLInputElement).checked).toBe(true)
})
