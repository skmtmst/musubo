// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))

import { ConversionDetailDialog, type ConversionDetailDialogProps } from './dialogs'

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

describe('成果地点詳細の処理中スピナーと非連動・二度押し防止', () => {
  it('詳細窓で「鍵を出し直す」や「受け口を止める」を押すと押したボタンだけスピナーが出て、隣やフッターボタンは連動して回らず、完了で戻る', async () => {
    const issueHold = deferred<void>()
    const stopHold = deferred<void>()
    const issueCall = vi.fn(() => issueHold.promise)
    const openStopCall = vi.fn(() => stopHold.promise)

    const target = {
      id: 'cv-1',
      name: '会員登録',
      state: 'active',
      status: 'active',
      sourceType: 'webhook',
      measureMethod: 'webhook',
      ingest: { configured: true, disabledAt: null },
      deduplicationMode: 'every',
      valueMode: 'none',
      attributionDays: 30,
      count30d: 10,
      value30d: 0,
      usageCount: 1,
    } as unknown as NonNullable<ConversionDetailDialogProps['detailTarget']>

    function Harness() {
      const [ingestBusy, setIngestBusy] = useState<'' | 'issue' | 'toggle'>('')
      return (
        <ConversionDetailDialog
          detailTarget={target}
          setDetailTarget={vi.fn()}
          publishing={false}
          publishDraft={vi.fn()}
          openEdit={vi.fn()}
          openStop={() => openStopCall()}
          issueIngest={() => {
            setIngestBusy('issue')
            return issueCall().finally(() => setIngestBusy(''))
          }}
          toggleIngest={vi.fn()}
          ingestBusy={ingestBusy}
          ingestError=""
          issuedSecret=""
          ingestEvents={[]}
          definitionEvents={[]}
          eventsFailed={false}
          canReverse
          openReversal={vi.fn()}
        />
      )
    }

    render(<Harness />)
    const issueButton = await screen.findByRole('button', { name: '鍵を出し直す' })
    const toggleButton = screen.getByRole('button', { name: '受け口を止める' })
    const stopButton = screen.getByRole('button', { name: '停止・削除する' })

    fireEvent.click(issueButton)
    fireEvent.click(issueButton)

    await waitFor(() => expect(issueButton.getAttribute('aria-busy')).toBe('true'))
    expect(toggleButton.getAttribute('aria-busy')).toBeNull()
    expect(stopButton.getAttribute('aria-busy')).toBeNull()
    expect(issueCall).toHaveBeenCalledTimes(1)

    await act(async () => {
      issueHold.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(issueButton.getAttribute('aria-busy')).toBeNull())

    fireEvent.click(stopButton)
    fireEvent.click(stopButton)

    await waitFor(() => expect(stopButton.getAttribute('aria-busy')).toBe('true'))
    expect(issueButton.getAttribute('aria-busy')).toBeNull()
    expect(toggleButton.getAttribute('aria-busy')).toBeNull()
    expect(openStopCall).toHaveBeenCalledTimes(1)

    await act(async () => {
      stopHold.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(stopButton.getAttribute('aria-busy')).toBeNull())
  })
})
