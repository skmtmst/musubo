'use client'

import { useCallback, useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import { DashboardColumns } from '@/components/templates/dashboard-page'
import ListState from '@/components/shared/list-state'
import SectionHeader from '@/components/shared/section-header'
import { PageFrame } from '@/components/templates/page-frame'
import { formatDate } from '@/components/ops/ops-ui'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'
import { OpsHead } from './shell'
import { saveStandardReward, baseWord, periodWord } from '@/v8/agency/public/kit/index'
import { DeliveryRateDialog } from './delivery-rate-dialog'
import { RewardDialog } from './agency-dialogs'
import { loadRates, saveDeliveryRate, type OpsRates } from './rates-api'
import styles from './tenant-detail.module.css'

export function percentText(percent: number | null | undefined): string {
  return percent == null ? '未設定' : percent === 0 ? '0%（無料）' : `${percent}%`
}

/** 運営が決める率。画面と計算は、いつもここの値を読む。 */
export default function OpsRates() {
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const [rates, setRates] = useState<OpsRates | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [editing, setEditing] = useState<'reward' | 'delivery' | null>(null)
  const load = useCallback(async () => {
    setError(null)
    try { setRates(await loadRates()) } catch (caught) { setError(caught) }
  }, [])
  useEffect(() => { void load() }, [load])

  return <PageFrame kind="detail" standalone>
    <OpsHead title="手数料・報酬の設定" description="ここで決めた率を、すべての契約先の計算に使います。変えても、もう終わった分は変わりません。" />
    {error ? <ListState kind="error" title="設定を表示できませんでした" onRetry={() => load()} />
      : !rates ? <ListState kind="loading" title="設定を読み込んでいます" />
      : <DashboardColumns layout="cards">{[
        <Card key="reward" aria-label="代理店の報酬" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
          <SectionHeader title="代理店の報酬" actions={<Button size="compact" lockedReason={lock} disabled={access === 'unknown'} onClick={() => setEditing('reward')}>変更</Button>} />
          <dl className={styles.kvs}>
            <Row k="標準の割合" v={percentText(rates.agencyReward.percent)} />
            <Row k="対象の料金" v={baseWord(rates.agencyReward)} />
            <Row k="続く期間" v={periodWord(rates.agencyReward)} />
            <Row k="別の条件の代理店" v={`${rates.agencyReward.customAgencies} 社`} />
            <Row k="最後に変えた日" v={changed(rates.agencyReward)} />
          </dl>
          {rates.agencyReward.percent == null ? <p className={styles.note}>決めるまで、報酬は計算しません。リンクは先に渡せます。</p> : null}
        </Card>,
        ...(rates.delivery ? [<Card key="delivery" aria-label="デリバリーの利用料" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
          <SectionHeader title="デリバリーの利用料" actions={<Button size="compact" lockedReason={lock} disabled={access === 'unknown'} onClick={() => setEditing('delivery')}>変更</Button>} />
          <dl className={styles.kvs}>
            <Row k="標準の割合" v={percentText(rates.delivery.percent)} />
            <Row k="対象の料金" v="商品の代金だけ" />
            <Row k="最後に変えた日" v={changed(rates.delivery)} />
          </dl>
          {rates.delivery.percent == null ? <p className={styles.note}>決めるまで、お店は LINE のデリバリーを始められません。</p> : null}
        </Card>] : []),
      ]}</DashboardColumns>}
    {editing === 'reward' && rates ? <RewardDialog current={rates.agencyReward} onSave={async (change) => { await saveStandardReward(change); setEditing(null); await load() }} onClose={() => setEditing(null)} /> : null}
    {editing === 'delivery' && rates?.delivery ? <DeliveryRateDialog percent={rates.delivery.percent} onSave={async (change) => { await saveDeliveryRate(change); setEditing(null); await load() }} onClose={() => setEditing(null)} /> : null}
  </PageFrame>
}

export function changed(value: { updatedAt: string | null; updatedBy: string | null }): string {
  return value.updatedAt ? `${formatDate(value.updatedAt)}　${value.updatedBy ?? ''}` : 'まだ変えていません'
}

export function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className={styles.kv}><dt>{k}</dt><dd>{v}</dd></div>
}
