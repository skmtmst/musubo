// @vitest-environment happy-dom
/*
 * Google とつなぐ前の確かめ（A04。Pen 1204-1205-guide-a04-a06-hours-gourmet.pen の③）。
 * 手で営業時間を入れた店だけ窓を出し、「つなぐ」で先へ進む。「やめる」ではつながない。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useManualHoursConnectConfirm } from './manual-hours-connect-confirm'

const fixture = vi.hoisted(() => ({ storeContext: vi.fn(), openingHours: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { storeContext: fixture.storeContext, openingHours: fixture.openingHours } }))

const hoursData = (googleStatus: string | null, open: boolean) => ({
  success: true, data: { storeId: 'store-1', version: 1, googleStatus, hours: [{ weekday: 1, periods: open ? [{ opensAt: '17:00', closesAt: '22:00' }] : [] }] },
})

function Harness({ proceed, storeId }: { proceed: () => void; storeId?: string }) {
  const confirm = useManualHoursConnectConfirm('acc-1', storeId)
  return <><button onClick={() => void confirm.confirmThenConnect(proceed)}>Googleアカウントとつなぐ</button>{confirm.dialog}</>
}

afterEach(() => { cleanup(); vi.resetAllMocks() })

it('手で入れた営業時間がある店は、つなぐ前に確かめの窓を出す。「つなぐ」で進む', async () => {
  fixture.openingHours.mockResolvedValue(hoursData(null, true))
  const proceed = vi.fn()
  render(<Harness proceed={proceed} storeId="store-1" />)
  fireEvent.click(screen.getByText('Googleアカウントとつなぐ'))
  expect(await screen.findByText('Googleとつなぎますか？')).toBeTruthy()
  expect(screen.getByText('つなぐと、手で入れた営業時間はGoogleの営業時間に置き換わります。')).toBeTruthy()
  expect(proceed).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'つなぐ' }))
  await waitFor(() => expect(proceed).toHaveBeenCalledTimes(1))
  expect(fixture.openingHours).toHaveBeenCalledWith('acc-1', 'store-1')
})

it('「キャンセル」ではつながない', async () => {
  fixture.openingHours.mockResolvedValue(hoursData(null, true))
  const proceed = vi.fn()
  render(<Harness proceed={proceed} storeId="store-1" />)
  fireEvent.click(screen.getByText('Googleアカウントとつなぐ'))
  fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }))
  await waitFor(() => expect(screen.queryByText('Googleとつなぎますか？')).toBeNull())
  expect(proceed).not.toHaveBeenCalled()
})

it.each([
  ['営業時間が全部休み', hoursData(null, false)],
  ['すでに Google の営業時間を使っている', hoursData('connected', true)],
])('%s 店は窓を出さず、そのままつなぐ', async (_name, response) => {
  fixture.openingHours.mockResolvedValue(response)
  const proceed = vi.fn()
  render(<Harness proceed={proceed} storeId="store-1" />)
  fireEvent.click(screen.getByText('Googleアカウントとつなぐ'))
  await waitFor(() => expect(proceed).toHaveBeenCalledTimes(1))
  expect(screen.queryByText('Googleとつなぎますか？')).toBeNull()
})

it('店舗が分からないときは選んでいる店舗を読み、確かめられなければそのままつなぐ', async () => {
  fixture.storeContext.mockResolvedValue({ success: true, data: { selectedStore: { id: 'store-9', name: '店' } } })
  fixture.openingHours.mockRejectedValue(new Error('offline'))
  const proceed = vi.fn()
  render(<Harness proceed={proceed} />)
  fireEvent.click(screen.getByText('Googleアカウントとつなぐ'))
  await waitFor(() => expect(proceed).toHaveBeenCalledTimes(1))
  expect(fixture.openingHours).toHaveBeenCalledWith('acc-1', 'store-9')
})
