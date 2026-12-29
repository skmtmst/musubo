'use client'

/*
 * ★V8 デリバリー受注・注文の詳細（窓 `hjdqV`）とキャンセルの確認（窓 `dgeTy`）。
 *
 * 画面は受け取った内容を出すだけにする。送信は親（delivery.tsx）が持つ。
 * 急ぎ度の判定はWorker側だけで行い、ここには結果と理由の文しか来ない（内部の仕組みの名称は出さない）。
 * 窓の頭は絵のとおり「注文の詳細」で固定し、注文番号は中の段へ置く
 * （番号を頭に入れると長さで頭が崩れるため）。
 * キャンセルは取り消せないので、別の窓で理由を選んでから送る。自由文は扱わず符号だけを送る。
 * キャンセルの窓の頭は絵のとおり白地で、題の左に赤い丸の注意三角を置く（桃色の帯で囲まない）。
 */

import { AlertTriangle, Ban, Check, ClipboardCheck, X } from 'lucide-react'
import { knownValue } from '@/lib/known-value'
import Button from '@/components/shared/button'
import { lockReason } from '@/components/shared/permission-lock'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import ListState from '@/components/shared/list-state'
import Notice, { type NoticeTone } from '@/components/shared/notice'
import { PREPARING_WORD } from '@/components/shared/preparing-dialog'
import Select from '@/components/shared/select'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import {
  DELIVERY_SERVICE_LABELS,
  type DeliveryCancelReasonCode,
  type DeliveryCourier,
  type DeliveryOrderDetailData,
  type DeliveryOrderStatus,
  type DeliveryUrgency,
} from '@/lib/restaurant-delivery-api'
import { DialogField, DialogNote, RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import {
  CANCEL_REASON_OPTIONS,
  COURIER_WORDS,
  DASH,
  SERVICE_TONES,
  formatClock,
  formatOrderNumber,
  formatDetailStamp,
  formatYen,
} from './format'
import { PendingResultMark, UrgencyMark } from './orders'
import { isPendingSending, pendingActionWord, PENDING_SENDING_REASON } from './pending-result'
import styles from './delivery.module.css'

/* キャンセル・拒否は色で責めない（起きたことを文字で伝えるだけ）。 */
const STATUS_TONES: Record<DeliveryOrderStatus, StatusBadgeTone> = {
  new: 'info',
  cooking: 'warning',
  ready: 'success',
  handed_over: 'success',
  canceled: 'neutral',
  rejected: 'neutral',
}

/* 急ぎ度の帯。「ふつう」は帯を出さない（札だけで足りる）。赤は失敗の知らせだけなので、急ぎも注意の色にし、急ぎ度の違いは札で見せる。 */
const URGENCY_NOTICE_TONES: Record<DeliveryUrgency, NoticeTone | null> = {
  urgent: 'warn',
  watch: 'warn',
  normal: null,
}

/*
 * 窓の寸法（絵のとおり）。詳細は中身が多いので上に寄せる。
 * 絵（hjdqV）は窓が y100〜710（高さ 610）で、題の段が 77
 * （上 20＋題 27＋間 4＋補足 18＋下 8）。中身は y177 から始まる。
 */
const DETAIL_WIDTH = 560
const DETAIL_TOP = 100
/*
 * 中身の余白。共通の中身（RsDialog の .dialogBody）は上に -14 引いてから 14 の間で並べるので、
 * 1つめの段は「題の段のあと＋この上の余白－14」に来る。
 * 共通の注意書き（Notice）の高さが設計値より 5 低いぶんを 15 で吸収し、番号の段と「注文内容」の縦位置を揃える。
 * 下は絵のボタンの下 20（y690→710）。
 */
const DETAIL_CONTENT_PAD = '15px 24px 20px'
/* 絵のボタンの段に上の線は無く、1つ上の段からの間は 14（y626→654 のうち段の間 14＋14）。 */
const DETAIL_FOOT_GAP = 14
/*
 * キャンセルの確認（dgeTy）。上からの位置は絵のとおり 330。
 * 幅は絵が 460 だが、窓の幅は正本で 480／560／720／960 の4段に決まっている
 * （docs/v8-design-rules.md §8・ の `DIALOG_WIDTHS`）。460 は4段に無いので
 * 共通部品の `dialogWidth` が 480 へ寄せる。暗に寄せられるのに任せず、
 * 実際に出る 480 をここに書く。中身は真ん中に並ぶので絵より左右 10 内へ入る
 * （この差は「絵と正本の食い違いを正本で解いた分」として記録する）。
 */
const CANCEL_WIDTH = 480
const CANCEL_TOP = 330
/*
 * 絵（dgeTy）の段の間。絵は段ごとに下の余白を持つので、
 * 一文の下 4＋欄の上 8＝12 を段の間に、欄の下 8＋ボタンの上 14＝22 のうち
 * 12 を段の間に、残り 10 をボタンの段の上の間にする。
 */
const CANCEL_BODY_GAP = 12
const CANCEL_FOOT_GAP = 10

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <p className={styles.factKey}>{label}</p>
      <p className={styles.factValue}>{children}</p>
    </>
  )
}

