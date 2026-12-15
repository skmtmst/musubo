// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RestaurantCoursePhoto } from '@line-crm/shared'

const upload = vi.hoisted(() => vi.fn())
const scan = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/media-library-upload', () => ({ uploadToMediaLibrary: upload }))
vi.mock('@/lib/api', () => ({ api: {
  media: { contentUrl: (id: string, account: string) => `/api/media/${id}/content?accountId=${account}`, list: vi.fn(async () => ({ success: true, data: { items: [], total: 0 } })) },
  folders: { list: vi.fn(async () => ({ success: true, data: [] })) },
  fileScan: { forMedia: scan },
} }))

import CoursePhotos from './course-photos'

const photo = (id: string): RestaurantCoursePhoto => ({ mediaId: id, x: 50, y: 50 })
const png = () => new File(['i'], 'dish.png', { type: 'image/png' })
const choose = (file: File) => fireEvent.change(screen.getByLabelText('写真を追加（ファイル）'), { target: { files: [file] } })

beforeEach(() => {
  upload.mockReset().mockResolvedValue({ url: 'https://cdn.test/dish.png', item: { id: 'media-new' } })
  scan.mockReset().mockResolvedValue({ success: true, data: { scan: { status: 'clean' } } })
})
afterEach(cleanup)

describe('コースの写真の欄', () => {
  it('枠の中の［登録メディアから選択する］で選ぶ窓を開き、枚数を枠の下に出す', async () => {
    render(<CoursePhotos accountId="acc-a" photos={[photo('m1'), photo('m2')]} disabled={false} error={null} onChange={vi.fn()} />)
    expect(screen.getByText('2 / 5枚')).toBeTruthy()
    expect((screen.getByRole('button', { name: '登録メディアから選択する' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByTitle(/登録メディアに入れてから使います/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登録メディアから選択する' })) })
    expect(screen.getByRole('dialog', { name: 'コースの写真を選ぶ' })).toBeTruthy()
    expect(screen.getByText('選んだ 2 / 5枚')).toBeTruthy()
  })

  it('5枚入っているときは、枠から足せない', () => {
    render(<CoursePhotos accountId="acc-a" photos={['a', 'b', 'c', 'd', 'e'].map(photo)} disabled={false} error={null} onChange={vi.fn()} />)
    expect((screen.getByRole('button', { name: '登録メディアから選択する' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('枠へ入れたファイルは登録メディアへ入れ、検査を通ったら写真の最後に足す', async () => {
    const onChange = vi.fn()
    render(<CoursePhotos accountId="acc-a" photos={[photo('m1')]} disabled={false} error={null} onChange={onChange} />)
    await act(async () => { choose(png()) })
    expect(upload).toHaveBeenCalledExactlyOnceWith(expect.any(File), 'acc-a', 'image')
    expect(scan).toHaveBeenCalledExactlyOnceWith('media-new', 'acc-a')
    expect(onChange).toHaveBeenCalledExactlyOnceWith([photo('m1'), photo('media-new')])
  })

  it.each([
    ['pending', '写真を検査しています'],
    ['rejected', '検査を通らなかった写真は使えません'],
  ])('検査が %s の写真は足さず、理由を出す', async (status, message) => {
    scan.mockResolvedValue({ success: true, data: { scan: { status } } })
    const onChange = vi.fn()
    render(<CoursePhotos accountId="acc-a" photos={[photo('m1')]} disabled={false} error={null} onChange={onChange} />)
    await act(async () => { choose(png()) })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText(new RegExp(message))).toBeTruthy()
  })

  it('取り込みの途中でアカウントが替わったら、前のアカウントの写真を足さない', async () => {
    let finish!: (value: unknown) => void
    upload.mockReturnValue(new Promise(done => { finish = done }))
    const onChange = vi.fn()
    const view = render(<CoursePhotos accountId="acc-a" photos={[]} disabled={false} error={null} onChange={onChange} />)
    await act(async () => { choose(png()) })
    view.rerender(<CoursePhotos accountId="acc-b" photos={[]} disabled={false} error={null} onChange={onChange} />)
    await act(async () => { finish({ url: 'https://cdn.test/dish.png', item: { id: 'media-new' } }) })
    expect(onChange).not.toHaveBeenCalled()
  })
})
