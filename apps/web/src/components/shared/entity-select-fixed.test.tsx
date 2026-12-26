// @vitest-environment happy-dom
/*
 * 固定の項目を渡した欄は、候補を読み込み中・読めなかった時も知らせを出したまま固定の項目だけを選べ、
 * 読み終えていない候補（前のアカウントの残り）は並べない。読み終えたら全部を並べる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import EntitySelect from './entity-select'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
afterEach(cleanup)

const options = [{ value: '', label: '付けない' }, { value: 'tag-old', label: '前のアカウントのタグ' }]
const open = (status: 'loading' | 'ready' | 'error' | 'forbidden', fixed?: string[]) => {
  render(<EntitySelect aria-label="付けるタグ" noun="タグ" value="" onChange={() => {}} options={options} candidatesStatus={status} candidatesFixed={fixed} onRetryCandidates={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /^付けるタグ/ }))
  return screen.getAllByRole('dialog').at(-1)!
}

it.each(['loading', 'error', 'forbidden'] as const)('%s の時は、知らせを出したまま固定の項目だけを並べる', (status) => {
  const picker = open(status, [''])
  expect(within(picker).getByRole('radio', { name: '付けない' })).toBeTruthy()
  expect(within(picker).queryByRole('radio', { name: '前のアカウントのタグ' })).toBeNull()
  if (status === 'error') expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
})

it('読み終えたら、固定の項目と候補を両方並べる', () => {
  const picker = open('ready', [''])
  expect(within(picker).getByRole('radio', { name: '付けない' })).toBeTruthy()
  expect(within(picker).getByRole('radio', { name: '前のアカウントのタグ' })).toBeTruthy()
})

it('固定の項目を渡さない欄は、読めなかった時に一覧を知らせに替える', () => {
  const picker = open('error')
  expect(within(picker).queryByRole('radio')).toBeNull()
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
})

it('独立: 古い候補のフォルダ名も読み込み失敗時には並べない', () => {
  render(<EntitySelect aria-label="付けるタグ" noun="タグ" value="" onChange={() => {}} options={[options[0], { ...options[1], folderId: 'old-folder', folderName: '前の店のフォルダ' }]} candidatesStatus="error" candidatesFixed={['']} onRetryCandidates={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /^付けるタグ/ }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(within(picker).getByRole('radio', { name: '付けない' })).toBeTruthy()
  expect(picker.textContent).not.toContain('前の店のフォルダ')
})
