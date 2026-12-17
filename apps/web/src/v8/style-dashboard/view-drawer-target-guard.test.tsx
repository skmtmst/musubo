// @vitest-environment happy-dom
import React, { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
})

import { ClosureDialog, ViewDrawer } from './settings-panels'
import type { StyleLayout } from './model'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleLayout: StyleLayout = {
  base: 'サロン',
  changed: 0,
  version: 1,
  metricsCustomized: false,
  metricIds: ['today'],
  cards: [
    { id: 'bookings', label: '今日の予約', on: true },
    { id: 'staff', label: '担当ボード', on: true },
  ],
}

afterEach(() => {
  cleanup()
})

describe('スタイルダッシュボード設定パネルの店切替・key張り直し時のロック保持', () => {
  it('表示変更の引き出しで保存通信中に店Aから店Bへ切り替えると新店はブロックされない', async () => {
    const holdA = deferred<void>()
    const holdB = deferred<void>()
    const onSaveA = vi.fn(() => holdA.promise)
    const onSaveB = vi.fn(() => holdB.promise)

    const view = render(
      <ViewDrawer
        open
        accountId="acc-1"
        layout={sampleLayout}
        industry="salon"
        defaultMetrics={[{ id: 'today', metricId: 'today', title: '今日', value: 1 }]}
        busy={false}
        onClose={vi.fn()}
        onSave={onSaveA}
        onReset={vi.fn()}
        onChangeStyle={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('switch', { name: '今日の予約' }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(onSaveA).toHaveBeenCalledTimes(1))

    view.rerender(
      <ViewDrawer
        open
        accountId="acc-2"
        layout={sampleLayout}
        industry="salon"
        defaultMetrics={[{ id: 'today', metricId: 'today', title: '今日', value: 2 }]}
        busy={false}
        onClose={vi.fn()}
        onSave={onSaveB}
        onReset={vi.fn()}
        onChangeStyle={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('switch', { name: '今日の予約' }))
    const saveButtonB = screen.queryByRole('button', { name: '保存する' })
    expect(saveButtonB).not.toBeNull()
    fireEvent.click(saveButtonB!)
    await waitFor(() => expect(onSaveB).toHaveBeenCalledTimes(1))

    await act(async () => {
      holdA.resolve()
      holdB.resolve()
      await Promise.resolve()
    })
  })

  it('休みを入れる窓がkey変更で張り直されても親側のロックで通信完了まで二重保存しない', async () => {
    const holdSave = deferred<void>()
    const onSave = vi.fn(() => holdSave.promise)

    function Host({ accountId }: { accountId: string }) {
      const inFlightSavesRef = useRef(new Set<string>())
      const [open] = useState(true)
      return (
        <ClosureDialog
          key={JSON.stringify([accountId, null])}
          open={open}
          date="2026-11-02"
          targets={{ staff: [{ id: 'st-1', name: '山田' }], seats: [] }}
          seatNoun="担当者"
          busy={false}
          onClose={vi.fn()}
          onSave={onSave}
          accountId={accountId}
          inFlightSaves={inFlightSavesRef.current}
        />
      )
    }

    const view = render(<Host accountId="acc-1" />)
    fireEvent.click(await screen.findByRole('button', { name: '休みを入れる' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))

    view.rerender(<Host accountId="acc-2" />)
    view.rerender(<Host accountId="acc-1" />)
    fireEvent.click(await screen.findByRole('button', { name: '休みを入れる' }))
    expect(onSave).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve()
      await Promise.resolve()
    })
  })
})
