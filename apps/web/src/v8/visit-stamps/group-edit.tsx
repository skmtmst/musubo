'use client'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CalendarClock, Check, Coins, Gift, Palette, Store } from 'lucide-react'
import { VISIT_STAMP_DEFAULT_COLOR, VISIT_STAMP_TIERS } from '@line-crm/shared'
import type { VisitStampCard, VisitStampGroupCandidate, VisitStampGroupCard, VisitStampGroupPolicy, VisitStampReward, VisitStampSettings, VisitStampTransferMode } from '@line-crm/shared'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import EditorSurface from '@/components/shared/editor-surface'
import { FormSaveStatus } from '@/components/shared/form-save-status'
import LinePreview from '@/components/shared/line-preview'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { SaveConflictBand, isSaveConflict } from '@/components/shared/save-conflict'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { SettingRows, type SettingRow } from '@/components/shared/setting-rows'
import StickyBar from '@/components/shared/sticky-bar'
import { Tabs } from '@/components/shared/tabs'
import { notifySaved, notifyToast } from '@/components/shared/toast'
import { PageFrame, PageHeading } from '@/components/templates/page-frame'
import tpl from '@/components/templates/page-templates.module.css'
import PreviewLauncher from '@/components/templates/preview-launcher'
import { PreviewAside } from '@/components/templates/preview-visibility'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { api, describeSaveFailure } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { hqVisitStampsApi } from '@/lib/hq-visit-stamps-api'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { CardExpiryFields, CardLookFields, CardRewardFields, CustomerStampCard, type CardForm } from './card-parts'
import { RewardDialog } from './dialogs'
import { defaultSettings, settingsIssue, slotCount, sortedRewards, type StampSettingField } from './display'
import { DEFAULT_POLICY, EarnRange, JoinStores, SwitchCardDialog, policyIssue, policyText } from './group-card'
import { StoreStats } from './group-stats'
import { TierTabs, choosesNextTier, nextTierInput } from './tiers'
import styles from './visit-stamps.module.css'

type Part = 'look' | 'rewards' | 'expiry' | 'range' | 'stores'
type Joined = Record<string, VisitStampTransferMode>
interface Draft { name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; stores: Joined }
type NamedStore = VisitStampGroupCandidate & { name: string }

const LIST = '/hq/visit-stamps'
const newDraft = (): Draft => ({ name: '共通スタンプカード', settings: defaultSettings(), policy: DEFAULT_POLICY, stores: {} })
/** ランクの2枚目以降も、店は先頭のカードと同じ。 */
const draftOf = (card: VisitStampGroupCard, root: VisitStampGroupCard): Draft =>
  ({ name: card.name, settings: card.settings, policy: card.policy, stores: Object.fromEntries(root.stores.map(store => [store.accountId, store.transferMode])) })
const partOf = (field: StampSettingField): Part => field === 'rewards' || field === 'nextCardId' ? 'rewards' : 'look'
const reasonOf = (caught: unknown, fallback: string) => { const text = describeSaveFailure(caught); return /[ぁ-んァ-ヶ一-龠]/u.test(text) ? text : fallback }

/** 先頭のカードから、ランクの順に読む。 */
async function readChain(id: string): Promise<VisitStampGroupCard[]> {
  const chain = [(await hqVisitStampsApi.read(id)).data]
  while (chain.length < VISIT_STAMP_TIERS.length) {
    const { tier, completion, nextCardId } = chain[chain.length - 1].settings
    if (!tier || completion !== 'next_card' || !nextCardId || chain.some(card => card.id === nextCardId)) break
    chain.push((await hqVisitStampsApi.read(nextCardId)).data)
  }
  return chain
}

