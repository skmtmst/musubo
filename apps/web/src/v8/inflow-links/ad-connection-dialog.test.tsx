// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const create = vi.hoisted(() => vi.fn())
const list = vi.hoisted(() => vi.fn())
const update = vi.hoisted(() => vi.fn())
const connect = vi.hoisted(() => vi.fn(async () => ({ success: true })))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), api: { adPlatforms: { create, connect, list, update } } }))
import { ApiError } from '@/lib/api'
import AdConnection from './ad-connection-dialog'
import { scrollMotion } from '@/components/shared/overlay-utils'
afterEach(cleanup)
it('接続情報の編集中は移動前に確認する', async () => {
  window.history.replaceState(null, '', '/inflow-links/ads')
  render(<><AdConnection provider={{ key: 'meta', label: 'Meta' }} accountId="a" onClose={vi.fn()} onSaved={async () => {}} /><a href="/events">イベントへ</a></>)
  fireEvent.change(screen.getByLabelText('アクセストークン'), { target: { value: 'test-value' } })
  fireEvent.click(screen.getByRole('link', { name: 'イベントへ' }))
  expect(await screen.findByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
})
it('不足する接続欄を赤くして最初の欄へ移り、保存を呼ばない', () => {
  create.mockClear()
  render(<AdConnection provider={{ key: 'meta', label: 'Meta' }} accountId="a" onClose={vi.fn()} onSaved={async () => {}} />)
  const first = screen.getByLabelText('広告アカウントID')
  const scroll = vi.fn()
  first.scrollIntoView = scroll
  fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' }))
  expect(first.getAttribute('aria-invalid')).toBe('true')
  expect(document.activeElement).toBe(first)
  expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: scrollMotion() })
  expect(screen.getAllByRole('alert')).toHaveLength(3)
  expect(screen.queryByText('接続に必要な項目を入力してください')).toBeNull()
  expect(create).not.toHaveBeenCalled()
})
it('広告の接続保存中は×・背景・Esc・閉じるで消えない', async () => {
  let resolve!: (value: unknown) => void
  create.mockImplementation(() => new Promise(r => { resolve = r }))
  const close = vi.fn()
  render(<AdConnection provider={{ key: 'meta', label: 'Meta' }} accountId="a" onClose={close} onSaved={async () => {}} />)
  for (const [label, value] of [['広告アカウントID', 'account'], ['ピクセルID', 'pixel'], ['アクセストークン', 'secret']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' }))
  expect(screen.getAllByRole('button', { name: '閉じる', exact: true }).every(button => button.hasAttribute('disabled'))).toBe(true)
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.mouseDown(screen.getByRole('presentation'))
  expect(close).not.toHaveBeenCalled()
  await act(async () => resolve({ success: true, data: { id: 'p1' } }))
  expect(close).toHaveBeenCalledTimes(1)
})

/*
 * 開発時の StrictMode は Effect を「付ける→外す→付ける」と1回多く回す。
 * 「生きている」印を外すときだけ false にすると、付いているのに false が残り、
 * 接続の結果と「確認しています…」の解除を捨てる（WEB132 と同じ形）。
 */
it('StrictMode の下でも、つないだら閉じ、失敗したら文を出して押せる状態へ戻す', async () => {
  create.mockResolvedValueOnce({ success: true, data: { id: 'p1' } })
  const close = vi.fn()
  const fill = () => {
    for (const [label, value] of [['広告アカウントID', 'account'], ['ピクセルID', 'pixel'], ['アクセストークン', 'secret']]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
  }
  const view = render(<React.StrictMode><AdConnection provider={{ key: 'meta', label: 'Meta' }} accountId="a" onClose={close} onSaved={async () => {}} /></React.StrictMode>)
  fill()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' })) })
  expect(close).toHaveBeenCalledTimes(1)
  view.unmount()

  create.mockRejectedValueOnce(new Error('down'))
  render(<React.StrictMode><AdConnection provider={{ key: 'meta', label: 'Meta' }} accountId="a" onClose={close} onSaved={async () => {}} /></React.StrictMode>)
  fill()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' })) })
  expect(screen.getByRole('alert').textContent).toContain('接続できませんでした')
  expect(screen.getByRole('button', { name: '接続を確認してつなぐ' }).hasAttribute('disabled')).toBe(false)
  expect(close).toHaveBeenCalledTimes(1)
})

it('接続確認が失敗しても保存済みの入力だけなら移動確認を重ねない', async () => {
  window.history.replaceState(null, '', '/inflow-links/ads')
  create.mockResolvedValueOnce({ success: true, data: { id: 'p1' } })
  connect.mockResolvedValueOnce({ success: false } as never)
  render(<><AdConnection provider={{ key: 'meta', label: 'Meta' }} accountId="a" onClose={vi.fn()} onSaved={async () => {}} /><a href="/events">イベントへ</a></>)
  for (const [label, value] of [['広告アカウントID', 'account'], ['ピクセルID', 'pixel'], ['アクセストークン', 'secret']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '接続を確認してつなぐ' })) })
  expect(screen.getByText(/接続を確認できませんでした/)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'イベントへ' }))
  expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
})

