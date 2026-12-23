// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PosterDialog from './poster-dialog'
import QrDialog from './qr-dialog'
import RouteShareCard from './detail-share'
import type { EntryRoute } from '@line-crm/shared'

const modules = vi.hoisted(() => vi.fn(async (..._args: [url: string]) => ({ size: 21, isDark: () => false })))
const file = vi.hoisted(() => vi.fn(async (..._args: [poster: unknown, format: string, font: string]) => new Blob(['x'])))
const draw = vi.hoisted(() => vi.fn())
vi.mock('@/lib/qr-image', () => ({ qrModules: modules, qrToDataURL: async () => 'data:image/png;base64,qr' }))
vi.mock('./poster-draw', () => ({ posterFile: file, drawPoster: draw, loadPosterFonts: async () => {} }))
vi.mock('@/lib/api', () => ({ api: { entryRoutes: {} } }))

const names: string[] = []
beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  names.length = 0
  modules.mockClear(); file.mockClear(); draw.mockClear()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:poster')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); document.documentElement.removeAttribute('data-theme') })

const URL_SAVED = 'https://api.example.com/r/shop'
const open = (props: Partial<React.ComponentProps<typeof PosterDialog>> = {}) => {
  const onClose = vi.fn()
  render(<PosterDialog url={URL_SAVED} routeName="店頭" shopName="THE SHED" coupon={false} onClose={onClose} {...props} />)
  return onClose
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const ready = () => waitFor(() => expect(button('PDFで保存').disabled).toBe(false))
const choose = async (label: string, option: string) => {
  fireEvent.click(document.getElementById(label === '言葉' ? 'poster-language' : 'poster-paper')!)
  const item = await screen.findByRole('option', { name: option })
  fireEvent.click(within(item).queryByRole('button') ?? item)
}
const samples = () => within(screen.getByRole('group', { name: 'キャッチコピーの見本' })).getAllByRole('button').map((item) => item.textContent)

it('選んだデザイン・文・紙・言葉で、保存ずみのURLのポスターを保存する', async () => {
  open()
  await ready()
  expect(modules).toHaveBeenCalledWith(URL_SAVED)
  fireEvent.click(screen.getByRole('radio', { name: /ダーク/ }))
  fireEvent.click(button('LINEからかんたん予約！'))
  await choose('紙の大きさ', 'はがき（手渡し・同封）')
  await choose('言葉', '英語')
  expect((screen.getByRole('textbox', { name: 'キャッチコピー' }) as HTMLInputElement).value).toBe('Easy booking on LINE!')
  fireEvent.click(button('PDFで保存'))
  await waitFor(() => expect(names).toEqual(['友だち募集ポスター_店頭_はがき.pdf']))
  expect(file.mock.calls[0].slice(0, 2)).toEqual([
    expect.objectContaining({ design: 'dark', paper: 'postcard', language: 'en', copy: 'Easy booking on LINE!', shopName: 'THE SHED' }), 'pdf'])
  await ready()
  fireEvent.click(button('画像で保存'))
  await waitFor(() => expect(names[1]).toBe('友だち募集ポスター_店頭_はがき.png'))
})

it('自分で書いた文は24文字までで、言葉を変えても残る', async () => {
  open()
  await ready()
  const input = screen.getByRole('textbox', { name: 'キャッチコピー' }) as HTMLInputElement
  expect(input.maxLength).toBe(24)
  fireEvent.change(input, { target: { value: '平日はランチ割引' } })
  await choose('言葉', '韓国語')
  expect(input.value).toBe('平日はランチ割引')
})

it('クーポンの見本は、クーポン付きのURLの時だけ出す', async () => {
  open()
  await ready()
  expect(samples()).toEqual(['うれしい情報をLINEでお届け！', 'お店の最新情報をお届け！', 'LINEからかんたん予約！', '友だち限定のお得な情報！'])
  cleanup()
  open({ coupon: true })
  await ready()
  expect(samples()).toHaveLength(5)
  expect(samples()[4]).toBe('友だち追加でクーポンをプレゼント！')
})

it('QRを作れない時は保存を止め、もう一度作れる', async () => {
  modules.mockRejectedValueOnce(new Error('chunk'))
  open()
  await screen.findByText('QRコードを作れませんでした')
  expect([button('画像で保存').disabled, button('PDFで保存').disabled]).toEqual([true, true])
  fireEvent.click(screen.getByRole('button', { name: /もう一度|再/ }))
  await ready()
})

it('保存に失敗したら、選んだ内容を残して知らせる', async () => {
  file.mockRejectedValueOnce(new Error('memory'))
  open()
  await ready()
  fireEvent.click(screen.getByRole('radio', { name: /あたたかい/ }))
  fireEvent.click(button('画像で保存'))
  expect((await screen.findByRole('alert')).textContent).toContain('ポスターを保存できませんでした')
  expect(names).toEqual([])
  expect((screen.getByRole('radio', { name: /あたたかい/ }) as HTMLInputElement).checked).toBe(true)
  await ready()
})

it('書いた後でも、確かめずに閉じる', async () => {
  const onClose = open()
  await ready()
  fireEvent.change(screen.getByRole('textbox', { name: 'キャッチコピー' }), { target: { value: 'あ' } })
  fireEvent.click(button('キャンセル'))
  expect(onClose).toHaveBeenCalledTimes(1)
})

const route = { id: 'r1', refCode: 'old', urlSlug: 'shop', name: '店頭', genre: null, isActive: true, couponEnabled: true } as unknown as EntryRoute

it('詳細から、いまの末尾のURLと店の名前で開く。停止中は押せない', async () => {
  const { rerender } = render(<RouteShareCard route={route} shopName="THE SHED" />)
  fireEvent.click(button('ポスターを作る'))
  await waitFor(() => expect(modules).toHaveBeenCalledWith(expect.stringMatching(/\/r\/shop$/)))
  expect(samples()).toHaveLength(5)
  fireEvent.click(button('キャンセル'))
  rerender(<RouteShareCard route={{ ...route, isActive: false }} shopName="THE SHED" />)
  const stopped = button('ポスターを作る')
  expect(stopped.disabled).toBe(true)
  expect(document.getElementById(stopped.getAttribute('aria-describedby')!)?.textContent).toBe('受付を再開すると、QRとポスターを使えます。')
})

it('QRの窓からも開き、閉じるとQRの窓へ戻る', async () => {
  render(<QrDialog route={{ ...route, id: 'r1', isActive: true, shopName: 'THE SHED' }} onClose={() => {}} />)
  fireEvent.click(button('ポスターを作る'))
  await ready()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  await waitFor(() => expect(draw).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ shopName: 'THE SHED' }), expect.any(Number), expect.anything()))
  fireEvent.click(button('キャンセル'))
  expect(await screen.findByRole('dialog', { name: '店頭 の QR コード' })).toBeTruthy()
})

it('保存を続けて押しても、1つだけ作って保存する', async () => {
  open()
  await ready()
  const save = button('PDFで保存')
  save.click(); save.click()
  await waitFor(() => expect(names).toHaveLength(1))
  await ready()
  expect(file).toHaveBeenCalledTimes(1)
})