/** 配達のいまの様子。手配できない時だけ、店の人がすることを出す。 */
function CourierBand({ courier }: { courier: DeliveryCourier }) {
  const { label, tone } = COURIER_WORDS[courier.stage]
  const when = courier.stage === 'to_store' && courier.pickupAt ? `${formatClock(courier.pickupAt)} ごろお店に着きます。`
    : courier.stage === 'to_customer' && courier.dropoffAt ? `${formatClock(courier.dropoffAt)} ごろお届けします。`
      : courier.stage === 'returned' ? 'お客さまに会えませんでした。お客さまに連絡して、返金するか決めてください。' : courier.stage === 'not_found' ? 'もう一度手配するか、注文をキャンセルして全額を返してください。' : ''
  return <Notice tone={tone === 'danger' ? 'danger' : tone === 'warning' ? 'warn' : tone === 'success' ? 'success' : 'info'} density="compact" heading={label}
    action={courier.trackingUrl ? <Button size="compact" href={courier.trackingUrl} external>位置を見る</Button> : undefined}>{when}</Notice>
}

export interface OrderDetailDialogProps {
  open: boolean
  loading: boolean
  /** 日本語の案内だけを入れる（内部の文は入れない）。 */
  error: string | null
  detail: DeliveryOrderDetailData | null
  busy: boolean
  actionDisabledReason?: string
  canManage: boolean
  /** 本人の役割を確かめ終わったか。終わるまでは、権限の理由を言い切らない。 */
  roleKnown: boolean
  uberOrderActionsEnabled: boolean
  onClose: () => void
  onRetry: () => void
  onAccept: () => void
  onReject: () => void
  onReady: () => void
  onHandOver: () => void
  /** キャンセルの確認（`dgeTy`）を開く。 */
  onCancelOrder: () => void
  /** 確認待ちの注文の、確かめた結果を記録する窓を開く。 */
  onConfirmResult: () => void
}

