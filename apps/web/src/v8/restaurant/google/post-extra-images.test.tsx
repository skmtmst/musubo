// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { POST_IMAGE_MAX, PostImageRow, type PostRowImage } from './post-extra-images'

afterEach(() => cleanup())

const image = (n: number): PostRowImage => ({ id: `m-${n}`, filename: `photo-${n}.jpg`, url: `https://example.test/${n}.jpg` })

function open(images: PostRowImage[], props: Partial<React.ComponentProps<typeof PostImageRow>> = {}) {
  const handlers = { onAddFile: vi.fn(), onMediaPick: vi.fn(), onAdjust: vi.fn(), onRemove: vi.fn(), onReorder: vi.fn() }
  render(<PostImageRow images={images} instagram busy={false} {...handlers} {...props} />)
  return handlers
}
const tiles = () => within(screen.getByRole('list', { name: '投稿の画像' })).getAllByRole('button').filter((node) => node.hasAttribute('data-media-pick-tile'))

describe('投稿の画像の並び（横1列）', () => {
  it('番号つきで並べ、1枚目は Google・Instagram、2枚目からは Instagram と出す。最後に＋、下に枚数', () => {
    open([image(1), image(2), image(3)])
    expect(tiles().map((tile) => tile.textContent)).toEqual(['1Google・Instagram', '2Instagram', '3Instagram'])
    expect(screen.getByRole('button', { name: '画像を追加する' })).toBeTruthy()
    expect(screen.getByText(`3 / ${POST_IMAGE_MAX}枚`)).toBeTruthy()
  })

  it('最初は1枚目を選んでいて、Google と Instagram の切り取りを別々に直せる', () => {
    const handlers = open([image(1), image(2)])
    expect(tiles()[0].getAttribute('aria-current')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Googleの切り取りを調整' }))
    fireEvent.click(screen.getByRole('button', { name: 'Instagramの切り取りを調整' }))
    expect(handlers.onAdjust.mock.calls).toEqual([[0, 'google'], [0, 'instagram']])
    fireEvent.click(screen.getByRole('button', { name: '1枚目を外す' }))
    expect(handlers.onRemove).toHaveBeenCalledWith(0)
  })

  it('画像を押すと選び、その1枚の［切り取りを調整］［外す］に替わる', () => {
    const handlers = open([image(1), image(2), image(3)])
    fireEvent.click(tiles()[2])
    expect(tiles().map((tile) => tile.getAttribute('aria-current'))).toEqual([null, null, 'true'])
    fireEvent.click(screen.getByRole('button', { name: '3枚目の切り取りを調整' }))
    expect(handlers.onAdjust).toHaveBeenCalledWith(2, undefined)
    fireEvent.click(screen.getByRole('button', { name: '3枚目を外す' }))
    expect(handlers.onRemove).toHaveBeenCalledWith(2)
  })

  it('＋で端末の画像を、隣のボタンで登録メディアから足す。10枚そろったら足す入口を出さない', () => {
    const handlers = open([image(1)])
    fireEvent.click(screen.getByRole('button', { name: '画像を追加する' }))
    fireEvent.click(screen.getByRole('button', { name: '登録メディアから追加する' }))
    expect([handlers.onAddFile.mock.calls.length, handlers.onMediaPick.mock.calls.length]).toEqual([1, 1])
    cleanup()
    open(Array.from({ length: POST_IMAGE_MAX }, (_, index) => image(index + 1)))
    expect(screen.getByText(`${POST_IMAGE_MAX} / ${POST_IMAGE_MAX}枚`)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /追加する/ })).toBeNull()
  })

  it('つまみの上下キーで、選んだ画像を前後へ動かす', () => {
    const handlers = open([image(1), image(2), image(3)])
    fireEvent.click(tiles()[1])
    fireEvent.keyDown(screen.getByRole('button', { name: /2枚目を並び替え/ }), { key: 'ArrowDown' })
    expect(handlers.onReorder).toHaveBeenCalledWith(['m-1', 'm-3', 'm-2'])
  })

  it('Instagram にも投稿しないときは1枚だけ。足す・並べ替えを出さず、Google とだけ出す', () => {
    open([image(1)], { instagram: false })
    expect(tiles().map((tile) => tile.textContent)).toEqual(['1Google'])
    expect(screen.getByText('1 / 1枚')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /追加する/ })).toBeNull()
    expect(screen.queryByText('つまみで並べ替え')).toBeNull()
    expect(screen.getByRole('button', { name: '1枚目の切り取りを調整' })).toBeTruthy()
  })

  it('処理中は押せない', () => {
    open([image(1), image(2)], { busy: true })
    expect((screen.getByRole('button', { name: '1枚目を外す' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '画像を追加する' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
