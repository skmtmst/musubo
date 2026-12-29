// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Dialog from './dialog'
afterEach(() => { cleanup(); vi.useRealTimers() })
it.each([60,120,200,350])('手順変更後%smsの再押下を止め、600ms後は送れる', gap => {
 vi.useFakeTimers()
 const confirm=vi.fn(), base={open:true,title:'確認',confirmLabel:'確定',onConfirm:confirm,onCancel:vi.fn(),steps:<nav>手順</nav>}
 const view=render(<Dialog {...base} stepKey={1}/>)
 view.rerender(<Dialog {...base} stepKey={2}/>)
 const button=screen.getByRole('button',{name:'確定'})
 expect(document.activeElement).not.toBe(button)
 vi.advanceTimersByTime(gap)
 fireEvent.click(button);fireEvent.keyDown(button,{key:'Enter',repeat:true});fireEvent.click(button)
 expect(confirm).not.toHaveBeenCalled()
 vi.advanceTimersByTime(600-gap)
 fireEvent.click(button)
 expect(confirm).toHaveBeenCalledTimes(1)
})
it('手順のない窓には待ち時間を加えない',()=>{
 const confirm=vi.fn()
 render(<Dialog open title="確認" confirmLabel="確定" onConfirm={confirm} onCancel={()=>{}}/>)
 fireEvent.click(screen.getByRole('button',{name:'確定'}))
 expect(confirm).toHaveBeenCalledOnce()
})

it('再表示時は待ち時間を初期化する',()=>{
 vi.useFakeTimers()
 const confirm=vi.fn(),base={title:'確認',confirmLabel:'確定',onConfirm:confirm,onCancel:vi.fn(),steps:<nav>手順</nav>}
 const view=render(<Dialog {...base} open stepKey={1}/>)
 view.rerender(<Dialog {...base} open stepKey={2}/>)
 view.rerender(<Dialog {...base} open={false} stepKey={1}/>)
 view.rerender(<Dialog {...base} open stepKey={1}/>)
 fireEvent.click(screen.getByRole('button',{name:'確定'}))
 expect(confirm).toHaveBeenCalledOnce()
})
it('戻って進み直すと600msを計り直す',()=>{
 vi.useFakeTimers()
 const confirm=vi.fn(),base={open:true,title:'確認',confirmLabel:'確定',onConfirm:confirm,onCancel:vi.fn(),steps:<nav>手順</nav>}
 const view=render(<Dialog {...base} stepKey={1}/>)
 view.rerender(<Dialog {...base} stepKey={2}/>)
 vi.advanceTimersByTime(600)
 view.rerender(<Dialog {...base} stepKey={1}/>)
 view.rerender(<Dialog {...base} stepKey={2}/>)
 fireEvent.click(screen.getByRole('button',{name:'確定'}))
 expect(confirm).not.toHaveBeenCalled()
 vi.advanceTimersByTime(600)
 fireEvent.click(screen.getByRole('button',{name:'確定'}))
 expect(confirm).toHaveBeenCalledOnce()
})
it('手順が変わると戻る側へ焦点を移し、押し続けの Enter では閉じない',()=>{
 const cancel=vi.fn(),base={open:true,title:'確認',confirmLabel:'確定',cancelLabel:'戻る',onConfirm:vi.fn(),onCancel:cancel,steps:<nav>手順</nav>}
 const view=render(<Dialog {...base} stepKey={1}/>)
 view.rerender(<Dialog {...base} stepKey={2}/>)
 const back=screen.getByRole('button',{name:'戻る'})
 expect(document.activeElement).toBe(back)
 // 既定の動作を止めた時だけ false が返り、ブラウザはボタンを押したことにしない。
 expect(fireEvent.keyDown(back,{key:'Enter',repeat:true})).toBe(false)
 expect(fireEvent.keyDown(back,{key:'Enter'})).toBe(true)
 fireEvent.click(back)
 expect(cancel).toHaveBeenCalledOnce()
})
