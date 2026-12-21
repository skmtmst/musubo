// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DetailColumns, useDetailColumnsCollapsed } from './detail-columns'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function Description() {
  return <p>{useDetailColumnsCollapsed() ? '見本は畳まれています' : '見本は並んでいます'}</p>
}

test('型の開く口の実表示が変わると、本文へ畳み状態を知らせる', () => {
  let display = 'none'
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = original(element, pseudo)
    return element.querySelector('button[aria-controls]') ? new Proxy(style, {
      get(target, key) { return key === 'display' ? display : Reflect.get(target, key) },
    }) : style
  })
  render(<DetailColumns aside={<span>同じ見本</span>} asideLabel="プレビュー" expanded={false} onExpandedChange={() => {}}><Description /></DetailColumns>)
  expect(screen.getByText('見本は並んでいます')).toBeTruthy()
  display = 'block'
  act(() => { fireEvent(window, new Event('resize')) })
  expect(screen.getByText('見本は畳まれています')).toBeTruthy()
  display = 'none'
  act(() => { fireEvent(window, new Event('resize')) })
  expect(screen.getByText('見本は並んでいます')).toBeTruthy()
})

test.each(['aside','toggle'])('補助欄または開く口が後から現れても畳み状態を測る（%s）',kind=>{
 const view=render(<DetailColumns aside={kind==='aside'?null:<span>見本</span>} asideLabel="見本" showToggle={kind!=='toggle'} expanded={false} onExpandedChange={()=>{}}><Description/></DetailColumns>)
 expect(screen.getByText('見本は並んでいます')).toBeTruthy()
 view.rerender(<DetailColumns aside={<span>見本</span>} asideLabel="見本" showToggle expanded={false} onExpandedChange={()=>{}}><Description/></DetailColumns>)
 expect(screen.getByText('見本は畳まれています')).toBeTruthy()
})
