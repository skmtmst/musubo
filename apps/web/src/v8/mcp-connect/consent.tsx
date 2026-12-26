'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, X } from 'lucide-react'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import { EntityPickerField } from '@/components/shared/entity-picker'
import ListState from '@/components/shared/list-state'
import Select from '@/components/shared/select'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import { useAccount } from '@/contexts/account-context'
import { ApiError } from '@/lib/api'
import { ROLE_LABELS } from '@/lib/hq-members'
import { useStaffRole } from '@/lib/staff-role'
import { loginApi, MCP_STEP_UP, type ConnectRequest } from './login-api'
import { EXPIRY_OPTIONS } from './words'
import { useMcpPermissions } from './write-access'
import styles from './consent.module.css'

const CAN = ['musubo の画面に入力して、開くためのリンクを出す', '選ぶ欄のために、階・フォルダ・タグ・メニュー・スタッフの呼び名を知る']
const CANNOT = ['保存・公開・送信・削除', 'お客さまの名簿・電話・会話・予約を見る', 'スタッフの権限・鍵・お金の設定']

type Result = 'linked' | 'failed' | null

/** AI のアプリから来た人に、つなぐ前に「できること・できないこと・戻り先」を見せる。 */
export default function AiConnectConsent() {
  const router = useRouter()
  const { accounts, selectedAccountId, loading } = useAccount()
  const permissions = useMcpPermissions()
  const role = useStaffRole()
  const [search, setSearch] = useState('')
  const [request, setRequest] = useState<ConnectRequest | null>(null)
  const [result, setResult] = useState<Result>(null)
  const [accountId, setAccountId] = useState('')
  const [days, setDays] = useState('90')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)

  useEffect(() => {
    const query = window.location.search
    setSearch(query)
    void loginApi.request(query).then((res) => setRequest(res.data)).catch(() => setResult('failed'))
  }, [])
  useEffect(() => { setAccountId((current) => current || selectedAccountId || (accounts.length === 1 ? accounts[0].id : '')) }, [accounts, selectedAccountId])

  const app = request?.app ?? 'AI'
  const connect = async (stepUpToken?: string) => {
    if (!accountId) { setError('つなぐアカウントを選んでください。'); return }
    setBusy(true)
    setError('')
    try {
      const res = await loginApi.approve(accountId, search, Number(days), stepUpToken)
      setResult('linked')
      window.location.assign(res.data.redirectUrl)
    } catch (caught) {
      if (!stepUpToken && isStepUpRequired(caught)) setStepUp({ purpose: MCP_STEP_UP, action: `${app} とつなぐ`, retry: (token) => connect(token) })
      else if (caught instanceof ApiError && caught.status === 400) setResult('failed')
      else setError(describeApiFailure(caught, '接続'))
    } finally {
      setBusy(false)
    }
  }
  const back = () => { if (request) window.location.assign(request.denyUrl) }

  if (result === 'linked') {
    return <Shell><Dialog open title={`${app} とつながりました`} footerAlign="center" footer={<DialogActions><Button onClick={() => router.replace('/')}>閉じる</Button></DialogActions>} onCancel={() => router.replace('/')}>
      <p className={styles.text}>この画面を閉じて、{app} に戻ってください。「musubo で2名席を6つ作って」のように頼めます。</p>
    </Dialog></Shell>
  }
  if (result === 'failed') {
    return <Shell><Dialog open title="つなげませんでした" footerAlign="center" footer={<DialogActions><Button onClick={() => router.replace('/')}>閉じる</Button></DialogActions>} onCancel={() => router.replace('/')}>
      <p className={styles.text}>musubo は何も変わっていません。{app} に戻って、もう一度つなぎ直してください。</p>
    </Dialog></Shell>
  }
  if (!request || role === null || loading) return <Shell><ListState kind="loading" /></Shell>
  if (!permissions.create) {
    return <Shell><Dialog open title="オーナーだけがつなげます" footerAlign="center" footer={<DialogActions><Button onClick={back}>閉じる</Button></DialogActions>} onCancel={back}>
      <p className={styles.text}>いまは「{ROLE_LABELS[role as keyof typeof ROLE_LABELS] ?? 'スタッフ'}」でログインしています。オーナーにつないでもらうと、このお店のみんなが使えます。</p>
    </Dialog></Shell>
  }
  return (
    <Shell>
      <Dialog
        open
        title={`${app} を musubo につなぎますか？`}
        description="［つなぐ］のあと本人確認（確認コード）をします。"
        designWidth={620}
        footerAlign="center"
        cancelLabel="やめる"
        confirmLabel="つなぐ"
        busy={busy}
        error={error || undefined}
        onConfirm={() => void connect()}
        onCancel={() => { if (!busy) back() }}
      >
        <div className={styles.body}>
          <div className={styles.selects}>
            <EntityPickerField kind="line_account" label="つなぐアカウント" noun="アカウント" title="つなぐアカウントを選ぶ" value={accountId} items={accounts.map((account) => ({ id: account.id, name: `アカウント：${account.name}` }))} onChange={(id) => setAccountId(id ?? '')} />
            <Select size="full" aria-label="期限" value={days} options={EXPIRY_OPTIONS} onChange={setDays} />
          </div>
          <p className={styles.text}>つないだ後の戻り先：<strong>{request.host}</strong><br />名前に覚えがない時は、つながないでください。</p>
          <section className={styles.can} aria-label={`${app} ができること`}>
            <h3 className={styles.heading}>{app} ができること</h3>
            <ul className={styles.list}>{CAN.map((text) => <li key={text} className={styles.item}><Check size={16} aria-hidden="true" className={styles.mark} />{text}</li>)}</ul>
          </section>
          <section className={styles.cannot} aria-label={`${app} ができないこと`}>
            <h3 className={styles.heading}>{app} ができないこと</h3>
            <ul className={styles.list}>{CANNOT.map((text) => <li key={text} className={styles.item}><X size={16} aria-hidden="true" className={styles.mark} />{text}</li>)}</ul>
          </section>
        </div>
      </Dialog>
      {stepUp ? <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} /> : null}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className={styles.page} aria-label="AI とつなぐ">{children}</main>
}
