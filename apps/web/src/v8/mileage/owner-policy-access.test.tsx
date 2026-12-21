// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { staffRoleApp } from '../../../../worker/src/test-utils/staff-role-app'
import { useStaffRole, isOwnerRole } from '@/lib/staff-role'
import MileageAdjustDialog from './adjust-dialog'

const fixture = vi.hoisted(() => ({role: 'owner' as 'owner' | 'admin', readOnly:false, policy:vi.fn()}))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return {...actual, api:{...actual.api, staff:{...actual.api.staff, me:async () => {
    const app = staffRoleApp({id:'me', name:'見本', role:fixture.role, tenantId:'tenant-a', readOnly:fixture.readOnly})
    return (await app.request('/api/staff/me', {}, {DB:{prepare:() => ({bind() {return this}, first:async () => ({id:'me', name:'見本', role:fixture.role, access_level:fixture.readOnly ? 'read_only' : 'full', account_scope:'all', permission_keys:'[]', tenant_id:'tenant-a'})})} as unknown as D1Database})).json()
  }}, mileage:{...actual.api.mileage, adjustmentPolicy:fixture.policy}}}
})
function PolicyDialog() {
  const role = useStaffRole()
  return <><output aria-label="本人の役割">{role}</output><MileageAdjustDialog open accountId="a" friendId="f" friendName="見本" friendRank={null} currentBalance={10}
    onCancel={() => {}} onCompleted={async () => {}} canConfigurePolicy={isOwnerRole(role)} /></>
}
beforeEach(() => { fixture.readOnly=false; fixture.policy.mockReset().mockResolvedValue({success:true,data:{configured:false}}) })
afterEach(cleanup)
it('本人APIのownerで承認境界の欄を出す', async () => {
  fixture.role='owner'
  render(<PolicyDialog />)
  expect(await screen.findByRole('region', {name:'高額調整の承認境界を設定'})).toBeTruthy()
})
it('本人APIのadminには承認境界の設定を出さない', async () => {
  fixture.role='admin'
  let finish!: (value: unknown) => void
  fixture.policy.mockImplementationOnce(() => new Promise(resolve => {finish=resolve}))
  render(<PolicyDialog />)
  await screen.findByText('admin', {selector:'output'})
  await waitFor(() => expect(fixture.policy).toHaveBeenCalled())
  await act(async () => { finish({success:true,data:{configured:false}}) })
  expect(screen.queryByRole('region', {name:'高額調整の承認境界を設定'})).toBeNull()
})

it('本当の役割がownerでも閲覧専用なら承認境界を設定できない', async () => {
  fixture.role='owner'; fixture.readOnly=true;
  render(<PolicyDialog />);
  await screen.findByText('viewer', {selector:'output'});
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByRole('region', {name:'高額調整の承認境界を設定'})).toBeNull();
});
