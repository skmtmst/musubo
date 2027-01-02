// @vitest-environment happy-dom
/*
 * ★V8 メディアを入れる窓（src/v8/contents/media-upload-dialog.tsx）の動き。
 * 署名付きの保存先へ直接送り、1件ずつ進みを出し、失敗した1件だけを登録待ちへ戻して送り直せることを、
 * 窓を描いてファイルを選び、API と送信の呼び出しで確かめる。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const calls = vi.hoisted(() => ({
  prepare: [] as Array<{ accountId: string; files: Array<{ filename: string }> }>,
  put: [] as string[],
  complete: [] as Array<[string, { accountId: string; etag: string }]>,
  photoIds: new Map<string, string>(),
  /** 送信の返事を握る口。ファイル名ごと。 */
  putAnswer: new Map<string, (progress: (value: number) => void) => Promise<string>>(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: {
        ...actual.api.media,
        prepareUploads: async (input: { accountId: string; files: Array<{ filename: string }> }) => {
          calls.prepare.push(input)
          return { success: true, data: { sessions: input.files.map((file) => ({ id: `session-${file.filename}`, filename: file.filename, uploadUrl: 'https://r2.example.test/put', method: 'PUT', requiredHeaders: {}, expiresAt: '2099-01-01T00:00:00.000Z' })) } }
        },
        completeUpload: async (sessionId: string, input: { accountId: string; etag: string }) => {
          calls.complete.push([sessionId, input])
          return { success: true, data: { uploadSessionId: sessionId, status: 'completed', mediaId: calls.photoIds.get(sessionId) ?? null } }
        },
      },
      fileScan: { ...actual.api.fileScan, forMedia: async () => ({ success: true, data: { scan: { status: 'clean' } } }) },
    },
  }
})
vi.mock('./media-direct-upload', async (importOriginal: () => Promise<typeof import('./media-direct-upload')>) => ({
  ...(await importOriginal()),
  extractMediaMetadata: async () => ({}),
  putMediaFile: (session: { id: string; filename: string }, _file: File, onProgress: (value: number) => void) => {
    calls.put.push(session.id)
    const answer = calls.putAnswer.get(session.filename)
    return answer ? answer(onProgress) : Promise.resolve(`etag-${session.filename}`)
  },
}))

import MediaUploadDialog from './media-upload-dialog'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let onComplete = vi.fn()
let onClose = vi.fn()

beforeEach(() => {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn((file: File) => `blob:preview-${file.name}`)
    static revokeObjectURL = vi.fn()
  })
  calls.prepare.length = 0
  calls.put.length = 0
  calls.complete.length = 0
  calls.photoIds.clear()
  calls.putAnswer.clear()
  onComplete = vi.fn()
  onClose = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
const render = async (photoUpload?: React.ComponentProps<typeof MediaUploadDialog>['photoUpload']) => {
  await act(async () => root.render(
    <MediaUploadDialog open accountId="account-a" folders={[]} initialFolderId="" onClose={onClose} onComplete={onComplete}
      photoUpload={photoUpload} />,
  ))
  await settle()
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const pick = async (...files: File[]) => {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}
const press = async (text: string) => {
  const target = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)
  if (!target) throw new Error(`ボタンがありません: ${text}`)
  await act(async () => { target.click() })
  await settle()
}

it('コース写真では残り枚数の範囲で画像だけ登録し、登録済み写真の枠を再選択時にも残す', async () => {
  const onRegistered = vi.fn()
  calls.photoIds.set('session-first.png', 'media-1')
  calls.photoIds.set('session-second.png', 'media-2')
  await render({ maxFiles: 2, onRegistered })
  expect(dialog().querySelector<HTMLInputElement>('input[type="file"]')?.accept).toBe('image/png,image/jpeg,image/gif,image/webp')
  expect(dialog().textContent).toContain('2枚まで追加できます')
  const photo = (name: string) => new File(['test'], name, { type: 'image/png' })
  await pick(photo('first.png'), new File(['test'], 'movie.mp4', { type: 'video/mp4' }))
  expect(dialog().textContent).toContain('写真の形式を確認してください')
  await press('1件を登録する')
  expect(onRegistered).toHaveBeenCalledWith([{ id: 'media-1', scanStatus: 'clean' }])
  await pick(photo('second.png'), photo('over-limit.png'))
  expect(dialog().textContent).toContain('選択したファイル（2 / 2件）')
  expect(dialog().textContent).toContain('first.png')
  expect(dialog().textContent).not.toContain('over-limit.png')
  await press('1件を登録する')
  expect(onRegistered).toHaveBeenLastCalledWith([{ id: 'media-2', scanStatus: 'clean' }])
  expect(calls.put).toEqual(['session-first.png', 'session-second.png'])
  expect(dialog().querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true)
})
const png = (name: string) => new File(['x'], name, { type: 'image/png' })

