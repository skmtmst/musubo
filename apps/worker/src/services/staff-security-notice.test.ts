import { describe, expect, it } from 'vitest';
import { securityEmailEnabled, staffAccessSnapshot } from './staff-security-notice.js';

describe('ログイン・権限変更のメール通知', () => {
  it('未設定・読めない値はオン、email:false だけオフ', () => {
    expect(securityEmailEnabled(null)).toBe(true);
    expect(securityEmailEnabled('{}')).toBe(true);
    expect(securityEmailEnabled('not json')).toBe(true);
    expect(securityEmailEnabled('{"security":{"email":true,"line":false}}')).toBe(true);
    expect(securityEmailEnabled('{"security":{"email":false,"line":true}}')).toBe(false);
  });

  it('役割・見せる範囲が同じなら同じ、変われば違う（名前や通知設定は数えない）', () => {
    const base = { role: 'staff', roleBundle: 'custom', permissionScope: { inbox: 'edit' }, accountScope: 'all', scopedLineAccountIds: [] };
    expect(staffAccessSnapshot({ ...base, name: '別名', notificationPreferences: {} } as typeof base))
      .toBe(staffAccessSnapshot(base));
    expect(staffAccessSnapshot({ ...base, role: 'admin' })).not.toBe(staffAccessSnapshot(base));
    expect(staffAccessSnapshot({ ...base, scopedLineAccountIds: ['a'] })).not.toBe(staffAccessSnapshot(base));
  });
});
