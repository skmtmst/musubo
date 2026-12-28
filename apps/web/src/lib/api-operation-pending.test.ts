import { describe, expect, it } from 'vitest'
import { extractApiErrorData } from './api'

describe('extractApiErrorData (operation_pending)', () => {
  it('来店スタンプの処理中だけ操作IDを渡し、ほかの code や不正な形式は undefined のままにする', () => {
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 'op-1_A' }))).toEqual({ operationId: 'op-1_A' })
    expect(extractApiErrorData(JSON.stringify({ error: '重なっています', code: 'closure_overlap', operationId: 'op-1' }))).toBeUndefined()
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 'op 1;drop' }))).toBeUndefined()
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 12 }))).toBeUndefined()
    expect(extractApiErrorData(JSON.stringify({ error: '処理中です', code: 'operation_pending', operationId: 'op-1', data: { a: 1 } }))).toEqual({ a: 1 })
  })
})
