// @vitest-environment happy-dom
/**
 * 画像と店舗情報のひも付けの編集とプレビュー。
 * 画像ブロックへの登録画像のひも付け、本文への店舗情報のひも付け、外す操作、壊れた項目の警告を見る。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyLayout, type FormLayout } from '@line-crm/shared'

vi.mock('@/components/shared/media-picker-dialog', () => ({
  default: ({ onSelect }: { onSelect: (item: { id: string; filename: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'media-1', filename: '店内.jpg' })}>見本画像を選ぶ</button>
  ),
}))

const versions = vi.hoisted(() => vi.fn())
const commonVars = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: { ...actual.api.media, deleteImpact: versions },
      commonVars: { ...actual.api.commonVars, list: commonVars },
    },
  }
})

import ReferencesPanel from './references-panel'

;(globalThis as unknown as { IS_REACT_ENVIRONMENT: boolean }).IS_REACT_ENVIRONMENT = true

const layout: FormLayout = {
  ...emptyLayout(),
  sections: [{
    id: 's1',
    name: '案内',
    blocks: [
      { id: 'img-1', kind: 'image', mediaUrl: 'https://example.com/a.jpg' },
      { id: 'txt-1', kind: 'text', text: '営業時間の案内' },
    ],
  }],
}

let root: Root | null = null
let container: HTMLDivElement | null = null
async function renderPanel(props?: { readOnly?: boolean; published?: boolean; references?: { blockId: string; kind: 'image' | 'store_information'; mediaId?: string; versionNo?: number; alt?: string; fields?: Record<string, { varKey: string }> }[] }) {
  const onChange = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(<ReferencesPanel accountId="acc-1" layout={layout} references={(props?.references ?? []) as never} states={null} hasPublishedVersion={props?.published} onChangeReferences={onChange} readOnly={props?.readOnly} />)
  })
  return { onChange }
}
beforeEach(() => {
  versions.mockResolvedValue({ success: true, data: { versions: [{ versionNo: 1, isCurrent: false }, { versionNo: 2, isCurrent: true }] } })
  commonVars.mockResolvedValue({ success: true, data: [{ id: 'cv-1', varKey: 'phone', name: '電話番号' }] })
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.clearAllMocks()
})

describe('references-panel', () => {
  it('見出しと「？」の説明を出し、未設定のブロックに登録画像を選ぶとひも付けが足される', async () => {
    const { onChange } = await renderPanel()
    expect(screen.getByRole('heading', { name: '画像と店舗情報のひも付け' })).toBeTruthy()
    const helpBtn = screen.getByRole('button', { name: '画像と店舗情報のひも付けの説明' })
    fireEvent.click(helpBtn)
    const tipId = helpBtn.getAttribute('aria-describedby')
    expect(tipId ? document.getElementById(tipId)?.textContent : '').toContain('画像は登録メディアの決まった版を、見出しや本文は店舗の共通情報を使えます。公開した時の内容で固定されます。使わない場合は未設定のままで大丈夫です。')

    fireEvent.click(screen.getByRole('button', { name: '登録画像から選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: '見本画像を選ぶ' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: '登録画像から選ぶ' })).toBeTruthy())
    await waitFor(() => expect(screen.getByRole('button', { name: '使う版' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '使う版' }))
    fireEvent.click(within(screen.getByRole('option', { name: '第2版（最新）' })).getByRole('button'))
    fireEvent.change(screen.getByRole('textbox', { name: '代替テキスト' }), { target: { value: '店内の写真' } })
    fireEvent.click(screen.getByRole('button', { name: 'この版を使う' }))
    expect(onChange).toHaveBeenCalledWith([{ blockId: 'img-1', kind: 'image', mediaId: 'media-1', versionNo: 2, alt: '店内の写真' }])
  })

  it('本文に店舗情報を選ぶとひも付けが足される', async () => {
    const { onChange } = await renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '店舗情報から選ぶ' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: '店舗情報から選ぶ' })).toBeTruthy())
    await waitFor(() => expect(screen.getByRole('button', { name: '店名' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '店名' }))
    fireEvent.click(screen.getByRole('radio', { name: '電話番号（phone）' }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    fireEvent.click(screen.getByRole('button', { name: 'この内容でひも付ける' }))
    expect(onChange).toHaveBeenCalledWith([{ blockId: 'txt-1', kind: 'store_information', fields: { displayName: { varKey: 'phone' } } }])
  })

  it('付いている参照は外せる', async () => {
    const { onChange } = await renderPanel({ references: [{ blockId: 'img-1', kind: 'image', mediaId: 'media-1', versionNo: 1, alt: '店内' }] })
    fireEvent.click(screen.getByRole('button', { name: '外す' }))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('壊れた参照は保存前に警告が出る', async () => {
    await renderPanel({ references: [{ blockId: 'img-1', kind: 'image' }] as never })
    expect(screen.getByText('画像と店舗情報のひも付けに読み取れない項目があります。外して選び直してから保存してください。')).toBeTruthy()
  })

  it('閲覧のみの人には変える操作を出さない', async () => {
    await renderPanel({ readOnly: true })
    expect(screen.queryByRole('button', { name: '登録画像から選ぶ' })).toBeNull()
    expect(screen.queryByRole('button', { name: '店舗情報から選ぶ' })).toBeNull()
  })

  it('公開済みで状態をまだ読めないときは、未公開とは区別して伝える', async () => {
    await renderPanel({ published: true })
    expect(screen.getAllByText('公開中の状態は未確認').length).toBe(2)
    expect(screen.queryByText('公開後に状態が出ます')).toBeNull()
  })

  it('公開中の状態は行に札で出す', async () => {
    const states = new Map([['img-1', { blockId: 'img-1', kind: 'image', state: 'ready', content: { url: 'https://example.com/a.jpg', alt: '店', width: 100, height: 100, mimeType: 'image/jpeg', versionId: 'v1' } }]])
    const div = document.createElement('div')
    document.body.appendChild(div)
    const root = createRoot(div)
    await act(async () => {
      root.render(<ReferencesPanel accountId="acc-1" layout={layout} references={[{ blockId: 'img-1', kind: 'image', mediaId: 'media-1', versionNo: 1, alt: '店' }]} states={states as never} onChangeReferences={() => {}} />)
    })
    expect(screen.getByText('登録画像：第1版')).toBeTruthy()
    expect(screen.getByText('使える')).toBeTruthy()
    await act(async () => { root.unmount() })
    div.remove()
  })

  it('対応付けられる表示ブロックも参照も無いときは「画像と店舗情報のひも付け」を出さない', async () => {
    const emptyLayout = { version: 2 as const, sections: [{ id: 's1', title: 'セクション1', blocks: [] }] }
    const div = document.createElement('div')
    document.body.appendChild(div)
    const r = createRoot(div)
    await act(async () => {
      r.render(<ReferencesPanel accountId="acc-1" layout={emptyLayout as never} references={[]} states={null} onChangeReferences={() => {}} />)
    })
    expect(div.textContent).not.toContain('画像と店舗情報のひも付け')
    await act(async () => { r.unmount() })
    div.remove()
  })
})
