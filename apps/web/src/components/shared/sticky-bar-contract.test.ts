// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FolderEditorDialog from './folder-editor-dialog'

const SRC = path.join(__dirname, '..', '..')

function pages(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) pages(p, out)
    else if (e.name === 'page.tsx') out.push(p)
  }
  return out
}

function readWithParts(file: string, depth = 0, seen = new Set<string>()): string {
  if (depth > 8 || seen.has(file)) return ''
  seen.add(file)
  let source: string
  try {
    source = fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
  let combined = source
  for (const m of source.matchAll(/from '@\/(components|app|lib|v8)\/([^']+)'/g)) {
    const base = path.join(SRC, m[1], m[2])
    for (const ext of ['.tsx', '.ts', '/index.tsx']) {
      if (fs.existsSync(base + ext)) {
        combined += readWithParts(base + ext, depth + 1, seen)
        break
      }
    }
  }
  for (const m of source.matchAll(/from '(\.\/|\.\.\/)([^']+)'/g)) {
    const base = path.join(path.dirname(file), m[1], m[2])
    for (const ext of ['.tsx', '.ts']) {
      if (fs.existsSync(base + ext)) {
        combined += readWithParts(base + ext, depth + 1, seen)
        break
      }
    }
  }
  return combined
}

function isRedirectOnly(source: string): boolean {
  return /\b(permanentRedirect|redirect)\(/.test(source) && !/<form|onSubmit|保存/.test(source)
}

const EDIT_PAGES = pages(path.join(SRC, 'app'))
  .map((p) => ({
    p: path.relative(path.join(SRC, 'app'), p).split(path.sep).join('/'),
    s: readWithParts(p),
    own: fs.readFileSync(p, 'utf8'),
  }))
  .filter((f) => /\/(new|edit)\/page\.tsx$/.test(f.p))
  .filter((f) => !isRedirectOnly(f.own))

const NOT_YET: string[] = []
const NON_FORM_PAGES = new Set(['accounts/new/page.tsx', 'tags/folders/new/page.tsx'])
const uses = (s: string) => /StickyBar|CreatePage/.test(s)

afterEach(cleanup)

describe('下部追従バーの並びを部品で固定する', () => {
  it('作成・編集画面を読めている', () => {
    expect(EDIT_PAGES.length).toBeGreaterThanOrEqual(30)
  })

  it('帯を使っていない画面を増やさない', () => {
    const found = EDIT_PAGES.filter((f) => !NON_FORM_PAGES.has(f.p) && !uses(f.s)).map((f) => f.p).sort()
    expect(found, '作成・編集画面が自前で帯を書いている').toEqual([...NOT_YET].sort())
  })

  it('フォルダ作成ダイアログは名前入力から確定・キャンセル操作を呼べる', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(
      React.createElement(FolderEditorDialog, {
        open: true,
        title: 'フォルダを追加',
        name: '新しい分類',
        color: '#2f6fde',
        onNameChange: vi.fn(),
        onColorChange: vi.fn(),
        onConfirm,
        onCancel,
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /キャンセル/ }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    const submitBtn = screen.getAllByRole('button').find((b) => /作成|保存|追加/.test(b.textContent ?? ''))
    expect(submitBtn).toBeTruthy()
    fireEvent.click(submitBtn!)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
