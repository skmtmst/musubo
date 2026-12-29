import { expect } from 'vitest'

/** 灰色で押せず、理由を吹き出しと読み上げで伝えるボタンか。並びを動かす文は下に置かない。 */
export function expectLocked(button: HTMLElement, reason: RegExp): void {
  expect(button.getAttribute('aria-disabled')).toBe('true')
  const notes = (button.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '')
  expect(notes.join('')).toMatch(reason)
  expect(button.parentElement!.querySelector('[role="status"]')).toBeNull()
}
