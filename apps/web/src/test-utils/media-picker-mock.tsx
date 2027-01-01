import React from 'react'
import { fireEvent, screen } from '@testing-library/react'

type PickerProps = { open: boolean; onSelect: (item: { id: string; url: string; filename: string; kind: string }) => void }
let nextUrl = ''

/** 登録メディアを選ぶ窓の代わり。開いている間だけ「見本の画像を使う」を出し、pickMedia で渡した画像を選んだことにする。 */
export function mediaPickerMock() {
  return {
    default: ({ open, onSelect }: PickerProps) => open
      ? <button type="button" onClick={() => onSelect({ id: 'picked-media', url: nextUrl, filename: '見本.png', kind: 'image' })}>見本の画像を使う</button>
      : null,
  }
}

/** 画面の「画像を選ぶ」を押し、選ぶ窓で画像を1枚選ぶ。 */
export function pickMedia(url: string) {
  nextUrl = url
  fireEvent.click(screen.getByRole('button', { name: '画像を選ぶ' }))
  fireEvent.click(screen.getByRole('button', { name: '見本の画像を使う' }))
}
