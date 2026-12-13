import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LinePreviewMessage } from './line-preview'
import { PREVIEW_SAMPLE, fillPreviewSample, previewSampleNote } from './preview-sample'

describe('下見の差し込みは見本の値で出す', () => {
  it('新しい形と古い形のどちらも記号を残さない', () => {
    const { text, kinds } = fillPreviewSample('{{name}}さん、{名前}さん 明日{予約日時}から。{{field.plan}}')
    expect(text).not.toMatch(/[{}]/)
    expect(text).toContain(`${PREVIEW_SAMPLE.name}さん`)
    expect(text).toContain(PREVIEW_SAMPLE.dateTime)
    expect(previewSampleNote(kinds)).toBe('名前と日時は見本です')
  })

  it('JSON の波かっこや差し込みの無い文は変えない', () => {
    expect(fillPreviewSample('{"type":"text"}')).toEqual({ text: '{"type":"text"}', kinds: [] })
    expect(previewSampleNote([])).toBeNull()
  })

  it('LINEの吹き出しは置き換えた値と「見本です」を出す', () => {
    const html = renderToStaticMarkup(<LinePreviewMessage accountName="然" avatar="然" time="9:00">{'{{name}}さん、こんにちは'}</LinePreviewMessage>)
    expect(html).toContain(`${PREVIEW_SAMPLE.name}さん`)
    expect(html).not.toContain('{{name}}')
    expect(html).toContain('名前は見本です')
    const plain = renderToStaticMarkup(<LinePreviewMessage accountName="然" avatar="然" time="9:00">こんにちは</LinePreviewMessage>)
    expect(plain).not.toContain('data-preview-sample-note')
  })
})

it('下見の見本の名前に、番号付きではなく見本だと分かる自然な名前を使う（「見本 143さん」を使わない）', () => {
  expect(PREVIEW_SAMPLE.name).toBe('見本 花子')
  expect(PREVIEW_SAMPLE.name).not.toMatch(/\d/)
  const html = renderToStaticMarkup(<LinePreviewMessage accountName="然" avatar="然" time="9:00">{'{{name}}さん、こんにちは'}</LinePreviewMessage>)
  expect(html).toContain('見本 花子さん、こんにちは')
})


it('マイル通知の差し込みは見本の数値にし、JSONと未知の単一波かっこは保つ', () => {
  const text = 'ありがとうございます。{awardedMiles} マイルが付きました。現在の残高は {balance} マイルです。'
  expect(previewSampleNote(fillPreviewSample(text).kinds)).toBe('差し込んだ値は見本です')
  expect(fillPreviewSample(text).text).toBe('ありがとうございます。100 マイルが付きました。現在の残高は 1,250 マイルです。')
  expect(fillPreviewSample('{{awardedMiles}} / {{balance}}').text).toBe('100 / 1,250')
  expect(fillPreviewSample('{unknown} {"balance":100}').text).toBe('{unknown} {"balance":100}')
})
