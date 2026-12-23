// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: net.toast }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => null }))

import { useBulkRunner } from '@/components/shared/bulk-runner'
import { BannerDistributionV8 } from './distribution'

type Image = { id: string; deliveredAccountIds: string[] }
const A: Image = { id: 'img-a', deliveredAccountIds: [] }
const B: Image = { id: 'img-b', deliveredAccountIds: [] }
const ACCOUNTS = [{ id: 'shop-1', name: '渋谷店' }, { id: 'shop-2', name: '新宿店' }]

let control: { setAllowed: (on: boolean) => void; setImages: (images: Image[]) => void } | null = null

function Harness({ deliverImage }: { deliverImage: (image: Image, accountIds: string[]) => Promise<void> }) {
  const [allowed, setAllowed] = useState(true)
  const [images, setImages] = useState<Image[]>([A, B])
  control = { setAllowed, setImages }
  const runner = useBulkRunner<Image>({ getId: image => image.id, live: images, scope: 'project-1', allowed })
  return <BannerDistributionV8<Image> projectName="秋のキャンペーン" images={images} runner={runner} accounts={ACCOUNTS} accountsFailed={false}
    folders={{ folders: [], membership: null, failed: false }} filter="all" onFilter={() => {}}
    deliverImage={deliverImage} failureMessage={() => '配れませんでした'} onClose={() => {}} />
}

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const toConfirm = async (accounts: string[]) => {
  for (const name of accounts) fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) }))
  await press(`選んだ ${accounts.length} アカウントを確かめる`)
}

beforeEach(() => { net.toast.mockReset(); control = null })

describe('統括バナーの配る窓（まとめての実行）', () => {
  it('配っている途中で書けなくなったら、成功と出さず、配っていない枚数とアカウントを残す', async () => {
    const gate = deferred()
    const deliverImage = vi.fn(async (image: Image) => { if (image.id === 'img-a') await gate.promise })
    render(<Harness deliverImage={deliverImage} />)
    await toConfirm(['渋谷店', '新宿店'])
    await press('2 アカウントへ配る')
    act(() => control!.setAllowed(false))
    await act(async () => { gate.resolve(); await gate.promise })
    await waitFor(() => expect(screen.queryByText('配っています…')).toBeNull())
    expect(deliverImage).toHaveBeenCalledTimes(1)
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('1枚を配りました。')
    expect(dialog.textContent).toContain('残り1枚は止まったため配っていません')
    expect(dialog.textContent).toContain('2枚は止まったため配っていません')
    expect(dialog.textContent).not.toContain('配り済みでした')
  })

  it('確かめた後に配る画像が変わったら送らず、確かめ直してもらう', async () => {
    const deliverImage = vi.fn(async () => {})
    render(<Harness deliverImage={deliverImage} />)
    await toConfirm(['渋谷店'])
    act(() => control!.setImages([A]))
    await press('1 アカウントへ配る')
    expect(deliverImage).not.toHaveBeenCalled()
    expect(screen.getByText('一覧が変わりました。今の内容を確かめてから、もう一度押してください。')).toBeTruthy()
    await press('1 アカウントへ配る')
    expect(deliverImage).toHaveBeenCalledTimes(1)
  })
})
