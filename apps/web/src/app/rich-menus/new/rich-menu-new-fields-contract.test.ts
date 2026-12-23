// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import RichMenuCreateForm from '@/components/rich-menus/rich-menu-create-form'
import { freshRichMenuCreateValue } from '@/components/rich-menus/rich-menu-create-model'

const here = dirname(fileURLToPath(import.meta.url))
const form = readFileSync(join(here, '../../../v8/rich-menu-edit/compatibility-form.tsx'), 'utf8')

afterEach(() => {
  cleanup()
})

describe('リッチメニュー作成フォームの3欄配置', () => {
  it('3欄は狭い手書き列へ戻さず、実描画でもフォルダ選択と共通入力欄を備える', () => {
    expect(form).not.toContain('lg:col-span-1')
    expect(form).not.toContain('lg:col-span-3')
    const { container } = render(React.createElement(RichMenuCreateForm, {
      value: freshRichMenuCreateValue(),
      onChange: () => {},
      audienceSetup: true,
      folders: [{ id: 'f-1', name: '通常フォルダ', color: '#087a3e' }],
    } as never))
    expect(screen.getByText(/形と画像/)).toBeTruthy()
    expect(container.querySelector('.lg\\:col-span-1')).toBeNull()
    expect(container.querySelector('.lg\\:col-span-3')).toBeNull()
    expect(container.querySelectorAll('input').length).toBeGreaterThanOrEqual(1)
  })
})