function Screen() {
  const params = useSearchParams(), router = useRouter(), id = params.get('id'), statsTab = Boolean(id) && params.get('tab') === 'stats'
  const { accounts } = useAccount()
  const [chain, setChain] = useState<VisitStampGroupCard[] | null>(id ? null : []), [candidates, setCandidates] = useState<VisitStampGroupCandidate[] | null>(null), [loadError, setLoadError] = useState<unknown>(null)
  const [tierIndex, setTierIndex] = useState(0), [draft, setDraft] = useState<Draft>(newDraft), [initial, setInitial] = useState(() => JSON.stringify(newDraft()))
  const [part, setPart] = useState<Part | null>(null), [partStart, setPartStart] = useState<Draft | null>(null)
  const [issue, setIssue] = useState<{ field: StampSettingField; message: string } | null>(null), [refusal, setRefusal] = useState(''), [stale, setStale] = useState(false), [storesError, setStoresError] = useState('')
  const [saving, setSaving] = useState(false), [imageBusy, setImageBusy] = useState(false), [rewardEdit, setRewardEdit] = useState<VisitStampReward | 'new' | null>(null)
  const [adding, setAdding] = useState<NamedStore | null>(null), [removing, setRemoving] = useState<NamedStore | null>(null), [slotAsk, setSlotAsk] = useState(false)
  const saveErrors = useSaveFormErrors()
  const alive = useRef(true), lock = useRef(false), imageTurn = useRef(0), loadTurn = useRef(0), madeTier = useRef<string | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const tierAt = Math.min(tierIndex, Math.max((chain?.length ?? 0) - 1, 0)), root = chain?.[0] ?? null, card = chain?.[tierAt] ?? null
  const show = useCallback((next: Draft) => { setDraft(next); setInitial(JSON.stringify(next)) }, [])
  const load = useCallback(async (): Promise<boolean> => {
    const turn = ++loadTurn.current
    setLoadError(null)
    try {
      const [cards, stores] = await Promise.all([id ? readChain(id) : Promise.resolve([]), hqVisitStampsApi.stores()])
      if (!alive.current || turn !== loadTurn.current) return true
      setChain(cards); setCandidates(stores.data)
      return true
    } catch (reason) { if (alive.current && turn === loadTurn.current) setLoadError(reason); return false }
  }, [id])
  useEffect(() => { void load() }, [load])
  useEffect(() => { if (card && root) show(draftOf(card, root)) }, [card, root, show])

  const title = root ? root.name : '共通カードを作る'
  usePageTitle(title); usePageCrumbs([{ label: '来店スタンプ', href: LIST }])
  const dirty = !id && JSON.stringify(draft) !== initial
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty, busy: saving })

  const storeName = (accountId: string) => accounts.find(account => account.id === accountId)?.name ?? candidates?.find(store => store.accountId === accountId)?.archivedName ?? '店'
  const stores: NamedStore[] = (candidates ?? []).map(store => ({ ...store, name: storeName(store.accountId) }))
  const { name, settings, policy } = draft, joinedIds = Object.keys(draft.stores)
  const set = (patch: Partial<VisitStampSettings>) => { if (lock.current) return; setIssue(null); setDraft(d => ({ ...d, settings: { ...d.settings, ...patch } })) }
  const upcoming = VISIT_STAMP_TIERS[tierAt + 1], nextTierId = chain?.[tierAt + 1]?.id ?? null
  const form: CardForm = {
    name, setName: next => setDraft(d => ({ ...d, name: next })), settings, set, setSettings: next => setDraft(d => ({ ...d, settings: typeof next === 'function' ? next(d.settings) : next })),
    ro: false, saving, imageBusy, allowDraftEdit: () => !lock.current, issue, clearIssue: () => setIssue(null), onEditReward: setRewardEdit,
    rewardWhere: reward => reward.accountIds ? reward.accountIds.map(storeName).join('・') : '全部の店で使えます',
    isMilestoneRule: true, tierAt, tierMode: (chain?.length ?? 0) > 1 || choosesNextTier(settings, nextTierId), nextTierId, nextCards: [] as VisitStampCard[],
    uploadImage: async file => {
      const turn = ++imageTurn.current
      setImageBusy(true)
      try {
        const result = await api.uploads.image(file)
        if (!result.success) throw new Error('背景画像を預けられませんでした。')
        if (alive.current && turn === imageTurn.current) set({ backgroundImageUrl: result.data.url })
      } catch (reason) { if (alive.current && turn === imageTurn.current) notifyToast(reasonOf(reason, '背景画像を預けられませんでした。'), { tone: 'error' }) }
      finally { if (alive.current && turn === imageTurn.current) setImageBusy(false) }
    },
  }

  const openPart = (next: Part) => { setPartStart(draft); setRefusal(''); setStoresError(''); setPart(next) }
  const closePart = () => { if (saving) return; if (partStart) setDraft(partStart); imageTurn.current++; setImageBusy(false); setIssue(null); setPart(null) }
  const partDirty = partStart !== null && JSON.stringify(partStart) !== JSON.stringify(draft)

  const save = async (): Promise<boolean> => {
    if (lock.current || imageBusy) return false
    const problem = settingsIssue(name, settings)
    if (problem) { if (part !== partOf(problem.field)) openPart(partOf(problem.field)); setIssue(problem); return false }
    if (policyIssue(policy)) { if (part !== 'range') openPart('range'); return false }
    if (!joinedIds.length) { if (part !== 'stores') openPart('stores'); setStoresError('共通にする店を1つ以上選んでください'); return false }
    lock.current = true; setSaving(true); setRefusal(''); setStale(false)
    try {
      const joined = joinedIds.map(accountId => ({ accountId, transferMode: draft.stores[accountId] }))
      // 店を外す時は、特典の使える店からも除く。1店も残らない特典は、そのままだと保存できないので理由を出す。
      const rewards = settings.rewards.map(reward => reward.accountIds ? { ...reward, accountIds: reward.accountIds.filter(accountId => joinedIds.includes(accountId)) } : reward)
      const homeless = rewards.find(reward => reward.accountIds && !reward.accountIds.length)
      if (homeless) { setRefusal(`特典「${homeless.name}」を使える店がなくなります。先に、特典の使える店を変えてください。`); return false }
      let next = { ...settings, rewards }
      if (upcoming && next.tier && next.completion === 'next_card' && !next.nextCardId) {
        // 次の種類を先に作り、そのカードへつなぐ。店は、つないだ時に先頭のカードと同じになる。
        // つなぐ保存だけが断られた時は、作り直さずに同じカードを使う。
        madeTier.current ??= (await hqVisitStampsApi.create({ ...nextTierInput(name, next, upcoming), policy, active: true, expectedVersion: 0, stores: [] })).data.id
        next = { ...next, nextCardId: madeTier.current }
      }
      const input = { name: name.trim(), settings: next, policy, active: card?.active ?? true, expectedVersion: card?.version ?? 0, stores: joined }
      const { data } = card ? await hqVisitStampsApi.save(card.id, input) : await hqVisitStampsApi.create(input)
      madeTier.current = null
      if (!alive.current) return false
      notifySaved(card ? '共通カードの設定を保存しました。' : '共通カードを始めました。')
      if (!card) { setInitial(JSON.stringify(draft)); router.replace(`${LIST}/edit?${new URLSearchParams({ id: data.id })}`); return true }
      await load()
      return true
    } catch (reason) {
      // ほかの人が先に保存した時は、窓を閉じて、読み直すボタンを出す。
      if (alive.current && isSaveConflict(reason) && reasonOf(reason, '').startsWith('カードが更新されました')) { setPart(null); setStale(true) }
      else if (alive.current && !saveErrors.capture(reason)) setRefusal(reasonOf(reason, '保存できたか確かめられませんでした。画面を読み直して、内容を確かめてください。'))
      return false
    } finally { lock.current = false; if (alive.current) setSaving(false) }
  }
  const savePart = async () => {
    if (part === 'range' && policyIssue(policy)) return
    if (part === 'stores' && !joinedIds.length) { setStoresError('共通にする店を1つ以上選んでください'); return }
    if (!card) {
      const problem = settingsIssue(name, settings)
      if (problem && partOf(problem.field) === part) { setIssue(problem); return }
      setIssue(null); setPart(null); return
    }
    if (!partDirty) { setPart(null); return }
    if (part === 'look' && slotCount(card.settings) !== slotCount(settings)) { setSlotAsk(true); return }
    if (await save()) setPart(null)
  }
  const toggleStore = (store: NamedStore, on: boolean) => {
    setStoresError('')
    if (!on && root?.stores.some(item => item.accountId === store.accountId)) { setRemoving(store); return }
    if (on && store.state === 'own') { setAdding(store); return }
    setDraft(d => { const next = { ...d.stores }; if (on) next[store.accountId] = root?.stores.find(item => item.accountId === store.accountId)?.transferMode ?? 'move'; else delete next[store.accountId]; return { ...d, stores: next } })
  }

  if (chain === null || candidates === null) {
    return <PageFrame kind="visit-stamps"><PageHeading headingSize="regular" title={title} />{loadError ? <ListState kind="error" error={loadError} onRetry={() => load()} /> : <ListState kind="loading" />}</PageFrame>
  }
  const months = settings.expiryMonths, expiryText = settings.expiryBasis === 'none' || months === null ? '期限なし' : `${settings.expiryBasis === 'first_visit' ? '最初の来店' : '最後の来店'}から${months}か月`
  const rows: SettingRow<Part>[] = [
    { id: 'look', icon: <Palette size={20} />, label: 'カードの見た目', color: settings.backgroundColor ?? VISIT_STAMP_DEFAULT_COLOR, value: `${name}・${slotCount(settings)}マス` },
    { id: 'rewards', icon: <Gift size={20} />, label: '特典', value: sortedRewards(settings.rewards).map(reward => `${reward.stamps}個で${reward.name}`).join('・') || '未設定' },
    { id: 'expiry', icon: <CalendarClock size={20} />, label: '有効期限', value: expiryText },
    { id: 'range', icon: <Coins size={20} />, label: '店が決めてよい範囲', value: policyText(policy) },
    { id: 'stores', icon: <Store size={20} />, label: '共通にする店', value: joinedIds.map(storeName).join('・') || '選んでください' },
  ]
  const look = <LinePreview title="お客さまの見え方" accountName={joinedIds.length ? storeName(joinedIds[0]) : undefined}><CustomerStampCard name={name} settings={settings} tierMode={form.tierMode} /></LinePreview>
  // 読み直せた時だけ、ぶつかりの帯を消す。読み直せない間は、保存できていない値を保存済みに見せない。
  const reread = async () => { const done = await load(); if (!alive.current) return; if (done) { setRefusal(''); setStale(false) } else setRefusal('読み直せませんでした。通信を確かめて、もう一度押してください。') }
  const refusalNotice = refusal ? <Notice tone="warn" statusWord={false} heading="保存できませんでした" message={refusal} /> : null
  const conflictBand = stale ? <SaveConflictBand title="ほかの人が共通カードを先に保存しました" onReload={() => void reread()} /> : null
  const windowProps = { surface: 'dialog' as const, footerAlign: 'center' as const, busy: saving, busyLabel: '処理中…', dirty: partDirty, onCancel: closePart, onConfirm: () => void savePart(), confirmLabel: '保存する',
    confirmDisabled: imageBusy, confirmDisabledReason: imageBusy ? '画像を登録しています' : undefined }
  const tabHref = (tab?: 'stats') => `${LIST}/edit?${new URLSearchParams({ id: id ?? '', ...(tab ? { tab } : {}) })}`
  return (
    <SaveErrorScope errors={saveErrors}><PageFrame kind="visit-stamps" hasFooter={!card}>
      <PageHeading headingSize="regular" title={title} statusNote={card ? undefined : <FormSaveStatus dirty={dirty} />}
        help="グループのどの店でも、ためて使えるスタンプカードです。名前・見た目・特典・期限はここで決め、たまり方は店ごとに決めます。変えたい行を押してください。" />
      {card ? <div className={tpl.tabs} data-template-region="tabs"><Tabs label="共通カードの表示" items={[{ label: 'カードの設定', href: tabHref(), current: !statsTab }, { label: '店ごとの数', href: tabHref('stats'), current: statsTab }]} /></div> : null}
      {root && !root.active ? <div className={tpl.notice}><Notice tone="warn" message="このカードは止めています。一覧の「…」から再開できます。" /></div> : null}
      {statsTab && root ? <div className={tpl.split} data-template-region="body"><div className={styles.body}><StoreStats card={root} storeName={storeName} /></div></div> : (
        <>
          <div className={tpl.asideToggle}><PreviewLauncher title="お客さまの見え方" label="プレビューを見る">{look}</PreviewLauncher></div>
          <div className={tpl.split} data-template-region="body">
            <div className={styles.body}>
              <div className={styles.pair}>
                <div className={styles.settingsMain}>
                  {part === null ? conflictBand : null}{part === null ? refusalNotice : null}
                  {form.tierMode ? <TierTabs index={tierAt} available={Math.max(chain.length, 1)} onSelect={setTierIndex} /> : null}
                  <SettingRows label="共通カードの設定" rows={rows} onOpen={openPart} />
                </div>
                <PreviewAside className={styles.look} contentClassName={styles.lookContent} aria-label="お客さまの見え方" data-template-region="preview" data-preview-narrow="hidden">{look}</PreviewAside>
              </div>
            </div>
          </div>
        </>
      )}
      <EditorSurface {...windowProps} open={part === 'look'} title="カードの見た目"><div className={styles.dialogBody}>{refusalNotice}<CardLookFields form={form} /></div></EditorSurface>
      <EditorSurface {...windowProps} open={part === 'rewards'} title="特典"><div className={styles.dialogBody}>{refusalNotice}<CardRewardFields form={form} /></div></EditorSurface>
      <EditorSurface {...windowProps} open={part === 'expiry'} title="有効期限"><div className={styles.dialogBody}>{refusalNotice}<CardExpiryFields form={form} /></div></EditorSurface>
      <EditorSurface {...windowProps} open={part === 'range'} title="店が決めてよい範囲"><div className={styles.dialogBody}>{refusalNotice}<EarnRange policy={policy} locked={saving} issue={policyIssue(policy)} onChange={patch => setDraft(d => ({ ...d, policy: { ...d.policy, ...patch } }))} /></div></EditorSurface>
      <EditorSurface {...windowProps} open={part === 'stores'} title="共通にする店"><div className={styles.dialogBody}>{refusalNotice}<JoinStores stores={stores} joined={joinedIds} cardId={root?.id ?? null} onToggle={toggleStore} locked={saving} error={storesError || undefined} /></div></EditorSurface>
      <RewardDialog stores={joinedIds.map(accountId => ({ id: accountId, name: storeName(accountId) }))} open={rewardEdit !== null} reward={rewardEdit === 'new' ? null : rewardEdit} onClose={() => setRewardEdit(null)}
        onSave={reward => { set({ rewards: rewardEdit === 'new' ? [...settings.rewards, reward] : settings.rewards.map(item => item.id === reward.id ? reward : item) }); setRewardEdit(null) }} />
      <SwitchCardDialog key={adding?.accountId ?? 'none'} store={adding} to={name} onClose={() => setAdding(null)} onConfirm={mode => { if (adding) setDraft(d => ({ ...d, stores: { ...d.stores, [adding.accountId]: mode } })); setAdding(null) }} />
      <ConfirmDialog open={removing !== null} title={`${removing?.name ?? ''}を外しますか？`} description={`${removing?.name ?? ''}は、外す前に使っていた自分のカードに戻ります。お客さまの数は共通カードに残り、ほかの店で使えます。`} confirmLabel="外す" onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) setDraft(d => { const next = { ...d.stores }; delete next[removing.accountId]; return { ...d, stores: next } }); setRemoving(null) }} />
      <ConfirmDialog open={slotAsk} title="マスの数を変更しますか？" description="次に発行するカードから変わります。お客さまが今持っているカードは、そのままです。マスより多い個数を必要とする特典は、新しいマスの数に合わせて変わります。" warning confirmLabel="変更して保存する" busy={saving} busyLabel="保存しています…"
        onCancel={() => { if (!saving) setSlotAsk(false) }} onConfirm={async () => { const saved = await save(); setSlotAsk(false); if (saved) setPart(null) }} />
      {!card ? (
        <StickyBar status={<span data-status-line>{joinedIds.length ? `${formatNumber(joinedIds.length)}店で使い始めます。あとから変えられます` : '共通にする店を選ぶと、始められます'}</span>}
          actions={<><Button disabled={saving} onClick={() => router.push(LIST)}>キャンセル</Button><Button variant="primary" disabled={saving || imageBusy} disabledReason={imageBusy ? '画像を登録しています' : undefined} busy={saving} busyLabel="処理中…" onClick={() => void save()}><Check size={16} aria-hidden="true" />このカードを始める</Button></>} />
      ) : null}
      <UnsavedLeaveDialog busy={saving} open={leaveTarget !== null} subject="保存していない共通カードの設定" onCancel={cancelLeave} onConfirm={confirmLeave} />
    </PageFrame></SaveErrorScope>
  )
}

/** 統括の共通カードを作る・変える画面。見た目・特典・期限の欄は、店のカードと同じ部品を使う。 */
export function GroupStampEditV8() {
  const id = useSearchParams().get('id')
  return <Screen key={id ?? 'new'} />
}
export default function GroupStampEditPage() { return <Suspense fallback={null}><GroupStampEditV8 /></Suspense> }
