import { describe, expect, it } from 'vitest'
import { isInternalRichMenuName, richMenuDisplayName } from './rich-menu-display-name'

describe('リッチメニューの名前（内部の番号を出さない）', () => {
  it('公開の内部名・UUID・LINE の番号・空は内部の名前とみなす', () => {
    for (const name of ['lhm:1fc937fa-c84e-4d59-aa71-fb8a2b3c4d5e:0a1b2c3d-1111-2222-3333-444455556666', '1fc937fa-c84e-4d59-aa71-fb8a2b3c4d5e', 'richmenu-0123456789abcdef0123456789abcdef', '', '  ', null]) {
      expect(isInternalRichMenuName(name)).toBe(true)
    }
    expect(isInternalRichMenuName('ランチの案内')).toBe(false)
  })
  it('運用者に分かる言葉で出す', () => {
    expect(richMenuDisplayName({ id: 'richmenu-1', name: 'lhm:abc:def', isDefault: false })).toBe('名前のないメニュー')
    expect(richMenuDisplayName({ id: 'richmenu-1', name: 'lhm:abc:def', isDefault: true })).toBe('みんなと同じメニュー')
    expect(richMenuDisplayName({ id: 'richmenu-1', name: '通常メニュー', isDefault: true })).toBe('みんなと同じ（通常メニュー）')
    expect(richMenuDisplayName({ id: 'richmenu-1', name: 'VIP 向け', isDefault: false })).toBe('VIP 向け')
    expect(richMenuDisplayName({ id: 'richmenu-1', name: null, isDefault: false })).toBe('名前のないメニュー')
    expect(richMenuDisplayName({ id: null, name: null, isDefault: false })).toBe('設定なし')
  })
})
