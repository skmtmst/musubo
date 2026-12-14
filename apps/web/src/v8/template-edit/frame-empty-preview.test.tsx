// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TemplateEditFrame } from './frame'
afterEach(cleanup)
it('プレビューも補助欄もないページでは、空のプレビューの入口と右欄を出さない', () => {
  const {container}=render(<TemplateEditFrame boardId="test" title="編集する" description="" side={null}><p>編集する中身</p></TemplateEditFrame>)
  expect(screen.getByText('編集する中身')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'プレビューを見る'})).toBeNull()
  expect(container.querySelector('[data-template-region="preview"]')).toBeNull()
})
it.each(['preview','side'] as const)('%sがある既定のページでは、右欄と窓のプレビューを保つ', kind => {
  const props=kind==='preview'?{preview:<p>見本の中身</p>,side:null}:{side:<p>見本の中身</p>}
  const {container}=render(<TemplateEditFrame boardId="test" title="編集する" description="" {...props}><p>編集する中身</p></TemplateEditFrame>)
  expect(container.querySelector('[data-template-region="preview"]')?.textContent).toContain('見本の中身')
  fireEvent.click(screen.getByRole('button',{name:'プレビューを見る'}))
  expect(screen.getByRole('dialog',{name:'LINEの見え方'}).textContent).toContain('見本の中身')
})
