'use client'
import { useId, useState } from 'react'
import Button from '@/components/shared/button'
import { formatDateTime } from '@/lib/format'
import TextLink from '@/components/shared/text-link'
import TruncatedText from '@/components/shared/truncated-text'
import Card from '@/components/shared/card'
import Checkbox from '@/components/shared/checkbox'
import Dialog from '@/components/shared/dialog'
import { DialogContentRow, DialogFormRow } from '@/components/shared/dialog-form-row'
import { DetailContent, DetailSection } from '@/components/shared/detail-content'
import { Field } from '@/components/shared/form-controls'
import TimeField from '@/components/shared/time-field-v8'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import SectionHeader from '@/components/shared/section-header'
import { quietTimeRequirement, usePushSettings } from './use-push-settings'

export default function PushSettings({ mobile = false }: { mobile?: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    {mobile ? <Button size="large" fullWidth onClick={() => setOpen(true)}>通知の受け取り方</Button> : <Card padding="roomy">
      <SectionHeader title="この端末のお知らせ" description="新しい問い合わせや担当の会話への返事を受け取ります。" actions={<Button onClick={() => setOpen(true)}>通知の受け取り方</Button>} />
    </Card>}
    {open ? <PushDialog onClose={() => setOpen(false)} /> : null}
  </>
}

function PushDialog({ onClose }: { onClose: () => void }) {
  const quietStartId = useId()
  const quietEndId = useId()
  const push = usePushSettings(true)
  const active = push.state?.subscriptions.filter(device => !device.revoked_at) ?? []
  const registered = active.some(device => device.id === push.deviceId)
  const disabled = !push.canEdit || push.busy || !push.state?.configured
  return <Dialog open title="通知の受け取り方" size="medium" fitViewport mobileControls contentLayout="form" busy={push.busy} dirty={push.dirty}
      onCancel={() => { if (!push.busy) onClose() }} cancelLabel="閉じる" confirmLabel="保存する"
      confirmLockedReason={push.reason} confirmDisabled={disabled || !push.dirty || push.conflict} onConfirm={() => void push.save()}>
      {push.status === 'identity-error' ? <ListState kind="error" title="本人を確認できませんでした" description="ログインを確認して、もう一度読み込んでください。" onRetry={() => void push.retryIdentity()} /> : push.status === 'loading' ? <ListState kind="loading" title="通知の設定を読み込んでいます" /> : push.status === 'error' ? <ListState kind="error" title="通知の設定を読み込めませんでした" onRetry={() => void push.load()} /> : push.state && push.draft ? <DetailContent>
        {push.reason ? <Notice tone="info">{push.reason}</Notice> : null}
        {!push.state.configured ? <Notice tone="info">この環境ではまだ使えません。準備ができるまでお待ちください。管理画面内のお知らせは引き続き確認できます。</Notice> : null}
        {push.availability === 'ios-install' ? <Notice tone="info"><p className="text-body">iPhone・iPad は電話の画面からホーム画面に追加してください（16.4 以上）。</p><ol><li>1. Safari で<TextLink href="/m">電話の画面を開く</TextLink>。</li><li>2. 共有ボタンから「ホーム画面に追加」を選びます。</li><li>3. ホーム画面の musubo を開き、「もっと」→「通知の受け取り方」で許可します。</li></ol></Notice> : push.availability === 'denied' ? <Notice tone="info">ブラウザの設定で通知を許可してください。このサイトの設定で「通知」を許可し、この窓を開き直してください。</Notice> : push.availability === 'unsupported' ? <Notice tone="info">このブラウザでは受け取れません。対応するブラウザを利用してください。iPhone はホーム画面に追加してから開いてください。</Notice> : null}
        {push.error ? <Notice tone="danger" role="alert">{push.error}{push.conflict ? <Button disabled={push.busy} onClick={() => void push.load(true)}>最新を読み直す</Button> : null}</Notice> : null}
        {push.info ? <Notice tone="success" role="status">{push.info}</Notice> : null}
        <DetailSection title="受け取る端末"><DetailContent>
          {registered ? <Notice tone="success">この端末で受け取っています</Notice> : <Button variant="primary" lockedReason={push.reason} disabled={disabled || push.availability !== 'ready'} onClick={() => void push.receive()}>この端末で受け取る</Button>}
          {active.length === 0 ? <DialogContentRow tone="muted">受け取っている端末はありません。</DialogContentRow> : active.map(device => <DialogContentRow key={device.id}><span><TruncatedText value={`${device.user_agent_label}${device.id === push.deviceId ? '（この端末）' : ''}`} /><br /><span>最終受信：{formatDateTime(device.last_success_at, '未取得')}</span></span><Button lockedReason={push.reason} disabled={!push.canEdit || push.busy} onClick={() => void push.remove(device.id)} aria-label={`${device.user_agent_label}を外す`}>外す</Button></DialogContentRow>)}
          <Button lockedReason={push.reason} disabled={disabled || active.length === 0} onClick={() => void push.test()}>試しに送る</Button>
        </DetailContent></DetailSection>
        <DetailSection title="受け取るお知らせ"><DetailContent>
          <DialogFormRow layout="inline"><Checkbox checked={push.draft.kinds.includes('new_inquiry')} disabled={disabled} lockedReason={push.reason} onCheckedChange={checked => push.patch({ kinds: checked ? [...push.draft!.kinds, 'new_inquiry'] : push.draft!.kinds.filter(kind => kind !== 'new_inquiry') })}>新しい問い合わせ</Checkbox></DialogFormRow>
          <DialogFormRow layout="inline"><Checkbox checked={push.draft.kinds.includes('assigned_reply')} disabled={disabled} lockedReason={push.reason} onCheckedChange={checked => push.patch({ kinds: checked ? [...push.draft!.kinds, 'assigned_reply'] : push.draft!.kinds.filter(kind => kind !== 'assigned_reply') })}>自分が担当の会話に返事が来た</Checkbox></DialogFormRow>
        </DetailContent></DetailSection>
        <DetailSection title="静かな時間"><DetailContent>
          <DialogFormRow layout="equal"><Field label="開始" htmlFor={quietStartId} requirement={quietTimeRequirement} error={push.error ? quietTimeRequirement.check(push.draft.quietStart) : null}><TimeField id={quietStartId} aria-label="開始" required value={push.draft.quietStart} disabled={disabled} onChange={value => { if (!disabled) push.patch({ quietStart: value }) }} /></Field><Field label="終了" htmlFor={quietEndId} requirement={quietTimeRequirement} error={push.error ? quietTimeRequirement.check(push.draft.quietEnd) : null}><TimeField id={quietEndId} aria-label="終了" required value={push.draft.quietEnd} disabled={disabled} onChange={value => { if (!disabled) push.patch({ quietEnd: value }) }} /></Field></DialogFormRow>
          <DialogContentRow tone="muted">日本時間です。この間は通知せず、明けてからまとめて届けます。同じ時刻にすると終日受け取ります。</DialogContentRow>
        </DetailContent></DetailSection>
      </DetailContent> : null}
    </Dialog>
}