export function OrderDetailDialog({
  open,
  loading,
  error,
  detail,
  busy,
  actionDisabledReason,
  canManage,
  roleKnown,
  uberOrderActionsEnabled,
  onClose,
  onRetry,
  onAccept,
  onReject,
  onReady,
  onHandOver,
  onCancelOrder,
  onConfirmResult,
}: OrderDetailDialogProps) {
  const order = detail?.order ?? null
  const uberOrder = order?.service === 'ubereats'
  const preparing = uberOrder && !uberOrderActionsEnabled
  const items = detail?.items ?? []
  const pending = order?.pendingResult ?? null
  const pendingSending = isPendingSending(pending)
  const serviceLabel = order
    ? order.serviceLabel || knownValue(DELIVERY_SERVICE_LABELS, order.service, DASH)
    : DASH

  /* 頭の下の一文（「12:02 受信・受け取り希望 12:15」）。取れない時刻は書かない。 */
  const summaryLine = (() => {
    if (!order) return null
    const received = formatClock(order.receivedAt)
    const wanted = formatClock(order.courier?.pickupAt ?? order.wantedAt)
    const parts: string[] = []
    if (received !== DASH) parts.push(`${received} 受信`)
    if (wanted !== DASH) parts.push(`${order.service === 'line' ? 'お渡し' : '受け取り希望'} ${wanted}`)
    return parts.length > 0 ? parts.join('・') : null
  })()

  const urgencyTone = order ? knownValue(URGENCY_NOTICE_TONES, order.urgency, null) : null

  /*
   * 下のボタンは状態で変える。
   * 新着は絵のとおり左に「キャンセル」（押すと `dgeTy` が開く）、
   * 右に「拒否する・受け付ける」。
   * 調理中は「閉じる・注文をキャンセル・準備完了」。
   * それ以外（受け渡し済み・キャンセル・拒否）は閉じるだけにする。
   *
   * 足のボタンは共通のボタンの既定の大きさ・印16のまま使う。
   */
  const actions = (() => {
    /* 確認待ちの間は、もう一度送る操作を出さない。記録できない人には理由を付けて灰色で見せる。 */
    if (order && pending) {
      return (
        <>
          <Button onClick={onClose} disabled={busy}>閉じる</Button>
          <Button
            variant="primary"
            disabled={!roleKnown || busy || pendingSending || Boolean(actionDisabledReason)}
            title={pendingSending ? `${PENDING_SENDING_REASON}。` : actionDisabledReason}
            lockedReason={roleKnown ? lockReason(canManage, 'manager') : undefined}
            onClick={onConfirmResult}
          >
            <ClipboardCheck size={16} aria-hidden="true" />結果を記録する
          </Button>
        </>
      )
    }
    if (!order || !canManage) {
      return <Button onClick={onClose}>閉じる</Button>
    }
    const blocked = preparing || Boolean(actionDisabledReason)
    const blockedTitle = preparing ? PREPARING_WORD : actionDisabledReason
    if (order.status === 'new') {
      return (
        <>
          <Button variant={preparing ? 'secondary' : 'danger-outline'} disabled={busy || blocked} title={blockedTitle} onClick={onCancelOrder}>
            <Ban size={16} aria-hidden="true" />注文をキャンセルする
          </Button>
          <span className={styles.spacer} />
          <Button disabled={busy || blocked} title={blockedTitle} onClick={onReject}>
            <X size={16} aria-hidden="true" />断る
          </Button>
          {/* 絵（hjdqV）の足は幅114。結果の文字の分は控えないよう共通の任意引数で頼む。 */}
          <Button variant={preparing ? 'secondary' : 'primary'} busy={busy} busyLabel="受付中…" widthReserve="idle" disabled={blocked} title={blockedTitle} onClick={onAccept}>
            <Check size={16} aria-hidden="true" />受け付ける
          </Button>
        </>
      )
    }
    if ((order.status === 'cooking' || order.status === 'ready') && order.courier?.stage === 'not_found') {
      return <>
        <Button variant="danger-outline" disabled={busy} onClick={onCancelOrder}><Ban size={16} aria-hidden="true" />注文をキャンセルする</Button>
        <span className={styles.spacer} />
        <Button onClick={onClose} disabled={busy}>閉じる</Button>
        <Button variant="primary" disabled={busy}>もう一度手配する</Button>
      </>
    }
    if (order.status === 'cooking') {
      return (
        <>
          <Button variant={preparing ? 'secondary' : 'danger-outline'} disabled={busy || blocked} title={blockedTitle} onClick={onCancelOrder}>
            <Ban size={16} aria-hidden="true" />注文をキャンセルする
          </Button>
          <span className={styles.spacer} />
          <Button onClick={onClose} disabled={busy}>閉じる</Button>
          <Button variant={preparing ? 'secondary' : 'primary'} busy={busy} busyLabel="変更中…" widthReserve="idle" disabled={blocked} title={blockedTitle} onClick={onReady}>
            準備完了にする
          </Button>
        </>
      )
    }
    if (order.status === 'ready') {
      return (
        <>
          <Button variant={preparing ? 'secondary' : 'danger-outline'} disabled={busy || blocked} title={blockedTitle} onClick={onCancelOrder}>
            <Ban size={16} aria-hidden="true" />注文をキャンセルする
          </Button>
          <span className={styles.spacer} />
          <Button onClick={onClose} disabled={busy}>閉じる</Button>
          <Button variant={preparing ? 'secondary' : 'primary'} busy={busy} busyLabel="変更中…" widthReserve="idle" disabled={blocked} title={blockedTitle} onClick={onHandOver}>
            受け渡し済みにする
          </Button>
        </>
      )
    }
    if (order.status === 'handed_over' && order.money && order.money.refunded === 0) {
      return <><Button variant="danger-outline" disabled={busy || blocked} title={blockedTitle} onClick={onCancelOrder}>全額を返金する</Button><span className={styles.spacer} /><Button onClick={onClose}>閉じる</Button></>
    }
    return <Button onClick={onClose}>閉じる</Button>
  })()

  return (
    <RsDialog
      open={open}
      title="注文の詳細"
      /* 絵の頭は題＋「12:02 受信・受け取り希望 12:15」の1行。共通の窓の任意の引数で出す。 */
      titleNote={summaryLine}
      width={DETAIL_WIDTH}
      top={DETAIL_TOP}
      contentPadding={DETAIL_CONTENT_PAD}
      footerPlain
      footerGap={DETAIL_FOOT_GAP}
      busy={busy}
      designNode="hjdqV"
      onCancel={onClose}
      actions={order?.service === 'line' ? <div className={styles.directActions}>{actions}</div> : actions}
    >
      {loading && !order ? (
        <ListState kind="loading" title="注文を読み込んでいます" />
      ) : null}
      {error && !order ? (
        <ListState
          kind="error"
          title="注文を表示できませんでした"
          description={error}
          onRetry={onRetry}
        />
      ) : null}
      {order ? (
        <>
          {preparing ? (
            <Notice tone="info" density="compact">{`この店舗では Uber Eats の個別注文操作をまだ利用できません。注文内容と履歴は確認できます。`}</Notice>
          ) : uberOrder ? (
            <Notice tone="info" density="compact">Uber Eats の準備完了・受け渡し済みは、店舗内の進行記録として更新します。</Notice>
          ) : null}
          <div className={styles.detailHead} data-direct={order.service === 'line' || undefined}>
            <span className={styles.orderNumber}>{formatOrderNumber(order.orderNumber)}</span>
            {/*
              * 絵（hjdqV）を 1440 で測った結果（2026-10-11）：サービス札は点なし、状態札は点あり、
              * 急ぎ札は点ではなく12pxの印＋字（一覧 kDQHr と同じ形）。印の札は一覧と共用する。
              */}
            <StatusBadge tone={knownValue(SERVICE_TONES, order.service, 'neutral')} size="delivery" dot={false}>{serviceLabel}</StatusBadge>
            <StatusBadge tone={knownValue(STATUS_TONES, order.status, 'neutral')} size="delivery">
              {order.statusLabel || DASH}
            </StatusBadge>
            {pending ? <PendingResultMark pending={pending} /> : null}
            {order.service === 'line' ? null : <UrgencyMark urgency={order.urgency} />}
          </div>

          {order.courier ? <CourierBand courier={order.courier} /> : null}

          {pending ? (
            <Notice
              tone={pendingSending ? 'info' : 'warn'}
              density="compact"
              heading={pendingSending ? `「${pendingActionWord(pending.action)}」を送信中です` : `「${pendingActionWord(pending.action)}」が通ったか分かっていません`}
            >
              {pendingSending
                ? `${serviceLabel}からの返事を待っています。少し待ってから確かめてください。`
                : `二重に送らないよう、この注文の操作を止めています。${serviceLabel}の画面で状態を確かめて、結果を記録してください。`}
              {pending.since ? `（送った時刻 ${formatDetailStamp(pending.since)}）` : null}
            </Notice>
          ) : null}

          {urgencyTone && order.urgencyReason ? (
            <Notice
              tone={urgencyTone}
              density="compact"
              {...(order.urgency === 'urgent' ? { heading: '急ぎ対応のおすすめ' } : {})}
            >
              {order.urgencyReason}
            </Notice>
          ) : null}

          {/* 「注文内容」「受け取り情報」は読むだけの見出し。入力欄ではないので「任意」の札は出さない（optional={false}）。 */}
          <DialogField label="注文内容" kind="select" optional={false}>
            <ul className={styles.itemList}>
              {items.length === 0 ? (
                <li className={styles.itemRow}>
                  <span className={styles.itemName}>内容を読み取れませんでした</span>
                </li>
              ) : (
                items.map((item, index) => (
                  <li key={`${item.name}-${index}`} className={styles.itemRow}>
                    <span className={styles.itemName}>
                      {item.name || DASH}
                      {item.note ? <span className={styles.itemNote}>{item.note}</span> : null}
                    </span>
                    <span className={styles.itemQty}>{typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity >= 0 ? `×${Math.trunc(item.quantity)}` : `×${DASH}`}</span>
                    <span className={styles.itemAmount}>{formatYen(item.amount)}</span>
                  </li>
                ))
              )}
            </ul>
            <div className={styles.total}>
              <span className={styles.itemName}>合計（税込）</span>
              <span className={styles.itemAmount}>{formatYen(order.totalAmount)}</span>
            </div>
            {order.money ? <dl className={styles.detailFacts} data-money>
              <Fact label="うち配達料">{formatYen(order.money.customerFee)}</Fact>
              <Fact label="配達の料金">{order.courier?.cost == null ? DASH : `${formatYen(order.courier.cost)}`}</Fact>
              <Fact label="musubo の利用料">{formatYen(order.money.musuboFee)}</Fact>
              {order.money.refunded > 0 ? <Fact label="返金">{formatYen(order.money.refunded)}</Fact> : null}
            </dl> : null}
          </DialogField>

          {order.destination ? <DialogField label="お届け先" kind="select" optional={false}>
            <dl className={styles.detailFacts}>
              <Fact label="お名前">{order.destination.name}</Fact>
              <Fact label="住所">{order.destination.address}</Fact>
              <Fact label="電話">{order.destination.phone}</Fact>
              <Fact label="配達への伝言">{order.customerNote || DASH}</Fact>
            </dl>
          </DialogField> : null}

          {order.destination ? null : <DialogField label="受け取り情報" kind="select" optional={false}>
            <dl className={styles.detailFacts}>
              <Fact label="受け取り方法">{order.pickupMethod || DASH}</Fact>
              {/* 絵（hjdqV）は同じ日の受け取りなので時刻だけを出す。 */}
              <Fact label="希望時刻">{formatClock(order.wantedAt)}</Fact>
              {order.acceptedAt ? (
                <Fact label="受付">{formatDetailStamp(order.acceptedAt)}</Fact>
              ) : null}
              {order.readyAt ? (
                <Fact label="準備完了">{formatDetailStamp(order.readyAt)}</Fact>
              ) : null}
              {order.handedOverAt ? (
                <Fact label="受け渡し">{formatDetailStamp(order.handedOverAt)}</Fact>
              ) : null}
              {order.canceledAt ? (
                <Fact label="キャンセル">{formatDetailStamp(order.canceledAt)}</Fact>
              ) : null}
              <Fact label="お客様の備考">{order.customerNote || DASH}</Fact>
            </dl>
          </DialogField>}

          {error ? <DialogNote>{error}</DialogNote> : null}
        </>
      ) : null}
    </RsDialog>
  )
}

