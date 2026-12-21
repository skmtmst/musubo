import { describe, expect, it } from 'vitest'
import { autoKey, randomKeyTail } from './field-model'

describe('統括のひな形の差し込みの名前を自動で付ける', () => {
  it('日本語だけなら f_ ＋英数字6文字', () => {
    expect(autoKey('ペットの名前', new Set(), 'abc123')).toBe('f_abc123')
  })
  it('英字に直せるならその英字、重なれば _2', () => {
    expect(autoKey('Pet Name', new Set(), 'abc123')).toBe('pet_name')
    expect(autoKey('Pet Name', new Set(['pet_name']), 'abc123')).toBe('pet_name_2')
  })
  it('サーバーが別の意味で使う英字を避ける', () => {
    expect(autoKey('name', new Set(), 'abc123')).toBe('name_2')
  })
  it('末尾は英小文字と数字の6文字', () => {
    expect(randomKeyTail()).toMatch(/^[a-z0-9]{6}$/)
  })
})
