// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import Button from '@/components/shared/button'

const HERE = dirname(fileURLToPath(import.meta.url))

afterEach(() => {
  cleanup()
})

describe('テンプレート画面の共通Button利用', () => {
  it('テンプレート画面は中継部品を残さず、共通Buttonはdata-shared-buttonを出力する', () => {
    for (const path of ['../../v8/template-detail/detail.tsx', '../../v8/template-edit/asset.tsx', '../../v8/template-edit/rich.tsx']) {
      const source = readFileSync(join(HERE, path), 'utf8')
      expect(source).not.toContain('template-button')
    }
    const { container } = render(React.createElement(Button, null, '保存'))
    expect(container.querySelector('[data-shared-button]')).not.toBeNull()
  })
})
