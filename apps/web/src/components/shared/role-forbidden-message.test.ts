import { afterEach, describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { BILLING_CHECKOUT_FORBIDDEN, BILLING_PORTAL_FORBIDDEN, billingFailureMessage } from '@/v8/hq/billing-failure'
import { PERMISSION_LOCK_REASON } from './permission-lock'
import {
  SELF_SCOPE_FORBIDDEN_MESSAGE,
  describeApiFailureForRole,
  forbiddenMessageForRole,
  loadFailureCopyForRole,
  loadFailureNoticeForRole,
  specificForbiddenDetail,
  withPermissionFailureForRole,
} from './role-forbidden-message'

afterEach(() => {
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

describe('役割と Worker 権限に応じた 403 文の出し分け', () => {
  it('store 権限の口は owner に確認案内、admin にオーナー依頼を出し、他の役割は従来のまま', () => {
    expect(forbiddenMessageForRole('owner', 'store')).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('admin', 'store')).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(forbiddenMessageForRole('staff', 'store')).toBe('この操作の権限がありません。オーナーか管理者に頼んでください。')
    expect(forbiddenMessageForRole('viewer', 'store')).toBe('この操作の権限がありません。オーナーか管理者に頼んでください。')
    expect(forbiddenMessageForRole(null, 'store')).toBe('この操作の権限がありません。オーナーか管理者に頼んでください。')
  })

  it('owner 専用の口は owner に確認案内、admin・staff・viewer にオーナー依頼を出す', () => {
    expect(forbiddenMessageForRole('owner', 'owner')).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('admin', 'owner')).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(forbiddenMessageForRole('staff', 'owner')).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(forbiddenMessageForRole('viewer', 'owner')).toBe('この操作の権限がありません。オーナーに頼んでください。')
  })

  it('hq 権限の口は owner と統括 admin に確認案内、店舗 admin・staff・viewer に統括の管理者依頼を出す', () => {
    expect(forbiddenMessageForRole('owner', 'hq')).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('admin', 'hq', { tenantWide: true })).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('admin', 'hq', { tenantWide: false })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    expect(forbiddenMessageForRole('staff', 'hq')).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    expect(forbiddenMessageForRole('viewer', 'hq')).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
  })

  it('対象範囲が限られた owner（accountScope=accounts）は hq で統括の管理者依頼を出し、全社 owner は確認案内にする', () => {
    const limitedOwner = { role: 'owner' as const, accountScope: 'accounts' as const, hqRole: null, readOnly: false, roleBundle: null }
    const tenantOwner = { role: 'owner' as const, accountScope: 'all' as const, hqRole: null, readOnly: false, roleBundle: null }

    expect(forbiddenMessageForRole('owner', 'hq', { identity: limitedOwner })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    expect(forbiddenMessageForRole('owner', 'hq', { identity: limitedOwner, tenantWide: true })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    expect(forbiddenMessageForRole('owner', 'store', { identity: limitedOwner })).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('owner', 'owner', { identity: limitedOwner })).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('owner', 'hq', { identity: tenantOwner })).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)

    rememberStaffIdentity({ id: 's-1', email: 'o@example.com', name: '店舗オーナー', ...limitedOwner } as never)
    expect(forbiddenMessageForRole('owner', 'hq')).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
  })

  it('統括の操作権限を持つ staff（hqRole=operator）は通常スタッフと区別し、閲覧専用や店舗限定では区別しない', () => {
    const hqOperator = { role: 'staff' as const, accountScope: 'all' as const, hqRole: 'operator' as const, readOnly: false, roleBundle: 'hq_operator' as const }
    const hqViewer = { role: 'staff' as const, accountScope: 'all' as const, hqRole: 'viewer' as const, readOnly: true, roleBundle: 'hq_viewer' as const }
    const scopedOperator = { role: 'staff' as const, accountScope: 'accounts' as const, hqRole: 'operator' as const, readOnly: false, roleBundle: 'custom' as const }

    expect(forbiddenMessageForRole('staff', 'store', { identity: hqOperator })).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(forbiddenMessageForRole('staff', 'owner', { identity: hqOperator })).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(forbiddenMessageForRole('staff', 'hq', { identity: hqOperator })).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(forbiddenMessageForRole('staff', 'hq', { identity: hqOperator, tenantWide: false })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')

    rememberStaffIdentity({ id: 's-2', email: 'op@example.com', name: '統括担当者', ...hqOperator } as never)
    expect(forbiddenMessageForRole('staff', 'store')).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(forbiddenMessageForRole('staff', 'hq')).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)

    expect(forbiddenMessageForRole('staff', 'store', { identity: hqViewer })).toBe('この操作の権限がありません。オーナーか管理者に頼んでください。')
    expect(forbiddenMessageForRole('staff', 'hq', { identity: hqViewer })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    expect(forbiddenMessageForRole('staff', 'store', { identity: scopedOperator })).toBe('この操作の権限がありません。オーナーか管理者に頼んでください。')
    expect(forbiddenMessageForRole('staff', 'hq', { identity: scopedOperator })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
  })

  it('代理ログイン（閲覧）中は役割や統括権限・対象範囲に関わらず代理ログインの案内を出し、書込代理中は代理先の権限とサーバー理由を使う', () => {
    const tenantOwner = { role: 'owner' as const, accountScope: 'all' as const, hqRole: null, readOnly: false, roleBundle: null }
    const limitedOwner = { role: 'owner' as const, accountScope: 'accounts' as const, hqRole: null, readOnly: false, roleBundle: null }
    const hqOperator = { role: 'staff' as const, accountScope: 'all' as const, hqRole: 'operator' as const, readOnly: false, roleBundle: 'hq_operator' as const }

    rememberSessionSnapshot({
      impersonation: { mode: 'read', tenantId: 't-1', tenantName: 'テスト統括', expiresAt: '2026-12-02T12:00:00Z' } as never,
      unfamiliarAt: null,
      stepUpMethod: 'none',
    })
    expect(forbiddenMessageForRole('owner', 'store', { identity: tenantOwner })).toBe(PERMISSION_LOCK_REASON.impersonation)
    expect(forbiddenMessageForRole('owner', 'hq', { identity: limitedOwner })).toBe(PERMISSION_LOCK_REASON.impersonation)
    expect(forbiddenMessageForRole('staff', 'hq', { identity: hqOperator })).toBe(PERMISSION_LOCK_REASON.impersonation)
    expect(forbiddenMessageForRole('owner', 'ops', { identity: tenantOwner })).toBe('この操作の権限がありません。運営に頼んでください。')

    rememberSessionSnapshot({
      impersonation: { mode: 'write', tenantId: 't-1', tenantName: 'テスト統括', expiresAt: '2026-12-02T12:00:00Z' } as never,
      unfamiliarAt: null,
      stepUpMethod: 'none',
    })
    expect(forbiddenMessageForRole('owner', 'hq', { identity: limitedOwner })).toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    expect(forbiddenMessageForRole('staff', 'store', { identity: hqOperator })).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(describeApiFailureForRole(new ApiError(403, '代理ログイン中は送れません', 'IMPERSONATION_SEND_BLOCKED'), '送信', 'owner', 'store', { identity: tenantOwner }))
      .toBe('代理ログイン中は送れません')
    expect(describeApiFailureForRole(new ApiError(403, 'API error: 403', 'IMPERSONATION_SEND_BLOCKED'), '送信', 'owner', 'store', { identity: tenantOwner }))
      .toBe(PERMISSION_LOCK_REASON.impersonationSend)
  })

  it('ops 専用の口は owner・admin でも運営依頼を保つ', () => {
    expect(forbiddenMessageForRole('owner', 'ops')).toBe('この操作の権限がありません。運営に頼んでください。')
    expect(forbiddenMessageForRole('admin', 'ops')).toBe('この操作の権限がありません。運営に頼んでください。')
    expect(forbiddenMessageForRole('staff', 'ops')).toBe('この操作の権限がありません。運営に頼んでください。')
  })

  it('403 でサーバーが操作ごとの code を返すときは優先し、403 以外は共通の分類・文言をそのまま返す', () => {
    const err403 = new ApiError(403, 'forbidden')
    const err403GenericCode = new ApiError(403, 'この操作は許可されていません', 'FORBIDDEN')
    const err403Specific = new ApiError(403, '契約先の利用が停止されています', 'TENANT_SUSPENDED')
    const err429 = new ApiError(429, 'too many', undefined, undefined, undefined, 30)
    const err500 = new ApiError(500, 'server error')

    expect(describeApiFailureForRole(err403, '保存', 'owner', 'store')).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(describeApiFailureForRole(err403GenericCode, '保存', 'owner', 'store')).toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(describeApiFailureForRole(err403Specific, '保存', 'owner', 'store')).toBe('契約先の利用が停止されています')
    expect(forbiddenMessageForRole('owner', 'store', { error: err403Specific })).toBe('契約先の利用が停止されています')
    expect(forbiddenMessageForRole('admin', 'hq', { error: new ApiError(403, 'API error: 403', 'TENANT_SUSPENDED') }))
      .toBe('契約先の利用が停止されています。運営にお問い合わせください。')
    expect(forbiddenMessageForRole('staff', 'store', { error: new ApiError(403, 'API error: 403', 'TENANT_SUSPENDED'), impersonation: { mode: 'read' } }))
      .toBe('契約先の利用が停止されています。運営にお問い合わせください。')
    expect(describeApiFailureForRole(err429, '保存', 'owner', 'store')).toContain('30秒')
    expect(describeApiFailureForRole(err500, '保存', 'owner', 'store')).toContain('保存に失敗しました')

    expect(withPermissionFailureForRole(err403, '代替文', 'admin', 'owner')).toBe('この操作の権限がありません。オーナーに頼んでください。')
    expect(withPermissionFailureForRole(err403Specific, '代替文', 'admin', 'owner')).toBe('契約先の利用が停止されています')
    expect(withPermissionFailureForRole(err500, '代替文', 'admin', 'owner')).toBe('代替文')

    expect(loadFailureCopyForRole(err403, '通知', 'owner', 'store')).toEqual({
      title: '通知を見る権限がありません',
      description: SELF_SCOPE_FORBIDDEN_MESSAGE,
      retryable: false,
    })
    expect(loadFailureNoticeForRole(err403, '統括のアカウント情報', 'owner', 'hq'))
      .toBe(`統括のアカウント情報を見る権限がありません。${SELF_SCOPE_FORBIDDEN_MESSAGE}`)
    expect(loadFailureNoticeForRole(err429, '通知', 'owner', 'store')).toContain('30秒')
  })

  it('billingFailureMessage は操作ごとの 403 案内（オーナーか管理者）とサーバーの code を優先し、権限と対象範囲に合わせて出し分ける', () => {
    const err403 = new ApiError(403, 'API error: 403')
    const err403Code = new ApiError(403, '契約先の利用が停止されています', 'TENANT_SUSPENDED')
    const limitedOwner = { role: 'owner' as const, accountScope: 'accounts' as const, hqRole: null, readOnly: false, roleBundle: null }
    const tenantOwner = { role: 'owner' as const, accountScope: 'all' as const, hqRole: null, readOnly: false, roleBundle: null }

    expect(BILLING_CHECKOUT_FORBIDDEN).toContain('オーナーか管理者')
    // サーバーが操作ごとの code を返したときは最優先（本文あり・403本文省略の両方）
    expect(billingFailureMessage(err403Code, '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'owner', tenantWide: true, scope: 'hq', identity: tenantOwner }))
      .toBe('契約先の利用が停止されています')
    expect(billingFailureMessage(new ApiError(403, 'API error: 403', 'TENANT_SUSPENDED'), '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'owner', tenantWide: true, scope: 'hq', identity: tenantOwner }))
      .toBe('契約先の利用が停止されています。運営にお問い合わせください。')
    // Worker(requireRole('owner','admin')) と同じ：統括管理者・全社オーナーは確認案内、一般スタッフは「オーナーか管理者」、店舗限定オーナーは統括管理者へ案内
    expect(billingFailureMessage(err403, '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'admin', tenantWide: true, scope: 'hq' }))
      .toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(billingFailureMessage(err403, '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'staff', tenantWide: false, scope: 'hq' }))
      .toBe(BILLING_CHECKOUT_FORBIDDEN)
    expect(billingFailureMessage(err403, '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'owner', tenantWide: true, scope: 'hq', identity: tenantOwner }))
      .toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(billingFailureMessage(err403, '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'owner', tenantWide: false, scope: 'hq', identity: limitedOwner }))
      .toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    // 支払い方法の管理：一般スタッフには操作ごとの文、統括管理者には確認案内、店舗限定オーナーには統括管理者依頼
    expect(billingFailureMessage(err403, '支払い方法の管理画面の表示', BILLING_PORTAL_FORBIDDEN, { role: 'staff', tenantWide: false, scope: 'hq' }))
      .toBe(BILLING_PORTAL_FORBIDDEN)
    expect(billingFailureMessage(err403, '支払い方法の管理画面の表示', BILLING_PORTAL_FORBIDDEN, { role: 'admin', tenantWide: true, scope: 'hq' }))
      .toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
    expect(billingFailureMessage(err403, '支払い方法の管理画面の表示', BILLING_PORTAL_FORBIDDEN, { role: 'owner', tenantWide: false, scope: 'hq', identity: limitedOwner }))
      .toBe('この操作の権限がありません。統括の管理者に頼んでください。')
    // 閲覧の代理ログイン中
    expect(billingFailureMessage(err403, '申込画面の表示', BILLING_CHECKOUT_FORBIDDEN, { role: 'owner', tenantWide: true, scope: 'hq', impersonation: { mode: 'read' } }))
      .toBe(PERMISSION_LOCK_REASON.impersonation)
  })

  it.each(['constructor', 'toString', '__proto__'])(
    '未登録の 403 code %s を継承プロパティと誤認せず役割ごとの案内文へ落とす',
    (code) => {
      const err = new ApiError(403, 'API error: 403', code)
      expect(specificForbiddenDetail(err)).toBe('')
      expect(forbiddenMessageForRole('admin', 'hq', { error: err }))
        .toBe('この操作の権限がありません。統括の管理者に頼んでください。')
      expect(describeApiFailureForRole(err, '保存', 'owner', 'store'))
        .toBe(SELF_SCOPE_FORBIDDEN_MESSAGE)
      expect(withPermissionFailureForRole(err, '代替文', 'admin', 'owner'))
        .toBe('この操作の権限がありません。オーナーに頼んでください。')
      expect(loadFailureNoticeForRole(err, '通知', 'owner', 'store'))
        .toBe(`通知を見る権限がありません。${SELF_SCOPE_FORBIDDEN_MESSAGE}`)
    },
  )
})

it('削除済み会社の理由を運用者に案内する', () => {
 expect(forbiddenMessageForRole('owner','hq',{error:new ApiError(403,'API error: 403','TENANT_DATA_PURGED')})).toBe('この会社のデータは削除済みです。運営にお問い合わせください。');
});
