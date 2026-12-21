// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Steps } from '../templates/steps'

afterEach(cleanup)

describe('手順の進み表示は現役の共通Steps', () => {
  it('旧 StepRail / StepTrail の入口が残っていない', () => {
    expect(fs.existsSync(path.join(__dirname, 'step-rail.tsx')), 'step-rail.tsx が残っている').toBe(false)
    expect(fs.existsSync(path.join(__dirname, 'step-trail.tsx')), 'step-trail.tsx が残っている').toBe(false)
  })

  it('ラベル・番号・現在位置・要確認状態を共通Stepsで描画しSTEP表記を使わない', () => {
    const { container } = render(
      React.createElement(Steps, {
        label: '配信作成の進み',
        currentKey: 'message',
        steps: [
          { key: 'target', order: 1, label: '宛先', state: 'done', onSelect: () => {} },
          { key: 'message', order: 2, label: '内容', state: 'current' },
          { key: 'confirm', order: 3, label: '確認', state: 'attention', onSelect: () => {} },
        ],
      }),
    )

    const nav = screen.getByRole('navigation', { name: '配信作成の進み' })
    expect(nav).toBeTruthy()
    expect(nav.textContent).not.toContain('STEP ')
    expect(nav.textContent).toContain('2')
    expect(nav.textContent).toContain('内容')
    expect(container.querySelector('[aria-current="step"]')).not.toBeNull()
    expect(container.querySelector('[data-step-dot="attention"]')).not.toBeNull()
  })
})
