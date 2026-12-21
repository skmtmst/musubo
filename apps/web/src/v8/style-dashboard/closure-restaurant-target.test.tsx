// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ClosureDialog } from './settings-panels'

afterEach(cleanup)

it('飲食店は「店全体」と「卓」だけを出し、卓は卓の一覧から選ぶ（12/21 健太の点検 3 番）', () => {
  render(<ClosureDialog open date="2026-12-22" targets={{ staff: [], seats: [{ id: 't1', name: 'A1' }, { id: 't2', name: 'カウンター1' }] }} seatNoun="卓" busy={false} onClose={() => {}} onSave={vi.fn()} />)
  expect(screen.queryByRole('button', { name: '担当者' })).toBeNull()
  expect(screen.getByRole('button', { name: '店全体' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '卓' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'A1' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'カウンター1' })).toBeTruthy()
})

it('飲食店で卓が無いときは店全体から始め、卓を選ぶと作り方を案内する', () => {
  render(<ClosureDialog open date="2026-12-22" targets={{ staff: [], seats: [] }} seatNoun="卓" busy={false} onClose={() => {}} onSave={vi.fn()} />)
  expect(screen.getByRole('button', { name: '店全体' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '卓' }))
  expect(screen.getByText('卓がまだありません。座席・卓管理で卓を作ると選べます。')).toBeTruthy()
})

it('飲食店以外は「店全体」と「担当者」のまま', () => {
  render(<ClosureDialog open date="2026-12-22" targets={{ staff: [{ id: 's1', name: '山田' }], seats: [] }} seatNoun="担当者" busy={false} onClose={() => {}} onSave={vi.fn()} />)
  expect(screen.getByRole('button', { name: '担当者' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '卓' })).toBeNull()
})
