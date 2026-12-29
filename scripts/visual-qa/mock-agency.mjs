/** 代理店の画面の見本の返事。会社も人も、すべて作り物。 */
const VISUAL_AGENCY = {
  name: '見本パートナーズ', link: 'https://admin.example.com/register?a=4820917365', linkActive: true,
  rate: { percent: 20, base: 'basic', months: 12, tiers: [{ from: 5, percent: 25 }] }, now: { percent: 20, active: 1 }, upcoming: null,
  summary: { counting: 6400, next: { amount: 6400, payOn: '2026-10-31' }, paidTotal: 0, referrals: 1, active: 1 },
  months: [
    { month: '2026-10', status: 'counting', companies: 1, paidAmount: 32000, reward: 6400, payOn: '2026-12-31', lines: [{ companyName: '見本カフェ', paidAmount: 32000, reward: 6400 }] },
    { month: '2026-08', status: 'fixed', companies: 1, paidAmount: 32000, reward: 6400, payOn: '2026-10-31', lines: [{ companyName: '見本カフェ', paidAmount: 32000, reward: 6400 }] },
  ],
  referrals: [{ id: 'visual-referral-1', companyName: '見本カフェ', appliedAt: '2026-07-20T01:20:00.000Z', status: 'active', rewardUntil: '2027-07-31' }],
}

export function mockAgencyBody(pathname) {
  if (pathname === '/api/auth/agency-invite/check') return { success: true, data: { email: 'agency@example.com', name: '見本 太郎', needsPassword: true } }
  if (pathname === '/api/agency/me') return { success: true, data: { id: 'visual-agency-staff', name: '見本 太郎', totpEnabled: true, readOnly: true } }
  if (pathname === '/api/agency/home') return { success: true, data: VISUAL_AGENCY }
  if (pathname === '/api/ops/agency-reward-patterns') return { success: true, data: [{ id: 'visual-pattern-1', name: '基本', standard: true, ...VISUAL_AGENCY.rate, agencies: 1, updatedAt: '2026-10-01T01:20:00.000Z', updatedBy: '検証 太郎' }] }
  if (pathname === '/api/ops/agencies') return { success: true, data: { rows: [{ id: 'visual-agency-1', name: VISUAL_AGENCY.name, status: 'active', referrals: 1, counting: 6400, nextAmount: 6400, nextPayOn: '2026-10-31', createdAt: '2026-08-01T01:20:00.000Z', pattern: '基本', percent: 20 }], summary: { agencies: 1, referrals: 1, counting: 6400, nextAmount: 6400, nextPayOn: '2026-10-31' } } }
  if (/^\/api\/ops\/agencies\/[^/]+$/.test(pathname)) return { success: true, data: { ...VISUAL_AGENCY, id: 'visual-agency-1', status: 'active', contactName: '見本 太郎', email: 'agency@example.com', createdAt: '2026-08-01T01:20:00.000Z', pattern: { id: 'visual-pattern-1', name: '基本' } } }
  return null
}
