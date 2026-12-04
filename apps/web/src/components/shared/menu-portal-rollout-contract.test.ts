// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import MenuPortal from './menu-portal'

const mileage = readFileSync(join(__dirname, '../../app/mileage/page.tsx'), 'utf8')

afterEach(cleanup)

describe('表の中のメニューは最上層に出す契約', () => {
  it('MenuPortalは親のoverflow枠の外（document.body直下）へメニューを描画する', () => {
    const anchor = document.createElement('button')
    const overflowBox = document.createElement('div')
    overflowBox.style.overflow = 'hidden'
    overflowBox.appendChild(anchor)
    document.body.appendChild(overflowBox)

    render(
      React.createElement(MenuPortal, {
        open: true,
        getAnchor: () => anchor,
        onClose: () => {},
      }, React.createElement('div', { 'data-testid': 'portal-menu' }, '公開版の中身を見る')),
    )

    const menu = screen.getByTestId('portal-menu')
    expect(overflowBox.contains(menu)).toBe(false)
    expect(document.body.contains(menu)).toBe(true)
    expect(mileage).not.toContain('absolute left-0 top-full')
    overflowBox.remove()
  })
})
