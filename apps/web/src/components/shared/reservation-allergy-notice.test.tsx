// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import ReservationAllergyNotice, { resolveRowAllergyNotice } from './reservation-allergy-notice'

afterEach(cleanup)
const long = '甲殻類全般（えび・かに・しゃこ）と、加熱していない卵。少量のだしは大丈夫だが、揚げ油の共用は避けてほしい。'
const notice = resolveRowAllergyNotice({ allergy_note: long })
const whole = notice.combinedValues.join('・')

it('表の列では長いアレルギーを1行の省略にし、全文を吹き出しに残す', () => {
  const { container } = render(<ReservationAllergyNotice notice={notice} variant="list" singleLine />)
  expect(container.querySelectorAll('[data-single-line]').length).toBeGreaterThan(0)
  expect(screen.getAllByTitle(whole).length).toBeGreaterThan(0)
  expect(container.textContent).toContain(whole)
})

it('予約の詳細では省略せず、全文をそのまま出す', () => {
  const { container } = render(<ReservationAllergyNotice notice={notice} variant="detail" />)
  expect(container.querySelector('[data-single-line]')).toBeNull()
  expect(container.textContent).toContain(`アレルギー：${whole}`)
})

it('1行の列でも、コースとの重なりと未回答の区別は省かない', () => {
  const overlap = resolveRowAllergyNotice({ allergies: [{ kind: 'option', value: 'えび' }], course_allergens_json: '["えび"]' })
  const view = render(<ReservationAllergyNotice notice={overlap} variant="list" singleLine />)
  expect(screen.getByText('コースと重なり')).toBeTruthy()
  view.rerender(<ReservationAllergyNotice notice={resolveRowAllergyNotice({})} variant="list" singleLine />)
  expect(screen.getByText('未回答')).toBeTruthy()
})
