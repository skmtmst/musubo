'use client'

import {
matchTypeWord
} from '@/v8/auto-replies/auto-reply-words';
import {
type KeywordRuleDraft
} from '@/components/auto-replies/draft-fields';
import { useActionOptions } from '@/components/auto-replies/inline-action-list';
import { actionRowTitle } from '@/components/auto-replies/inline-action-rows-v8';
import Card,{ CardHeader } from '@/components/shared/card';
import { emptyValue } from '@/components/shared/empty-value';
import { formatNumber } from '@/lib/format';
import { SummaryRow,WizardForm,WizardStep,weekdaySummary } from './wizard-model';
import styles from '../../../app/auto-replies/edit/wizard-v8.module.css';

type WizardConfirmStepContext = {
  actionOptions: ReturnType<typeof useActionOptions>
  effectiveKeywords: KeywordRuleDraft[]
  folders: { id: string; name: string; color?: string | null; }[]
  form: WizardForm
  goToStep: (next: WizardStep, ruleId?: string) => void
  myPositionLabel: string
  selectedTemplate: { id: string; name: string; messageType: string; messageContent: string; folderId?: string | null; updatedAt?: string; } | null
  thisRuleName: string
}

export function WizardConfirmStep({ actionOptions, effectiveKeywords, folders, form, goToStep, myPositionLabel, selectedTemplate, thisRuleName }: WizardConfirmStepContext) {
  const safeKeywords = Array.isArray(effectiveKeywords) ? effectiveKeywords : []
  const safeFolders = Array.isArray(folders) ? folders : []
  const safeActions = Array.isArray(form.actions) ? form.actions : []
  const safeResponseContent = typeof form.responseContent === 'string' ? form.responseContent : ''
  const parsedDelay = Number(form.replyDelaySeconds)
  const delaySummary = Number.isFinite(parsedDelay) && parsedDelay > 0 ? `${formatNumber(parsedDelay)}秒待つ` : 'すぐ返す'
  const parsedCooldown = Number(form.cooldownMinutes)
  const cooldownSummary = form.cooldownOn
    ? (Number.isFinite(parsedCooldown) && parsedCooldown > 0
      ? `同じ人へは${formatNumber(parsedCooldown)}分あける`
      : '同じ人へは間をあける（時間未設定）')
    : null
  return (<>
              <Card variant="form" gap="normal" className={styles.cardContent}>
                <CardHeader size="stacked" title={<>設定の確認</>} />
                <div className={styles.summaryList}>
                  <SummaryRow label="名前・フォルダ" onEdit={() => goToStep('basic')}>
                    {thisRuleName}
                    {form.folderId
                      ? `・${safeFolders.find((f) => f.id === form.folderId)?.name ?? '未分類'}`
                      : '・未分類'}
                  </SummaryRow>
                  <SummaryRow label="反応する言葉" onEdit={() => goToStep('trigger')}>
                    {form.respondToAll
                      ? 'すべてのメッセージ'
                      : safeKeywords.length > 0
                        ? `${safeKeywords.map((r) => `「${r.keyword.trim()}」`).join('')}（${matchTypeWord(form.matchType)}）`
                        : emptyValue('unconfigured')}
                  </SummaryRow>
                  <SummaryRow label="いつ" onEdit={() => goToStep('trigger')}>
                    {[
                      // 絵 「月〜金・いつでも」：手順②の「まとめて」と同じ言い方
                      weekdaySummary(form.weekdays).replace(/に反応$/, ''),
                      form.timeMode === 'custom' && (form.activeFrom || form.activeUntil)
                        ? `${form.activeFrom || '00:00'}〜${form.activeUntil || '24:00'}`
                        : 'いつでも',
                    ].join('・')}
                  </SummaryRow>
                  <SummaryRow label="誰に" onEdit={() => goToStep('trigger')}>
                    {form.friendTarget === 'filtered' ? '条件に合う友だち' : 'すべての友だち'}
                  </SummaryRow>
                  <SummaryRow label="返すもの" onEdit={() => goToStep('response')}>
                    {form.mode === 'silent'
                      ? '返信しない（後の処理だけ）'
                      : form.mode === 'template'
                        ? selectedTemplate
                          ? `テンプレート「${selectedTemplate.name}」`
                          : 'テンプレート（未選択）'
                        : form.mode === 'inline-flex'
                          ? 'カード'
                          : form.mode === 'inline-image'
                            ? '画像'
                            : `テキスト ${formatNumber(safeResponseContent.length)}字`}
                  </SummaryRow>
                  <SummaryRow label="返したあと" onEdit={() => goToStep('response')}>
                    {safeActions.length > 0
                      ? safeActions.map((a, i) => `${i + 1} ${actionRowTitle(a, actionOptions)}`).join(' → ')
                      : emptyValue('none')}
                  </SummaryRow>
                  <SummaryRow label="細かい決まり" onEdit={() => goToStep('response')}>
                    {[
                      delaySummary,
                      cooldownSummary,
                      form.skipWhenOperatorActive ? '対応中のトークには返さない' : null,
                      form.oncePerFriend ? '1人1回' : null,
                      form.unmatchedMode === 'notify_operator' ? '外れたら担当者へ' : null,
                    ]
                      .filter(Boolean)
                      .join('・')}
                  </SummaryRow>
                  <SummaryRow label="動く順番" onEdit={() => goToStep('priority')}>
                    {myPositionLabel}
                  </SummaryRow>
                </div>
              </Card>
            </>)
}
