// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { addressText } from './profile'
it.each([
  ['Tokyo', 'Setagaya City', ['1-2-3'], 'Tokyo Setagaya City 1-2-3'],
  ['東京都', '世田谷区', ['1-2-3'], '東京都世田谷区1-2-3'],
  ['Tokyo,', 'Ōta City', [], 'Tokyo, Ōta City'],
  ['Tokyo', null, ['1-2-3'], 'Tokyo 1-2-3'],
  [null, 'Setagaya City', [], 'Setagaya City'],
  [null, null, [], '—'],
])('住所の表示で隣接する英数字だけを区切る', (administrativeArea, locality, addressLines, expected) => {
  const address = { postalCode: null, administrativeArea, locality, addressLines }
  const before = JSON.stringify(address)
  expect(addressText(address)).toBe(expected)
  expect(JSON.stringify(address)).toBe(before)
})