describe('メディアを入れる窓', () => {
  it('何も選ばずに［0件を登録する］を押すと、送らずに「保存できません」と選ぶ所の赤枠を出して移る。選ぶと消えて登録できる（押せる保存・案 A）', async () => {
    await render()
    const missingLine = () => dialog().querySelector('[role="alert"][data-missing-input]')
    const slot = () => dialog().querySelector<HTMLElement>('[role="group"][aria-label="ファイルを選ぶ・ここにドラッグ"]')!
    const zero = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '0件を登録する')!
    expect(zero.disabled).toBe(false)
    expect(missingLine()).toBeNull()
    expect(slot().getAttribute('aria-invalid')).toBeNull()
    await press('0件を登録する')
    expect(calls.prepare).toHaveLength(0)
    expect(missingLine()?.textContent).toBe('保存できません。ファイルを入れてください。')
    expect(missingLine()?.parentElement?.hasAttribute('data-dialog-actions')).toBe(true)
    expect(zero.parentElement?.contains(missingLine()!)).toBe(false)
    expect(slot().getAttribute('aria-invalid')).toBe('true')
    await settle()
    expect(slot().contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.tagName).toBe('BUTTON')
    await pick(png('example.png'))
    expect(missingLine()).toBeNull()
    expect(slot().getAttribute('aria-invalid')).toBeNull()
    await press('1件を登録する')
    expect(calls.prepare).toHaveLength(1)
  })
  it('選んだ物が全部登録できない（形式・大きさ）時は、今までどおり押せない形と理由のまま', async () => {
    await render()
    await pick(new File(['x'], 'note.exe', { type: 'application/x-msdownload' }))
    const zero = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '0件を登録する')!
    expect(zero.disabled).toBe(true)
    expect(dialog().textContent).toContain('登録できるファイルを選んでください。')
    await act(async () => { zero.click() })
    expect(dialog().querySelector('[role="alert"][data-missing-input]')).toBeNull()
    expect(calls.prepare).toHaveLength(0)
  })
  it('LINEで送れる大きさと、保存先へ直接送ることを先に書く', async () => {
    await render()
    const text = dialog().textContent ?? ''
    expect(text).toContain('（MP3・M4A・200MB まで）')
    expect(text).toContain('（MP4・200MB まで）')
    expect(text).toContain('大きなファイルも管理画面を経由せず、保存先へ直接送ります。')
  })

  it('送信直前に1件ずつ予約し、保存先へ直接送ってから確認を頼む', async () => {
    await render()
    await pick(png('a.png'), png('b.png'))
    await press('2件を登録する')
    expect(calls.prepare).toHaveLength(2)
    expect(calls.prepare[0].accountId).toBe('account-a')
    expect(calls.prepare.map((call) => call.files.map((file) => file.filename))).toEqual([['a.png'], ['b.png']])
    expect(calls.put).toEqual(['session-a.png', 'session-b.png'])
    expect(calls.complete).toEqual([
      ['session-a.png', { accountId: 'account-a', etag: 'etag-a.png' }],
      ['session-b.png', { accountId: 'account-a', etag: 'etag-b.png' }],
    ])
    expect(dialog().textContent).toContain('2 件を登録しました')
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  it('選んだ写真を送信前に実画像で確認でき、添付一覧を選択欄の直下に表示する', async () => {
    await render()
    await pick(png('photo.png'))
    const image = dialog().querySelector<HTMLImageElement>('img[alt="photo.pngの登録前プレビュー"]')
    expect(image?.src).toBe('blob:preview-photo.png')
    expect(dialog().textContent).toContain('選択したファイル（1 / 10件）')
    expect(calls.prepare).toHaveLength(0)
    await press('写真を大きく見る')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2)
    expect(document.body.querySelector<HTMLImageElement>('img[alt="photo.png"]')?.src).toBe('blob:preview-photo.png')
  })

  it('1回に10件まで表示し、11件目以降は選択に含めない', async () => {
    await render()
    await pick(...Array.from({ length: 11 }, (_, index) => png(`${index}.png`)))
    expect(dialog().textContent).toContain('先頭の10件を表示しています')
    expect(dialog().textContent).toContain('選択したファイル（10 / 10件）')
    expect(dialog().textContent).not.toContain('10.png')
  })

  it('前の大きなファイルを送っている間は次の署名URLを発行しない', async () => {
    let release: () => void = () => {}
    calls.putAnswer.set('a.png', () => new Promise((resolve) => { release = () => resolve('etag-a') }))
    await render()
    await pick(png('a.png'), png('b.png'))
    await press('2件を登録する')
    expect(calls.prepare.map((call) => call.files[0].filename)).toEqual(['a.png'])
    await act(async () => { release() })
    await settle()
    expect(calls.prepare.map((call) => call.files[0].filename)).toEqual(['a.png', 'b.png'])
  })

  it('送っている間は1件ごとの進みを読み上げ欄に出す', async () => {
    let release: () => void = () => {}
    calls.putAnswer.set('a.png', (progress) => {
      progress(40)
      return new Promise((resolve) => { release = () => resolve('etag-a') })
    })
    await render()
    await pick(png('a.png'))
    await press('1件を登録する')
    const row = dialog().querySelector('li[aria-live="polite"]')
    expect(row?.textContent).toContain('送信中 40%')
    expect(dialog().querySelector('[role=progressbar][aria-label=登録しています]')?.getAttribute('aria-valuenow')).toBe('40')
    expect(dialog().textContent).not.toContain('ほかの欄を入れて進めます')
    await act(async () => { release() })
    await settle()
    expect(dialog().textContent).toContain('1 件を登録しました')
  })

  it('送れなかった1件だけを「もう一度試す」で登録待ちへ戻し、その1件だけを送り直す', async () => {
    calls.putAnswer.set('b.png', () => Promise.reject(new Error('network')))
    await render()
    await pick(png('a.png'), png('b.png'))
    await press('2件を登録する')
    expect(dialog().textContent).toContain('1 件を登録し、1 件は入りませんでした')
    expect(calls.complete.map(([session]) => session)).toEqual(['session-a.png'])
    expect(onComplete).toHaveBeenCalledTimes(1)

    calls.putAnswer.delete('b.png')
    await act(async () => { dialog().querySelector<HTMLButtonElement>('button[aria-label="「b.png」をもう一度試す"]')!.click() })
    await settle()
    await press('1件を登録する')
    expect(calls.prepare.at(-1)?.files.map((file) => file.filename)).toEqual(['b.png'])
    expect(calls.complete.map(([session]) => session)).toEqual(['session-a.png', 'session-b.png'])
  })

  it('登録前のファイルを選んで移動すると確認し、続けると選択を残す', async () => {
    await render()
    await pick(png('draft.png'))
    const link = document.createElement('a')
    link.href = '/templates'
    document.body.appendChild(link)
    await act(async () => { link.click() })
    await settle()
    const confirmation = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(element => element.textContent?.includes('保存していない変更があります'))
    expect(confirmation).toBeTruthy()
    const keep = [...confirmation!.querySelectorAll('button')].find(button => button.textContent?.includes('編集を続ける'))!
    await act(async () => { keep.click() })
    expect(dialog().textContent).toContain('draft.png')
    expect(calls.prepare).toHaveLength(0)
    link.remove()
  })


  it('選択中のファイルがあれば戻るを止める', async () => {
    await render()
    await pick(png('draft.png'))
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {})
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(go).toHaveBeenCalledWith(1)
    expect(document.body.textContent).toContain('保存していない変更があります')
    go.mockRestore()
  })

  it('閉じる時も未登録ファイルの破棄を確認する', async () => {
    await render()
    await pick(png('draft.png'))
    await act(async () => { dialog().querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click() })
    await settle()
    const confirmation = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(element => element.textContent?.includes('保存していない変更があります'))
    expect(confirmation).toBeTruthy()
    expect([...document.querySelectorAll('button')].some(button => button.textContent?.trim() === '保存せずに移る')).toBe(false)
    const discard = [...confirmation!.querySelectorAll('button')].find(button => button.textContent?.trim() === '保存せずに閉じる')!
    await act(async () => { discard.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(calls.prepare).toHaveLength(0)
  })

  it('全ファイルの登録後は離脱確認しない', async () => {
    await render()
    await pick(png('done.png'))
    await press('1件を登録する')
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })


  it('登録中は戻るを止め、応答後に離脱確認を解除する', async () => {
    let release: () => void = () => {}
    calls.putAnswer.set('draft.png', () => new Promise(resolve => { release = () => resolve('etag') }))
    await render()
    await pick(png('draft.png'))
    await press('1件を登録する')
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {})
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(go).toHaveBeenCalledWith(1)
    expect(document.body.textContent).not.toContain('保存していない変更があります')
    await act(async () => { release() })
    await settle()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    go.mockRestore()
  })

})


it('すべて登録後は件数を完了と示し、完了ボタンで閉じる', async () => {
  await render()
  await pick(png('done.png'))
  await press('1件を登録する')
  expect(dialog().textContent).not.toContain('1件を選択中')
  expect(dialog().textContent).not.toContain('0件を登録する')
  await press('完了')
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onComplete).toHaveBeenCalledTimes(1)
})
