'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Pause } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import ListState from '@/components/shared/list-state'
import SectionHeader from '@/components/shared/section-header'
import { DashboardColumns } from '@/components/templates/dashboard-page'
import { PageFrame } from '@/components/templates/page-frame'
import { formatDate, opsCall } from '@/components/ops/ops-ui'
import Notice from '@/components/shared/notice'
import { cancelPayout, loadAgency, recordPayout, renewAgencyLink, resendAgencyInvite, saveAgencyInfo, saveAgencyPattern, setAgencyStatus, type AgencyDetail, type RewardMonth, LinkRow, ReferralList, RewardMonths, RewardStats, baseWord, monthOnly, nextTier, percentWord, periodWord, rateWord } from '@/v8/agency/public/kit/index'
import styles from '@/v8/agency/agency.module.css'
import { AGENCY_STATUS } from './agencies'
import { AgencyInfoDialog, AgencyPatternDialog, PaidDialog, UnpaidDialog } from './agency-dialogs'
import { KeyValueRow as Row } from './key-value-row'
import { OpsHead } from './shell'
import kvs from './tenant-detail.module.css'
import TargetMissing from '@/components/shared/target-missing'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'

const MAIL_FAILED = '招待メールを送れませんでした。［招待を送り直す］を押してください。'

export default function OpsAgencyDetail() {
  const params = useSearchParams()
  const id = params.get('id') ?? ''
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(params.get('mail') === 'failed' ? { tone: 'danger', text: MAIL_FAILED } : params.get('added') ? { tone: 'success', text: '代理店を追加して、招待メールを送りました。登録リンクをコピーして、代理店に渡してください' } : null)
  const [busy, setBusy] = useState(false)
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const [agency, setAgency] = useState<AgencyDetail | null>(null)
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState<'info' | 'reward' | 'link' | 'stop' | 'resume' | null>(null)
  const [paying, setPaying] = useState<RewardMonth | null>(null)
  const [undoing, setUndoing] = useState<RewardMonth | null>(null)
  const load = useCallback(async () => {
    if (!id) return
    setFailed(false)
    try { setAgency(await loadAgency(id)) } catch { setFailed(true) }
  }, [id])
  useEffect(() => { void load() }, [load])

  /** 窓の中の保存。できなかった時は、窓が理由を出す。 */
  const saved = (work: Promise<unknown>, text: string) => work.then(async () => {
    setEditing(null); setPaying(null); setUndoing(null)
    setNotice({ tone: 'success', text })
    await load()
  })
  /** はい・いいえだけの操作。できなかった時は、画面の上に理由を出す。 */
  const act = async (work: Promise<unknown>, text: string) => {
    setBusy(true)
    const result = await opsCall(saved(work, text).then(() => ({ success: true as const })))
    if (!result.success) { setEditing(null); setNotice({ tone: 'danger', text: result.error }) }
    setBusy(false)
  }
  const saveInfo = async (info: { name: string; contactName: string; email: string }) => {
    const { mailSent } = await saveAgencyInfo(id, info)
    await saved(Promise.resolve(), mailSent ? '変更して、招待メールを送りました' : '変更しました')
    if (mailSent === false) setNotice({ tone: 'danger', text: MAIL_FAILED })
  }

  if (!id) return <PageFrame kind="detail" standalone><TargetMissing kind="unspecified" title="見る代理店が指定されていません" description="代理店の一覧から、見る代理店を選び直してください。" backHref="/ops/agencies" backLabel="代理店の一覧へ戻る" /></PageFrame>
  if (!agency) return <PageFrame kind="detail" standalone><OpsHead title="代理店" />
    {failed ? <ListState kind="error" title="代理店を表示できませんでした" onRetry={() => load()} /> : <ListState kind="loading" title="代理店を読み込んでいます" />}
  </PageFrame>

  const stopped = agency.status === 'stopped'
  const next = nextTier(agency.rate, agency.now.active)
  return <PageFrame kind="detail" standalone>
    <OpsHead title={agency.name} description={`${AGENCY_STATUS[agency.status].label}・${formatDate(agency.createdAt).replace(/-/g, '/')} から`} band={<RewardStats summary={agency.summary} />}
      actions={stopped ? <Button variant="primary" lockedReason={lock} onClick={() => setEditing('resume')}>再開する</Button> : <Button variant="danger-outline" lockedReason={lock} onClick={() => setEditing('stop')}>代理店を停止</Button>} />
    <div className={styles.stack}>
      {notice ? <Notice tone={notice.tone} message={notice.text} /> : null}
      <DashboardColumns layout="cards">{[
        <Card key="info" aria-label="代理店の情報" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
          <SectionHeader title="代理店の情報" actions={<Button size="compact" lockedReason={lock} onClick={() => setEditing('info')}>変更</Button>} />
          <dl className={kvs.kvs}>
            <Row k="担当者" v={agency.contactName} />
            <Row k="メール" v={agency.email} />
            <Row k="代理店の画面" v={agency.status === 'invited' ? <span className={kvs.fee}><span>招待中</span><Button size="compact" lockedReason={lock} disabled={busy} onClick={() => void act(resendAgencyInvite(id), '招待メールを送り直しました')}>招待を送り直す</Button></span> : 'ログインできます'} />
          </dl>
        </Card>,
        <Card key="reward" aria-label="報酬の条件" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
          <SectionHeader title="報酬の条件" actions={<Button size="compact" lockedReason={lock} onClick={() => setEditing('reward')}>{agency.pattern ? '代理店報酬を替える' : '代理店報酬を選ぶ'}</Button>} />
          <dl className={kvs.kvs}>
            <Row k="代理店報酬" v={agency.pattern?.name ?? 'まだ選んでいません'} />
            {agency.pattern ? <Row k="今月の割合" v={percentWord(agency.now.percent)} /> : null}
            {agency.rate.tiers.length ? <Row k="今月1日の紹介" v={next ? `${agency.now.active} 社（${next.from} 社から ${next.percent}%）` : `${agency.now.active} 社（いちばん上の割合です）`} /> : null}
            {agency.pattern ? <><Row k="対象の料金" v={baseWord(agency.rate)} /><Row k="続く期間" v={periodWord(agency.rate)} /></> : null}
          </dl>
          {agency.upcoming ? <p className={styles.next}>{`${monthOnly(agency.upcoming.month)}の入金から、「${agency.upcoming.name ?? ''}」（${rateWord(agency.upcoming)}）に変わります。`}</p> : null}
        </Card>,
      ]}</DashboardColumns>
      <Card aria-label="登録リンク" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
        <SectionHeader title="登録リンク" actions={stopped ? undefined : <Button size="compact" lockedReason={lock} onClick={() => setEditing('link')}>リンクを作り直す</Button>} />
        {stopped ? <p className={styles.note}>停止中のため、リンクは使えません。再開すると、同じリンクがまた使えます。</p>
          : <><LinkRow link={agency.link} /><p className={styles.note}>このリンクから申し込んだ契約先に、この代理店の名前が付きます。</p></>}
      </Card>
      <Card aria-label="月ごとの報酬" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
        <SectionHeader title="月ごとの報酬" />
        <RewardMonths months={agency.months} onPaid={setPaying} onUnpaid={setUndoing} paidLock={lock} />
      </Card>
      <Card aria-label="紹介した契約先" contentPadding="var(--polish-space-section)" layout="vertical" gap="normal">
        <SectionHeader title="紹介した契約先" />
        <ReferralList rows={agency.referrals} />
      </Card>
    </div>
    {editing === 'reward' ? <AgencyPatternDialog agencyName={agency.name} current={agency.pattern ? { id: agency.upcoming?.patternId ?? agency.pattern.id, rate: agency.rate } : null} onSave={(input) => saved(saveAgencyPattern(id, input), '代理店報酬を替えました')} onClose={() => setEditing(null)} /> : null}
    <ConfirmDialog open={editing === 'link'} title="リンクを作り直しますか？" description="いまのリンクは使えなくなります。これまでの紹介と報酬は変わりません。新しいリンクを代理店に渡してください。" confirmLabel="作り直す" busy={busy} onConfirm={() => void act(renewAgencyLink(id), '新しいリンクを作りました。代理店に渡してください')} onCancel={() => setEditing(null)} />
    {editing === 'info' ? <AgencyInfoDialog current={agency} onSave={saveInfo} onClose={() => setEditing(null)} /> : null}
    <ConfirmDialog open={editing === 'stop'} destructive title="代理店を停止しますか？" description="登録リンクが使えなくなり、新しい紹介は付きません。これまでの紹介の報酬は続き、代理店の画面も見られます。後から再開できます。" confirmLabel="停止する" confirmIcon={<Pause size={16} aria-hidden="true" />} busy={busy} onConfirm={() => void act(setAgencyStatus(id, 'stopped'), '停止しました')} onCancel={() => setEditing(null)} />
    <ConfirmDialog open={editing === 'resume'} title="代理店を再開しますか？" description="同じ登録リンクが、また使えるようになります。" confirmLabel="再開する" busy={busy} onConfirm={() => void act(setAgencyStatus(id, 'active'), '再開しました')} onCancel={() => setEditing(null)} />
    {undoing ? <UnpaidDialog agencyName={agency.name} month={undoing} onSave={(reason) => saved(cancelPayout(id, undoing.month, reason), '支払い済みを取り消しました')} onClose={() => setUndoing(null)} /> : null}
    {paying ? <PaidDialog agencyName={agency.name} month={paying} onSave={(paidOn) => saved(recordPayout(id, { month: paying.month, paidOn, amount: paying.reward }), '支払い済みにしました')} onClose={() => setPaying(null)} /> : null}
  </PageFrame>
}
