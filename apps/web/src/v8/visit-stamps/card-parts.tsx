'use client'
import type { Dispatch, SetStateAction } from 'react'
import { Check, Gift, Plus } from 'lucide-react'
import { VISIT_STAMP_DEFAULT_COLOR, VISIT_STAMP_TIERS, VISIT_STAMP_TIER_LABELS, visitStampDarkInk } from '@line-crm/shared'
import type { VisitStampCard, VisitStampReward, VisitStampSettings } from '@line-crm/shared'
import Button from '@/components/shared/button'
import ColorWell from '@/components/shared/color-well'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { Field, FieldError } from '@/components/shared/form-controls'
import HelpTip from '@/components/shared/help-tip'
import ImageFrame from '@/components/shared/image-frame'
import { RowActions } from '@/components/shared/row-actions'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import { TextArea, TextField } from '@/components/shared/text-field'
import TruncatedText from '@/components/shared/truncated-text'
import { previewExpiry, previewSlots, rewardNote, slotCount, sortedRewards, withSlotCount, type StampSettingField } from './display'
import { UpgradeAfterGoals, choosesNextTier } from './tiers'
import styles from './visit-stamps.module.css'

const SLOT_OPTIONS = [5, 6, 8, 10, 12, 15, 20, 30].map((n) => ({ value: String(n), label: `${n} 個` }))
const EXPIRY_OPTIONS = Array.from({ length: 120 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}か月` }))
const REMINDER_OPTIONS = [
  { value: 'day_before', label: '前日' }, { value: 'three_days_before', label: '3日前' }, { value: 'week_before', label: '1週間前' },
  { value: 'two_weeks_before', label: '2週間前' }, { value: 'month_before', label: '1か月前' }, { value: 'none', label: '知らせない' },
]

/** カードの見た目・特典・有効期限の欄が使う下書き。店のカードと、統括の共通カードで同じ欄を使う。 */
export interface CardForm {
  name: string; setName: (name: string) => void
  settings: VisitStampSettings; setSettings: Dispatch<SetStateAction<VisitStampSettings>>; set: (patch: Partial<VisitStampSettings>) => void
  ro: boolean; saving: boolean; imageBusy: boolean; allowDraftEdit: () => boolean
  issue: { field: StampSettingField; message: string } | null; clearIssue: () => void
  uploadImage: (file: File) => Promise<void>
  onEditReward: (reward: VisitStampReward | 'new') => void
  /** 特典の下の1行。統括だけ、使える店の名前を出す。 */
  rewardWhere?: (reward: VisitStampReward) => string
  isMilestoneRule: boolean; tierAt: number; tierMode: boolean; nextTierId: string | null; nextCards: VisitStampCard[]
}
const fieldProps = (form: CardForm, field: StampSettingField) => {
  const bad = form.issue?.field === field
  return { id: `stamp-${field}`, invalid: bad, 'aria-describedby': bad ? `stamp-${field}-error` : undefined }
}
const fieldError = (form: CardForm, field: StampSettingField) => <FieldError id={`stamp-${field}-error`}>{form.issue?.field === field ? form.issue.message : null}</FieldError>

/** お客さまのLINEで見えるカード。 */
export function CustomerStampCard({ name, settings, tierMode }: { name: string; settings: VisitStampSettings; tierMode: boolean }) {
  const filled = Math.min(3, slotCount(settings)), cardColor = settings.backgroundColor ?? VISIT_STAMP_DEFAULT_COLOR
  const expiryBasis = settings.expiryBasis ?? (settings.expiryMonths === null ? 'none' : 'last_visit')
  return (
    <div className={styles.customerCard} style={{ backgroundColor: cardColor, color: visitStampDarkInk(cardColor) ? 'var(--color-ink)' : 'var(--color-canvas)' }}>
        {settings.backgroundImageUrl ? <img width={400} height={250} className={styles.cardImage} src={settings.backgroundImageUrl} alt="" /> : null}
        <div className={styles.customerCardContent}>
          <div className={styles.cardTitle} style={settings.backgroundImageUrl ? { backgroundColor: cardColor } : undefined}>
            <span ><TruncatedText value={String(name ?? '')} /></span>{tierMode && settings.tier ? <span className={styles.tierChip}>{VISIT_STAMP_TIER_LABELS[settings.tier]}</span> : null}<span>{`${filled} / ${slotCount(settings)}`}</span>
          </div>
          <div className={styles.slots}>
            {previewSlots(settings, filled).map(slot => <span key={slot.n} className={`${styles.slot} ${slot.state === 'done' ? styles.slotDone : ''}`} aria-label={slot.state === 'done' ? `${slot.n} 個目 済み` : slot.state === 'reward' ? `${slot.n} 個目 特典` : `${slot.n} 個目`}>
              {slot.state === 'done' ? <Check size={16} aria-hidden="true" /> : slot.state === 'reward' ? <Gift size={16} aria-hidden="true" /> : slot.n}
            </span>)}
          </div>
          {settings.instructions ? <p className={styles.cardInstructions} style={settings.backgroundImageUrl ? { backgroundColor: cardColor } : undefined}>{settings.instructions}</p> : null}
          <span className={styles.cardExpiry} style={settings.backgroundImageUrl ? { backgroundColor: cardColor } : undefined}>{previewExpiry(settings.expiryMonths, expiryBasis)}</span>
        </div>
      </div>
  )
}

/** 名前・マスの数・画像と色・使い方の説明。 */
export function CardLookFields({ form }: { form: CardForm }) {
  const { name, setName, settings, setSettings, set, ro, saving, imageBusy, allowDraftEdit, clearIssue, uploadImage } = form, draftLocked = ro || saving
  const cardColor = settings.backgroundColor ?? VISIT_STAMP_DEFAULT_COLOR
  return (
    <>
                <CustomerStampCard name={name} settings={settings} tierMode={form.tierMode} />
                <Field label="カードの名前"><SaveErrorField names={["name","issue"]}><TextField {...fieldProps(form, 'name')} value={name} onChange={(e) => { if (!allowDraftEdit()) return; clearIssue(); setName(e.target.value) }} readOnly={draftLocked} maxLength={100} /></SaveErrorField>
{fieldError(form, 'name')}</Field><div className={styles.field}>
                    <span className={styles.label}>マスの数</span>
                    <SaveErrorField names={["settings"]}><Select aria-label="マスの数" size="full" disabled={draftLocked} value={String(slotCount(settings))} onChange={(v) => { if (allowDraftEdit()) setSettings((s) => withSlotCount(s, Number(v))) }}
                      options={SLOT_OPTIONS.some((o) => o.value === String(slotCount(settings))) ? SLOT_OPTIONS : [...SLOT_OPTIONS, { value: String(slotCount(settings)), label: `${slotCount(settings)} 個` }]} /></SaveErrorField>
                  </div><div className={styles.field}>
                  <span className={styles.label}>カードの見た目 <HelpTip label="カードの見た目の説明">画像があるときは画像を使います。色は文字の下地です。</HelpTip></span>
                  <div className={styles.appearance}>
                    <div className={styles.imageSlot}>
                      <span className={styles.subLabel}>画像</span>
                      <SaveErrorField names={["backgroundImageUrl","settings.backgroundImageUrl","background_image_url","settings.background_image_url"]}><ImageFrame
                        title="背景画像を追加"
                        previewAlt="背景画像"
                        value={settings.backgroundImageUrl || null}
                        accept="image/jpeg,image/png"
                        maxBytes={3 * 1024 * 1024}
                        busy={imageBusy}
                        readOnly={ro}
                        disabled={saving}
                        onFile={(file) => void uploadImage(file)}
                        onRemove={() => set({ backgroundImageUrl: null })}
                      /></SaveErrorField>
                    </div>
                    <div className={styles.colorField}>
                      <span className={styles.subLabel}>色</span>
                      {ro ? <span className={styles.colorSwatch} style={{ backgroundColor: cardColor }} aria-label={`カードの色 ${cardColor}`} /> : <ColorWell disabled={saving} value={cardColor} allowAlpha={false} allowClear={false} onChange={v => { if(v) set({ backgroundColor: v }) }} />}
                    </div>
                  </div>
                </div><Field label="使い方の説明（お客さまに見える）"><SaveErrorField names={["instructions","settings.instructions"]}><TextArea {...fieldProps(form, 'instructions')} compact aria-label="使い方の説明" rows={2} readOnly={draftLocked} value={settings.instructions ?? ''} onChange={e => { if([...e.target.value].length <= 500) set({ instructions: e.target.value }) }} /></SaveErrorField>
{fieldError(form, 'instructions')}
<span className={styles.counter}>{`${[...(settings.instructions ?? '')].length} / 500`}</span></Field>
    </>
  )
}

/** 特典の一覧と、ゴールした後のカード。 */
export function CardRewardFields({ form }: { form: CardForm }) {
  const { settings, set, ro, saving, allowDraftEdit, issue, onEditReward, isMilestoneRule, tierAt, nextTierId, nextCards } = form, draftLocked = ro || saving
  const upcomingTier = VISIT_STAMP_TIERS[tierAt + 1]
  return (
    <>
                <div id="stamp-rewards" tabIndex={-1} className={styles.rewards}>
                  {sortedRewards(settings.rewards).map((reward) => (
                    <div key={reward.id} className={styles.reward}>
                      <span className={styles.count}>{reward.stamps} 個</span>
                      <span className={styles.texts}>
                        <span className={styles.name} ><TruncatedText value={String(reward.name ?? '')} /></span>
                        <span className={form.rewardWhere ? styles.subWrap : styles.sub}>{form.rewardWhere ? form.rewardWhere(reward) : rewardNote(reward, settings, isMilestoneRule)}</span>
                      </span>
                      {ro ? null : (
                        <RowActions menuButtonProps={{ disabled: saving }} subjectName={reward.name} menuItems={[{ id: 'edit', label: '特典を変更する', disabled: saving, onSelect: () => { if (!allowDraftEdit()) return; onEditReward(reward) } }]}
                          destructiveItem={settings.rewards.length > 1 ? { id: 'delete', label: '特典を削除する', onSelect: () => set({ rewards: settings.rewards.filter((r) => r.id !== reward.id) }) } : undefined} />
                      )}
                    </div>
                  ))}
                </div>
                {fieldError(form, 'rewards')}
                {ro || settings.rewards.length >= 20 ? null : (
                  <span className={styles.addLine}><Button variant="text" disabled={saving} onClick={() => { if (!allowDraftEdit()) return; onEditReward('new') }}><Plus size={16} aria-hidden="true" />特典を足す</Button></span>
                )}<div className={styles.field}>
                    <span className={styles.label}>ゴールしたら <HelpTip label="ゴールしたらの説明">{isMilestoneRule ? 'ゴールの特典を使うか、次にスタンプが付くと、次のカードになります。使っていない特典は、前のカードの期限まで使えます。' : 'ゴールの特典を使うと、次のカードを受け取れます。選んだカードの名前が欄に出ます。'}</HelpTip></span>
                    <SaveErrorField names={["nextCardId","settings.nextCardId","next_card_id","settings.next_card_id"]}><EntitySelect id="stamp-nextCardId" error={issue?.field === 'nextCardId' ? issue.message : undefined} aria-label="ゴールしたら" size="full" disabled={draftLocked} value={choosesNextTier(settings, nextTierId) ? 'next_tier' : settings.completion === 'next_card' ? settings.nextCardId ?? 'repeat' : 'repeat'}
                      onChange={v => v === 'next_tier' ? set({ tier: VISIT_STAMP_TIERS[tierAt], completion: 'next_card', nextCardId: nextTierId, upgradeAfterGoals: settings.upgradeAfterGoals ?? 1 }) : set({ completion: v === 'repeat' ? 'repeat' : 'next_card', nextCardId: v === 'repeat' ? null : v })}
                      options={[{ value: 'repeat', label: '同じカードをもう一度' }, ...(upcomingTier ? [{ value: 'next_tier', label: `次の種類（${VISIT_STAMP_TIER_LABELS[upcomingTier]}）にする` }] : []), ...nextCards.map(c => ({ ...entityOptionMetadata(c), value: c.id, label: c.name })), ...(settings.completion === 'next_card' && settings.nextCardId && !nextCards.some(c => c.id === settings.nextCardId) ? [{ value: settings.nextCardId, label: '次のカードを選び直してください', disabled: true }] : [])]} /></SaveErrorField>
                  </div>{choosesNextTier(settings, nextTierId) ? <UpgradeAfterGoals tier={VISIT_STAMP_TIERS[tierAt]} value={settings.upgradeAfterGoals ?? 1} disabled={draftLocked} onChange={n => set({ upgradeAfterGoals: n })} /> : null}
    </>
  )
}

/** 有効期限と、期限の前のお知らせ。 */
export function CardExpiryFields({ form }: { form: CardForm }) {
  const { settings, set, ro, saving } = form, draftLocked = ro || saving
  const expiryBasis = settings.expiryBasis ?? (settings.expiryMonths === null ? 'none' : 'last_visit')
  return (
    <>
                <div className={styles.expiryRow}><div className={`${styles.field} ${styles.fieldGrow}`}>
                    <span className={styles.label}>有効期限</span>
                    <SaveErrorField names={["expiryBasis","expiry_basis"]}><Select aria-label="有効期限の起点" size="full" disabled={draftLocked} value={expiryBasis} onChange={v => set({ expiryBasis: v as VisitStampSettings['expiryBasis'], expiryMonths: v === 'none' ? null : settings.expiryMonths ?? 6 })}
                      options={[{ value: 'last_visit', label: '最後の来店から' }, { value: 'first_visit', label: '最初の来店から' }, { value: 'none', label: '設定しない' }]} /></SaveErrorField>
                  </div>
                  {expiryBasis !== 'none' ? <div className={styles.expiryLength}><SaveErrorField names={["expiryMonths","settings.expiryMonths","expiry_months","settings.expiry_months"]}><Select aria-label="有効期限の長さ" size="full" disabled={draftLocked} value={String(settings.expiryMonths)} onChange={v => set({ expiryMonths: Number(v) })} options={EXPIRY_OPTIONS} /></SaveErrorField></div> : null}
                </div><div className={styles.field}>
                    <span className={styles.label}>期限の前に知らせる <HelpTip label="期限のお知らせの説明">同じ期限のお知らせは1回だけLINEで送ります。</HelpTip></span>
                    {expiryBasis === 'none' ? <span className={styles.sub}>期限を設定すると選べます</span> : <SaveErrorField names={["expiryReminder","settings.expiryReminder","expiry_reminder","settings.expiry_reminder"]}><Select aria-label="期限の前に知らせる" size="full" disabled={draftLocked} value={settings.expiryReminder ?? 'none'} onChange={v => set({ expiryReminder: v as VisitStampSettings['expiryReminder'] })} options={REMINDER_OPTIONS} /></SaveErrorField>}
                  </div>
    </>
  )
}