export interface CancelOrderDialogProps {
  open: boolean
  accountId: string | null
  store?: { id: string; name?: string | null }
  orderNumber: string
  serviceLabel: string
  /** LINE の注文。お店の Stripe から全額を返す。 */
  line?: boolean
  /** 画面に出す合計金額。取れていないときは `null`。 */
  totalAmount: number | null
  reasonCode: DeliveryCancelReasonCode
  busy: boolean
  error: string | null
  onReasonChange: (code: DeliveryCancelReasonCode) => void
  onClose: () => void
  onSubmit: () => void
}

/** D-3 `dgeTy`。取り消せない操作なので、理由を選んでから送る。 */
export function CancelOrderDialog({
  open,
  accountId,
  store,
  orderNumber,
  serviceLabel,
  line = false,
  totalAmount,
  reasonCode,
  busy,
  error,
  onReasonChange,
  onClose,
  onSubmit,
}: CancelOrderDialogProps) {
  /* 絵のとおり「#番号（サービス・金額）をキャンセルします。」の一文にする。 */
  const amount = formatYen(totalAmount)
  const number = formatOrderNumber(orderNumber)
  const subject = amount === DASH
    ? `${number}（${serviceLabel}）`
    : `${number}（${serviceLabel}・${amount}）`

  return (
    <RsDialog
      open={open}
      title="この注文をキャンセルしますか？"
      width={CANCEL_WIDTH}
      top={CANCEL_TOP}
      tone="destructive"
      busy={busy}
      designNode="dgeTy"
      /* 絵の頭は白地＋注意三角。帯で囲まず、題の左に丸い印を置く。 */
      titleIcon={(
        <span className={styles.warnMark}>
          <AlertTriangle size={20} aria-hidden="true" />
        </span>
      )}
      titleRow="mark"
      plainTitle
      contentPadding="18px 24px 20px"
      /* 絵は段ごとに下の余白を持つ。一文のあと 12（4＋8）、欄のあと 22（8＋14）。 */
      bodyGap={CANCEL_BODY_GAP}
      footerPlain
      footerGap={CANCEL_FOOT_GAP}
      onCancel={onClose}
      actions={(
        <>
          <Button onClick={onClose} disabled={busy}>閉じる</Button>
          <Button variant="danger" busy={busy} busyLabel="送信中…" onClick={onSubmit}>
            <Ban size={16} aria-hidden="true" />{line ? 'キャンセルして返金する' : 'キャンセルする'}
          </Button>
        </>
      )}
    >
      <OperationTargetSummary accounts={[{ id: accountId ?? '' }]} store={store ?? { id: '' }} />
      <p className={styles.dialogLead}>
        {line ? `${subject}をキャンセルして、全額をお返しします。お客さまにはトークでお知らせします。手配した後は、配達の取り消し料金がかかることがあります。` : `${subject}をキャンセルします。${serviceLabel}側のお客様にも通知され、この操作は取り消せません。`}
      </p>
      {/* 絵（dgeTy）の題に「任意」の札はない。理由は必ず選ばれている（既定あり）ので共通の
        * 欄の任意の引数で消す。 */}
      <DialogField label="キャンセルの理由" kind="select" optional={false}>
        <Select
          aria-label="キャンセルの理由"
          size="full"
          disabled={busy}
          value={reasonCode}
          onChange={(value) => onReasonChange(value as DeliveryCancelReasonCode)}
          options={CANCEL_REASON_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
        />
      </DialogField>
      {error ? <DialogNote>{error}</DialogNote> : null}
    </RsDialog>
  )
}
