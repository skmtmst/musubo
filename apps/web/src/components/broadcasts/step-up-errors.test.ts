import { expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { saveErrorText as legacyCommonVariableFailure } from '@/app/contents/vars/change-impact'
import { saveErrorText as commonVariableFailure } from '@/v8/common-vars-edit/impact'
import { describeAutomationEditFailure } from '@/v8/automations/list-errors'
import { describeFriendAddFailure } from '@/v8/friend-add/failure'

for (const [label, message] of [
  ['共通情報（旧入口）', legacyCommonVariableFailure],
  ['共通情報', commonVariableFailure],
  ['自動ルール', describeAutomationEditFailure],
  ['友だち追加', (error: unknown) => describeFriendAddFailure(error, '流入経路', 'create').message],
] as const) {
  it(`${label} の本人確認要求をログイン切れと誤表示しない`, () => {
    const required = new ApiError(401, 'API error: 401', 'STEP_UP_REQUIRED')
    expect(message(required)).toContain('本人確認')
    expect(message(required)).not.toContain('ログイン')
    expect(message(new ApiError(401, 'API error: 401'))).toContain('ログイン')
  })
}