it('A→B→Aで窓が作り直されても接続保存を重ねず、古い完了で閉じない', async () => {
 let resolve!: (v: unknown) => void
 create.mockReset().mockImplementationOnce(() => new Promise(r => { resolve=r }))
 const locks = new Set<string>(), close=vi.fn(), saved=vi.fn(async()=>{})
 const dialog=(account:string)=><AdConnection key={account} accountId={account} pendingWrites={locks} provider={{key:'meta',label:'Meta'}} onClose={close} onSaved={saved}/>
 const v=render(dialog('a'))
 const fill=()=>{for(const [label,value] of [['広告アカウントID','fixture-account'],['ピクセルID','fixture-pixel'],['アクセストークン','fixture-only']])fireEvent.change(screen.getByLabelText(label),{target:{value}})}
 fill(); fireEvent.click(screen.getByRole('button',{name:'接続を確認してつなぐ'}))
 expect(screen.getByRole('button',{name:'確認しています…'}).getAttribute('aria-busy')).toBe('true')
 v.rerender(dialog('b'));v.rerender(dialog('a'));fill()
 expect(screen.getByRole('button',{name:'確認しています…'}).hasAttribute('disabled')).toBe(true)
 fireEvent.click(screen.getByRole('button',{name:'確認しています…'}));expect(create).toHaveBeenCalledTimes(1)
 const connects=connect.mock.calls.length
 await act(async()=>resolve({success:true,data:{id:'old-platform'}}))
 expect(close).not.toHaveBeenCalled();expect(saved).not.toHaveBeenCalled();expect(connect).toHaveBeenCalledTimes(connects)
 expect(screen.getByRole('button',{name:'接続を確認してつなぐ'}).hasAttribute('disabled')).toBe(false)
 create.mockResolvedValueOnce({success:true,data:{id:'new-platform'}})
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'接続を確認してつなぐ'})))
 expect(create).toHaveBeenCalledTimes(2);expect(close).toHaveBeenCalledTimes(1)
})

const fillConnection=()=>{for(const [label,value] of [['広告アカウントID','fixture-account'],['ピクセルID','fixture-pixel'],['アクセストークン','fixture-only']])fireEvent.change(screen.getByLabelText(label==='ピクセルID'?/ピクセル(ID|コード)/:label),{target:{value}})}
it.each(['account','provider'])('keyなしの%s切替で前の通信中表示を解除し、古い完了を捨てる',async change=>{
 let resolve!:(v:unknown)=>void;create.mockReset().mockImplementationOnce(()=>new Promise(r=>{resolve=r})).mockResolvedValue({success:true,data:{id:'new'}})
 const locks=new Set<string>(),close=vi.fn(),saved=vi.fn(async()=>{})
 const dialog=(account:string,provider='meta')=><AdConnection accountId={account} provider={{key:provider,label:provider}} pendingWrites={locks} onClose={close} onSaved={saved}/>
 const v=render(dialog('a'));fillConnection();fireEvent.click(screen.getByRole('button',{name:'接続を確認してつなぐ'}))
 v.rerender(change==='account'?dialog('b'):dialog('a','tiktok'))
 expect(screen.getByRole('button',{name:'接続を確認してつなぐ'}).hasAttribute('disabled')).toBe(false)
 expect(locks.size).toBe(1);expect((screen.getByLabelText('広告アカウントID') as HTMLInputElement).value).toBe('')
 fillConnection();await act(async()=>resolve({success:true,data:{id:'old'}}));expect(close).not.toHaveBeenCalled();expect(saved).not.toHaveBeenCalled()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'接続を確認してつなぐ'})))
 expect(close).toHaveBeenCalledTimes(1);expect(create.mock.calls[1][0].lineAccountId).toBe(change==='account'?'b':'a')
 expect(create.mock.calls[1][0].name).toBe(change==='provider'?'tiktok':'meta')
})
it('作成の409では一覧を読み直し、作成済みを案内して既存接続で再試行する',async()=>{
 create.mockReset().mockRejectedValueOnce(new ApiError(409,'conflict'))
 const platform={id:'existing',name:'meta',config:{},secretKeys:[]}
 list.mockReset().mockResolvedValue({success:true,data:[platform]});update.mockReset().mockResolvedValue({success:true,data:platform})
 const saved=vi.fn(async()=>{}),close=vi.fn();render(<AdConnection accountId="a" provider={{key:'meta',label:'Meta'}} onClose={close} onSaved={saved}/>);fillConnection()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'接続を確認してつなぐ'})))
 expect(list).toHaveBeenCalledWith('a');expect(screen.getByText(/すでに作成されています/)).toBeTruthy();expect(saved).toHaveBeenCalledTimes(1);expect(close).not.toHaveBeenCalled()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'接続を確認してつなぐ'})))
 expect(create).toHaveBeenCalledTimes(1);expect(update).toHaveBeenCalledWith('existing',{config:{ad_account_id:'fixture-account',pixel_id:'fixture-pixel',access_token:'fixture-only'},isActive:false});expect(close).toHaveBeenCalledTimes(1)
})
