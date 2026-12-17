// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TodayList } from './today-list'
import { ViewDrawer } from './settings-panels'
import type { StyleLayout, StyleRow } from './model'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('用途別ホームの処理中スピナーと非連動・二度押し防止', () => {
  it('今日の予約一覧で行内「来店」は通信中にスピナーを出し二度押しを防ぎ、「取り消す」通信中に隣の「退店」が連動して回らない', async () => {
    const visitHold = deferred<void>()
    const undoHold = deferred<void>()
    const visitCall = vi.fn(() => visitHold.promise)
    const undoCall = vi.fn(() => undoHold.promise)

    const rows: StyleRow[] = [
      { id: 'row-visit', time: '10:00', name: '佐藤', action: 'visit', past: true },
      { id: 'row-depart', time: '11:00', name: '鈴木', action: 'depart' },
    ]

    function Harness() {
      const [busyId, setBusyId] = useState('')
      return (
        <TodayList
          style="restaurant"
          rows={rows}
          note=""
          canWrite
          busyId={busyId}
          menuFor={() => []}
          onVisit={(row) => {
            setBusyId(row.id)
            return visitCall().finally(() => setBusyId(''))
          }}
          onNoShow={vi.fn()}
          onDepart={vi.fn()}
          onUndo={(row) => {
            setBusyId(row.id)
            return undoCall().finally(() => setBusyId(''))
          }}
        />
      )
    }

    render(<Harness />)
    const visitButton = screen.getByRole('button', { name: /を来店にする/ })
    const noShowButton = screen.getByRole('button', { name: /を無断にする/ })

    fireEvent.click(visitButton)
    fireEvent.click(visitButton)

    await waitFor(() => expect(visitButton.getAttribute('aria-busy')).toBe('true'))
    expect(noShowButton.getAttribute('aria-busy')).toBeNull()
    expect(visitCall).toHaveBeenCalledTimes(1)

    await act(async () => {
      visitHold.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(visitButton.getAttribute('aria-busy')).toBeNull())

    const departButton = screen.getByRole('button', { name: /を退店にする/ })
    const undoButton = screen.getByRole('button', { name: /の来店の印を取り消す/ })

    fireEvent.click(undoButton)
    await waitFor(() => expect(undoButton.getAttribute('aria-busy')).toBe('true'))
    expect(departButton.getAttribute('aria-busy')).toBeNull()
    expect(undoCall).toHaveBeenCalledTimes(1)

    await act(async () => {
      undoHold.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(undoButton.getAttribute('aria-busy')).toBeNull())
  })

  it('表示設定ドロワーで「型に戻す」を押すと「型に戻す」だけスピナーが出て、下の「保存する」は連動して回らない', async () => {
    const resetHold = deferred<void>()
    const resetCall = vi.fn(() => resetHold.promise)
    const layout: StyleLayout = {
      version: 1,
      base: 'サロン',
      changed: 1,
      metricsCustomized: false,
      metricIds: ['m1'],
      cards: [{ id: 'today', label: '今日の予約', on: true, locked: false }],
    }

    function DrawerHarness() {
      const [busy, setBusy] = useState(false)
      return (
        <ViewDrawer
          open
          layout={layout}
          industry="salon"
          defaultMetrics={[{ id: 'm1', metricId: 'm1', title: '予約数', valueText: '3' }]}
          busy={busy}
          onClose={vi.fn()}
          onSave={vi.fn()}
          onReset={() => {
            setBusy(true)
            return resetCall().finally(() => setBusy(false))
          }}
          onChangeStyle={vi.fn()}
        />
      )
    }

    render(<DrawerHarness />)
    const resetButton = await screen.findByRole('button', { name: '型に戻す' })
    const saveButton = screen.getByRole('button', { name: '保存する' })

    fireEvent.click(resetButton)
    fireEvent.click(resetButton)

    await waitFor(() => expect(resetButton.getAttribute('aria-busy')).toBe('true'))
    expect(saveButton.getAttribute('aria-busy')).toBeNull()
    expect(resetCall).toHaveBeenCalledTimes(1)

    await act(async () => {
      resetHold.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(resetButton.getAttribute('aria-busy')).toBeNull())
  })
})
