// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { syncAutoGrowTextareaHeight } from './salon-chart-tab'

it('高さを測り直しても親の送り位置を保持する', () => {
  const parent = document.createElement('div')
  const field = document.createElement('textarea')
  parent.append(field)
  document.body.append(parent)
  parent.scrollTop = 400
  Object.defineProperty(field, 'scrollHeight', { get: () => { parent.scrollTop = 0; return 180 } })
  Object.defineProperty(field, 'offsetHeight', { value: 100 })
  Object.defineProperty(field, 'clientHeight', { value: 90 })
  syncAutoGrowTextareaHeight(field)
  expect(parent.scrollTop).toBe(400)
  expect(field.style.height).toBe('190px')
  parent.remove()
})
