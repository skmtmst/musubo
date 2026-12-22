import { expect, it } from 'vitest'
import { ApiError } from '../transport/errors'
import { commonVarTestFailureMessage } from './common-var-test-failure'

it('共通情報が未解決の422だけを未送信の案内とする', () => {
  const message = 'テスト送信していません。「営業時間」の共通情報を確認してください。'
  expect(commonVarTestFailureMessage(new ApiError(422, message, 'COMMON_VAR_UNRESOLVED'))).toBe(message)
  for (const error of [new Error(message), new ApiError(500, message, 'COMMON_VAR_UNRESOLVED'), new ApiError(409, message, 'delivery_unconfirmed'), new ApiError(422, message, 'another_error')]) {
    expect(commonVarTestFailureMessage(error)).toBeNull()
  }
})
