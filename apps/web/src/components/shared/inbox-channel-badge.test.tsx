// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { INSTAGRAM_BRAND_COLOR } from './brand-marks'
import InboxChannelBadge from './inbox-channel-badge'
import { contrastRatio, installSharedStyles } from './shared-style-test-support'
import StatusBadge, { type StatusBadgeTone } from './status-badge'
import badgeStyles from './status-badge.module.css'

let removeStyles: () => void
beforeAll(async () => {
  removeStyles = await installSharedStyles([['status-badge', badgeStyles]])
})
afterAll(() => removeStyles?.())
afterEach(cleanup)

function probeColor(cssColor: string) {
  const probe = document.createElement('span')
  probe.style.color = cssColor
  document.body.append(probe)
  const resolved = getComputedStyle(probe).color.trim().toLowerCase()
  probe.remove()
  return resolved
}

describe('受信経路の札の配色と読みやすさ', () => {
  it('LINEは緑、Instagramは公式ブランド色、メールは灰色の組で描き、文字と地の明暗差を保つ', () => {
    render(
      <>
        <InboxChannelBadge channel="line" />
        <InboxChannelBadge channel="instagram" />
        <InboxChannelBadge channel="email" />
      </>,
    )

    const line = screen.getByLabelText('受信経路：LINE')
    const instagram = screen.getByLabelText('受信経路：Instagram')
    const email = screen.getByLabelText('受信経路：メール')

    expect(line.getAttribute('data-tone')).toBe('success')
    expect(instagram.getAttribute('data-tone')).toBe('instagram')
    expect(email.getAttribute('data-tone')).toBe('neutral')
    expect(instagram.querySelector('svg[data-brand-mark="instagram"]')).toBeTruthy()

    expect(probeColor('var(--polish-status-instagram-dot)')).toBe(probeColor(INSTAGRAM_BRAND_COLOR))
    expect(probeColor('var(--color-brand-instagram)')).toBe(probeColor(INSTAGRAM_BRAND_COLOR))

    for (const [badge, expectedTone, forbiddenTone] of [
      [line, 'success', 'neutral'],
      [instagram, 'instagram', 'info'],
      [email, 'neutral', 'warning'],
    ] as const) {
      const style = getComputedStyle(badge)
      const { container: expectedRef, unmount: unmountExpected } = render(
        <StatusBadge tone={expectedTone}>見本</StatusBadge>,
      )
      const expectedStyle = getComputedStyle(expectedRef.firstElementChild!)
      expect(style.backgroundColor).toBe(expectedStyle.backgroundColor)
      expect(style.color).toBe(expectedStyle.color)
      unmountExpected()

      const { container: forbiddenRef, unmount: unmountForbidden } = render(
        <StatusBadge tone={forbiddenTone}>対照</StatusBadge>,
      )
      const forbiddenStyle = getComputedStyle(forbiddenRef.firstElementChild!)
      expect(style.backgroundColor).not.toBe(forbiddenStyle.backgroundColor)
      expect(style.color).not.toBe(forbiddenStyle.color)
      unmountForbidden()

      expect(contrastRatio(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('共通のStatusBadgeは全トーンで異なる地の色と読みやすい明暗差を持つ', () => {
    const tones: StatusBadgeTone[] = ['neutral', 'info', 'warning', 'caution', 'success', 'danger', 'instagram']
    const backgrounds = tones.map((tone) => {
      const { container } = render(<StatusBadge tone={tone}>{tone}</StatusBadge>)
      const style = getComputedStyle(container.firstElementChild!)
      expect(contrastRatio(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5)
      return style.backgroundColor
    })
    for (const background of backgrounds) {
      expect(background).not.toMatch(/^(rgb\(255, 255, 255\)|#fff(fff)?|white|transparent|)$/i)
    }
    expect(new Set(backgrounds).size).toBe(tones.length)
  })
})
