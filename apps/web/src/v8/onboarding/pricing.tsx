'use client'

import Button from '@/components/shared/button'
import { FormLeaveGuard } from '@/components/shared/form-leave-guard'
import { useMemo, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import {
  DEFAULT_MUSUBO_PRICE_SCHEDULE,
  friendAllowanceForLineCount,
  musuboPrice,
  type MusuboPriceSchedule,
  type MusuboTrialPeriod,
} from '@line-crm/shared'
import { PageContent, PageFooter, PageFrame, PageHeading } from '@/components/templates/page-frame'
import { Steps } from '@/components/templates/steps'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import CheckCard from '@/components/shared/check-card'
import Card from '@/components/shared/card'
import StatusBadge from '@/components/shared/status-badge'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import { Field } from '@/components/shared/form-controls'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Select from '@/components/shared/select'
import { TextField } from '@/components/shared/text-field'
import styles from './pricing.module.css'

export interface OnboardingCondition {
  name: string
  trialPeriod: MusuboTrialPeriod
  lineBasicDiscountPercent: number
  schedule: MusuboPriceSchedule
}

export interface PricingSelection {
  lineCount: number
  friendCountExcludingBlocked: number | null
  googleBusinessCount: number
  instagramCount: number
  interval: 'month' | 'year'
}

interface Props {
  condition?: OnboardingCondition
  initialSelection?: PricingSelection
  onContinue: (selection: PricingSelection) => Promise<void>
  onContact: (selection: PricingSelection) => Promise<void>
  onSaveAndClose?: (selection: PricingSelection) => void
}

const DEFAULT_CONDITION: OnboardingCondition = {
  name: '通常条件',
  trialPeriod: { unit: 'days', value: 30 },
  lineBasicDiscountPercent: 0,
  schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE,
}

const yen = (amount: number) => '¥' + new Intl.NumberFormat('ja-JP').format(amount)
const trialLabel = (period: MusuboTrialPeriod) => period.value + (period.unit === 'months' ? 'か月' : '日')
const countOptions = Array.from({ length: 10 }, (_, index) => index + 1)
const linkedCountOptions = Array.from({ length: 11 }, (_, index) => index)

function PlannedCountSelect({ label, id, value, onChange, linked = false, otherLinkedCount = 1, linkedSlotYen = 3300 }: {
  label: string
  id: string
  value: number
  onChange: (value: number) => void
  linked?: boolean
  otherLinkedCount?: number
  linkedSlotYen?: number
}) {
  const otherService = id === 'google-count' ? 'Instagram' : 'Googleビジネス'
  const priceHint = (count: number) => {
    if (otherLinkedCount > 10) return '個別見積もり'
    const slots = Math.max(count, otherLinkedCount) - 1
    return slots > 0 ? `+${yen(slots * linkedSlotYen)}／月` : '追加料金なし'
  }
  return <Field label={label} htmlFor={id} optional={false}>
    <Select aria-label={label} id={id} className={styles.plannedSelect} size="full" value={String(value)} menuPlacement="down"
      menuHeading={linked ? `${otherService}${otherLinkedCount}個を選んだ場合の追加料金` : undefined}
      onChange={(next) => onChange(Number(next))}
      options={[...(linked ? linkedCountOptions : countOptions).map((count) => ({ value: String(count), label: `${count}個`,
        trailing: linked ? priceHint(count) : undefined })),
        { value: '11', label: '11個以上', trailing: 'お問い合わせへ' }]} />
  </Field>
}

export default function OnboardingPricing({ condition = DEFAULT_CONDITION, initialSelection, onContinue, onContact, onSaveAndClose }: Props) {
  usePageTitle('料金を確かめる')
  usePageCrumbs(null)
  const [lineCount, setLineCount] = useState(initialSelection?.lineCount ?? 1)
  const [friendCountText, setFriendCountText] = useState(initialSelection?.friendCountExcludingBlocked?.toString() ?? '')
  const [googleBusinessCount, setGoogleBusinessCount] = useState(initialSelection?.googleBusinessCount ?? 1)
  const [instagramCount, setInstagramCount] = useState(initialSelection?.instagramCount ?? 1)
  const [interval, setInterval] = useState<'month' | 'year'>(initialSelection?.interval ?? 'month')
  const [consent, setConsent] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [countsOpen, setCountsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attempted, setAttempted] = useState(false)
  const initialSelectionRef = useRef({
    lineCount: initialSelection?.lineCount ?? 1,
    friendCountText: initialSelection?.friendCountExcludingBlocked?.toString() ?? '',
    googleBusinessCount: initialSelection?.googleBusinessCount ?? 1,
    instagramCount: initialSelection?.instagramCount ?? 1,
    interval: initialSelection?.interval ?? 'month',
  })
  const [submitted, setSubmitted] = useState(false)
  const dirty = !submitted && (
    lineCount !== initialSelectionRef.current.lineCount
    || friendCountText.replaceAll(',', '') !== initialSelectionRef.current.friendCountText.replaceAll(',', '')
    || googleBusinessCount !== initialSelectionRef.current.googleBusinessCount
    || instagramCount !== initialSelectionRef.current.instagramCount
    || interval !== initialSelectionRef.current.interval
    || consent
  )

  const friendCount = Number(friendCountText.replaceAll(',', ''))
  const quoteRequired = lineCount > 10 || (lineCount === 1 && (googleBusinessCount > 10 || instagramCount > 10))
  const friendCountValid = (quoteRequired && friendCountText === '') || (/^\d{1,9}$/.test(friendCountText.replaceAll(',', '')) && Number.isSafeInteger(friendCount))
  const selection: PricingSelection = {
    lineCount,
    friendCountExcludingBlocked: friendCountText === '' ? null : friendCountValid ? friendCount : null,
    googleBusinessCount,
    instagramCount,
    interval,
  }
  const price = useMemo(() => {
    if (quoteRequired || !friendCountValid) return null
    return musuboPrice({
      lineCount,
      friendCountExcludingBlocked: friendCount,
      linkedAccountsByLine: Array.from({ length: lineCount }, () => ({
        googleBusiness: lineCount === 1 ? googleBusinessCount : 1,
        instagram: lineCount === 1 ? instagramCount : 1,
      })),
      interval,
      lineBasicDiscountPercent: condition.lineBasicDiscountPercent,
      schedule: condition.schedule,
    })
  }, [condition, friendCount, friendCountValid, googleBusinessCount, instagramCount, interval, lineCount, quoteRequired])
  const firstLinePrice = useMemo(() => musuboPrice({
    lineCount: 1,
    friendCountExcludingBlocked: 0,
    linkedAccountsByLine: [{ googleBusiness: 1, instagram: 1 }],
    interval,
    lineBasicDiscountPercent: condition.lineBasicDiscountPercent,
    schedule: condition.schedule,
  }), [condition, interval])

  const advance = async () => {
    if (busy) return
    setAttempted(true)
    if (!friendCountValid || (!quoteRequired && !consent)) {
      setError('保存できません。' + (!friendCountValid ? '友だちの人数を入力してください。' : '料金への同意を確認してください。'))
      document.getElementById(!friendCountValid ? 'friend-count' : 'pricing-consent')?.focus()
      return
    }
    setBusy(true)
    setError('')
    try {
      setSubmitted(true)
      if (quoteRequired) await onContact(selection)
      else await onContinue(selection)
    } catch {
      setSubmitted(false)
      setError('手続きを開始できませんでした。入力内容を確認して、もう一度お試しください。')
    } finally {
      setBusy(false)
    }
  }

  const allowance = lineCount <= 10 ? friendAllowanceForLineCount(lineCount, condition.schedule) : 0
  const nextFriendBlock = allowance + 1
  const exampleEnd = allowance + condition.schedule.extraFriendBlockSize
  const secondFriendBlock = exampleEnd + 1
  const secondExampleEnd = exampleEnd + condition.schedule.extraFriendBlockSize
  const formatCount = (count: number) => new Intl.NumberFormat('ja-JP').format(count)
  const countsExpanded = countsOpen
  const blocked = !friendCountValid ? '友だちの人数を入力してください'
    : !quoteRequired && !consent ? '料金に同意すると進めます' : null
  return <PageFrame kind="wizard" hasFooter>
    <FormLeaveGuard dirty={dirty} busy={busy} />
    <PageHeading title={quoteRequired ? 'ご利用予定を確認' : '料金を確かめる'}
      steps={<Steps label="利用開始の手順" steps={(quoteRequired ? ['料金', 'お問い合わせ', '料金をご案内']
      : ['料金', 'カード登録', '事前確認', 'LINE接続', '使い方', '完了']).map((label, index) => ({
        key: String(index), label, state: index === 0 ? 'current' : 'todo',
      }))} />} />
    <div data-template-region="body" className={styles.pricingBody}>
    <PageContent>
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div className={styles.columns} data-design-node={countsExpanded ? 'hOVhE' : interval === 'year' ? 's7pv1T' : 'DL1hk'}>
        <div className={styles.pricingStack}>
          <Card as="section" layout="vertical" contentPadding="var(--space-24)" gap="normal">
            <p className={styles.questionNumber}>質問 1</p>
            <h2 className={styles.pricingHeading}>いまの友だちは何人ですか？（ブロックを除く）</h2>
            <Field label="友だちの人数" htmlFor="friend-count" optional={false} note="おおよその人数で構いません。"
              error={(attempted || friendCountText !== '') && !friendCountValid ? '友だち数は0以上の整数で入力してください。' : undefined}>
              <span className={styles.numberField}><TextField id="friend-count" type="text" inputMode="numeric" value={friendCountText}
                style={{ height: 'var(--mp-px-44)', paddingRight: 'var(--mp-px-48)' }}
                placeholder="例：2,800" aria-invalid={(attempted || friendCountText !== '') && !friendCountValid}
                onBlur={() => { if (friendCountValid && friendCountText !== '') setFriendCountText(formatCount(friendCount)) }}
                onChange={event => setFriendCountText(event.target.value.replaceAll(',', ''))} /><span aria-hidden="true">人</span></span>
            </Field>
          </Card>
          <Card as="section" layout="vertical" contentPadding="var(--space-24)" gap="normal">
            <p className={styles.questionNumber}>質問 2</p>
            <h2 className={styles.pricingHeading}>お支払いは、月払いと年払いのどちらにしますか？</h2>
            <RadioCardGroup className={styles.planGrid} legend="お支払いプラン">
              <RadioCard name="billing-interval" value="month" checked={interval === 'month'}
                onChange={() => setInterval('month')} title="月払い" height="fit" />
              <div className={styles.intervalChoice}>
                <RadioCard name="billing-interval" value="year" checked={interval === 'year'}
                  onChange={() => setInterval('year')} title="年払い" height="fit" />
                <StatusBadge className={styles.intervalBadge} tone="success" aria-label="年払いでLINE基本料金10%OFF" dot={false}>10%OFF</StatusBadge>
              </div>
            </RadioCardGroup>
          </Card>
          <Card as="section" layout="vertical" contentPadding="var(--space-16) var(--space-24)" gap="normal">
            <div className={styles.countHeader}>
              <h2 className={styles.pricingHeading}>つなぐ数</h2>
              <div className={styles.countBadges}>
                <StatusBadge dot={false}>LINE {lineCount > 10 ? '11個以上' : `${lineCount}個`}</StatusBadge>
                {lineCount === 1 ? <>
                  <StatusBadge dot={false}>Googleビジネス {googleBusinessCount > 10 ? '11個以上' : `${googleBusinessCount}個`}</StatusBadge>
                  <StatusBadge dot={false}>Instagram {instagramCount > 10 ? '11個以上' : `${instagramCount}個`}</StatusBadge>
                </> : null}
              </div>
              <Button type="button" aria-expanded={countsExpanded} aria-controls="planned-line-counts"
                onClick={() => setCountsOpen(open => !open)}>{countsExpanded ? '閉じる' : '変更する'}</Button>
            </div>
            <div id="planned-line-counts" hidden={!countsExpanded}>
              <div className={styles.inputGrid}>
                <PlannedCountSelect label="LINE公式アカウント" id="line-count" value={lineCount} onChange={count => {
                  setLineCount(count)
                  if (count > 1) { setGoogleBusinessCount(1); setInstagramCount(1) }
                }} />
                {lineCount === 1 ? <>
                  <PlannedCountSelect linked label="Googleビジネス" id="google-count" value={googleBusinessCount}
                    onChange={setGoogleBusinessCount} otherLinkedCount={instagramCount} linkedSlotYen={condition.schedule.linkedAccountSlotYen} />
                  <PlannedCountSelect linked label="Instagram" id="instagram-count" value={instagramCount}
                    onChange={setInstagramCount} otherLinkedCount={googleBusinessCount} linkedSlotYen={condition.schedule.linkedAccountSlotYen} />
                </> : null}
              </div>
              <p className={styles.smallNote}>11個以上のときは、個別にご案内します。</p>
            </div>
          </Card>
          <div className={quoteRequired ? undefined : styles.pricingConsent}>
            {!quoteRequired && <CheckCard id="pricing-consent" invalid={attempted && !consent} className={styles.consentCard} size="row" checked={consent} onChange={setConsent}
              title="料金と、無料期間のあとのカード請求に同意します" />}
            <Button type="button" className={styles.conditionAction} variant="text" textTone="accent" onClick={() => setDetailsOpen(true)}>
              {quoteRequired ? '標準料金のしくみを見る' : '料金の条件を見る'}
            </Button>
          </div>
        </div>
        <Card as="section" layout="vertical" padding="default" gap="normal" aria-labelledby="cost-heading">
          {quoteRequired ? <QuoteRequired /> : <>
            <h2 id="cost-heading" className={styles.pricingHeading}>お支払い</h2>
            <div className={styles.today}><span>今日のお支払い</span><strong>¥0</strong>
              <p className={styles.smallNote}>最初のLINEをつないだ日から{trialLabel(condition.trialPeriod)}間は無料です。</p>
            </div>
            <div aria-live="polite">
              <div className={styles.amountRow}>
                <span>無料期間のあと</span>
                {lineCount > 1 ? <span>予定の{lineCount}個すべて有効にした場合</span> : null}
                <strong>{price ? interval === 'year' ? `年 ${yen(price.annualLineChargeYen)}` : `月 ${yen(price.monthlyTotalYen)}` : '—'}</strong>
                {price && interval === 'year' ? <span>オプション料金　月 {yen(price.optionsMonthlyYen)}</span> : null}
              </div>
              {price ? <>
                {lineCount > 1 ? <div className={styles.amountRow}>
                  <span>1個を有効にした場合</span>
                  <strong>{interval === 'year' ? `年 ${yen(firstLinePrice.annualLineChargeYen)}` : `月 ${yen(firstLinePrice.lineBasicMonthlyYen)}`}</strong>
                </div> : null}
                <dl className={styles.breakdown}>
                  <div><dt>LINEの基本料金（{lineCount}個{interval === 'year' ? '・年額' : ''}）</dt><dd>{yen(interval === 'year' ? price.annualLineChargeYen : price.lineBasicMonthlyYen)}</dd></div>
                  {price.headquartersMonthlyYen > 0 ? <div><dt>統括の料金</dt><dd>{yen(price.headquartersMonthlyYen)}{interval === 'year' ? '／月' : ''}</dd></div> : null}
                  <div><dt>友だち {formatCount(friendCount)}人</dt><dd>{yen(price.friendOverageMonthlyYen)}{interval === 'year' ? '／月' : ''}</dd></div>
                  <div><dt>Googleビジネス・Instagram</dt><dd>{yen(price.linkedAccountSlotsMonthlyYen)}{interval === 'year' ? '／月' : ''}</dd></div>
                </dl>
              </> : <p className={styles.secondary}>友だちの人数を入れると料金を表示します。</p>}
            </div>
          </>}
        </Card>
      </div>
    </PageContent>
    </div>
      <PageFooter className={styles.pricingFooter} shadowInset status={blocked} leadAction={onSaveAndClose ? <Button type="button" disabled={busy}
        onClick={() => { try { setSubmitted(true); onSaveAndClose(selection) } catch { setSubmitted(false); setError('下書きを保存できませんでした。もう一度お試しください。') } }}>保存して閉じる</Button> : undefined}
        actions={<Button type="button" variant="primary" busy={busy} busyLabel="処理中…" disabled={busy}
          onClick={() => void advance()}>{quoteRequired ? 'お問い合わせフォームへ' : 'カード登録へ進む'}<ArrowRight size={16} aria-hidden="true" /></Button>} />
      <Dialog open={detailsOpen} title="料金の詳しい条件" size="large"
        description="接続したLINE公式アカウントの数に応じて料金が決まります。"
        onCancel={() => setDetailsOpen(false)}
        footer={<DialogActions><Button type="button" variant="primary" onClick={() => setDetailsOpen(false)}>料金確認に戻る</Button></DialogActions>}>
          <div className={styles.detailBlock}>
            <h3>LINE公式アカウントの基本料金（税込）</h3>
            <dl><div><dt>1個目</dt><dd>{yen(condition.schedule.firstLineYen)} / 月</dd></div>
              <div><dt>2〜5個目</dt><dd>各 {yen(condition.schedule.secondToFifthLineYen)} / 月</dd></div>
              <div><dt>6〜10個目</dt><dd>各 {yen(condition.schedule.sixthToTenthLineYen)} / 月</dd></div></dl>
            <p>2個以上を管理する場合、統括料金{yen(condition.schedule.headquartersYen)}／月（税込）が加わります。</p>
          </div>
          <div className={styles.detailBlock}>
            <h3>利用量による追加料金</h3>
            <p>友だち数の基準：1個 3,000人／2〜5個 15,000人／6〜10個 50,000人</p>
            <p>基準を超えた人数を10,000人単位で切り上げ、1枠ごとに{yen(condition.schedule.extraFriendBlockYen)}／月（税込）です。</p>
            <p>友だち数はLINE公式APIの累計追加数からブロック数を引いて計算します。退会したユーザーは累計追加数に残るため、現在メッセージを届けられる人数と異なる場合があります。</p>
            {lineCount > 10
              ? <div className={styles.explainer}>LINEが11個以上の場合の友だち数の基準と超過料金は、個別のお見積もりでご案内します。</div>
              : <div className={styles.explainer}>例｜LINE {lineCount}個の場合、{formatCount(allowance)}人までは追加料金なし。<br />
                {formatCount(nextFriendBlock)}〜{formatCount(exampleEnd)}人 → 1枠分 +{yen(condition.schedule.extraFriendBlockYen)}／月<br />
                {formatCount(secondFriendBlock)}〜{formatCount(secondExampleEnd)}人 → 2枠分 +{yen(condition.schedule.extraFriendBlockYen * 2)}／月</div>}
            <p>各LINEでGoogleマイビジネスとInstagramはそれぞれ1個まで基本料金内です。多いほうの2個目から追加料金を数えます。複数LINEの追加連携枠は、それぞれの連携前に料金を確認します。</p>
          </div>
          <p className="text-body">年払いはLINE基本料金のみ10%割引。友だち超過・追加連携枠は毎月別請求です。</p>
          <p className="text-body">無料体験は最初のLINE有効化日から{trialLabel(condition.trialPeriod)}。有効化前はクレジットカード登録済みでも請求しません。</p>
      </Dialog>
  </PageFrame>
}

function QuoteRequired() {
  return <div className={styles.quoteRequired}>
    <span className={styles.quoteBadge}>個別見積もり</span>
    <h2 id="cost-heading">料金は個別にご案内します</h2>
    <p className="text-body">連携数と使い方を確認し、御社に合う料金と利用開始の手順をお伝えします。</p>
    <div className={styles.quoteDivider} />
    <h3>お問い合わせ後の流れ</h3>
    <Steps label="お問い合わせ後の流れ" layout="guidance" steps={[
      { key: 'contact', label: 'お問い合わせ内容を送信', description: '予定数とご利用方法を共有', state: 'todo' },
      { key: 'quote', label: '担当者から料金をご案内', description: 'ご利用条件と開始手順を確認', state: 'todo' },
      { key: 'start', label: 'ご同意後、利用開始の準備へ', description: 'クレジットカード登録後にLINEを接続', state: 'todo' },
    ]} />
    <div className={styles.quoteNotice}>この画面で料金や請求は確定しません。<br />クレジットカード情報の入力もまだ不要です。</div>
  </div>
}
