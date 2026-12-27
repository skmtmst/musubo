'use client'

import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import { PageFrame } from '@/components/templates/page-frame'
import { OpsHead } from '@/v8/ops/public/shell/index'
import ReferralList from './referral-list'
import { useAgencyHome } from './use-agency-home'

export default function AgencyReferrals() {
  const { home, failed, load } = useAgencyHome()
  return <PageFrame kind="detail" standalone>
    <OpsHead title="紹介した契約先" description="登録リンクから申し込んだお店です。" />
    {failed ? <ListState kind="error" title="契約先を表示できませんでした" onRetry={() => load()} />
      : !home ? <ListState kind="loading" title="契約先を読み込んでいます" />
      : <Card aria-label="紹介した契約先" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal"><ReferralList rows={home.referrals} /></Card>}
  </PageFrame>
}
