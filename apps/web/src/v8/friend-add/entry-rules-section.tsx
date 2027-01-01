'use client'

import { useState } from 'react'
import type { FriendAddRule, FriendAddRuleKind } from '@/lib/api'
import { ENTRY_PUBLISH_PATH, ENTRY_RULES_PATH, ENTRY_RUNS_PATH } from '@/lib/entry-rule-paths'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import Button from '@/components/shared/button'
import { CardHeader } from '@/components/shared/card'
import Dialog from '@/components/shared/dialog'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import TextLink from '@/components/shared/text-link'
import TruncatedText from '@/components/shared/truncated-text'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import FriendAddEditorV8, { type RulePart } from './editor'
import {
  ENTRY_KINDS, ENTRY_KIND_LABEL, combinedText, entryMessageText, entrySelections, pausedRules, ruleActionsText, ruleConditionText,
  ruleMessage, ruleResendText, ruleScheduleText, sharedRuleNotice, shownRules, usesOnlyCommon, withinPeriod,
} from './entry-rules'
import type { useEntryRules } from './use-entry-rules'
import styles from './entry-rules-section.module.css'

const PART_LABEL: Record<RulePart, string> = {
  greeting: 'あいさつ・シナリオ', who: 'だれに', when: '期間・曜日・時間', condition: '対象をしぼる', actions: 'あわせて行うこと', resend: '同じ人に何度も送らない',
}
const PARTS = Object.keys(PART_LABEL) as RulePart[]

/** 決まりの読み込みの結果。読めない理由を「決まりが無い」と見せない。 */
export function EntryRulesUnavailable({ rules }: { rules: ReturnType<typeof useEntryRules> }) {
  if (rules.state === 'loading') return <ListState density="compact" kind="loading" title="決まりを読み込んでいます" />
  if (rules.state === 'error') return <ListState density="compact" kind="error" title="決まりを読み込めませんでした" onRetry={rules.reload} />
  return <Notice tone="info" message={rules.state === 'disabled'
    ? '「友だち追加URLの決まり」の機能がオフのため、共通のあいさつや詳しい決まりはここでは見られません。有効にしてある決まりは、オフの間も届きます。'
    : '共通のあいさつや詳しい決まりを見る権限がありません。見るには、オーナーか管理者に「友だち追加URLの決まり」の権限を付けてもらってください。'} />
}

/**
 * ある入口（entryId が null なら、入口が分からない人）に効く決まりを全部見せ、1項目ずつ右の欄で変える。
 * どの決まりを変えるかは必ず選んでもらい、まとめたり分けたりしない。
 */
export function EntryRulesSection({ entryId, rules, runsCommon = true, divided = true, onChanged }: {
  entryId: string | null
  rules: ReturnType<typeof useEntryRules>
  /** この入口で共通のあいさつ・シナリオを届けるか。外していると決まりは動かない。 */
  runsCommon?: boolean
  divided?: boolean
  onChanged?: () => void
}) {
  const router = useRouter()
  const go = (href: string) => requestUnsavedAction(() => router.push(href))
  const canEdit = canManageRole(useStaffRole())
  const lock = usePermissionLockReason(canEdit)
  const [choosing, setChoosing] = useState<RulePart | null>(null)
  const [editing, setEditing] = useState<{ rule: FriendAddRule; part: RulePart } | null>(null)

  const frame = divided ? `${styles.section} ${styles.divided}` : styles.section
  const heading = <CardHeader headingLevel={3} size="stacked" title="詳しい決まり（ふだんはこのままで大丈夫）" />
  if (rules.state !== 'ready') return <section className={frame} aria-label="詳しい決まり">{heading}<EntryRulesUnavailable rules={rules} /></section>

  const { options } = rules
  const selections = entrySelections(rules.rules, entryId)
  const all = ENTRY_KINDS.flatMap((kind) => shownRules(selections[kind]))
  const read = (part: RulePart) => (rule: FriendAddRule): string => {
    switch (part) {
      case 'greeting': return ruleMessage(rule) ?? '届きません'
      case 'who': return rule.isFallback ? '受け皿' : rule.definition.allRoutes ? '共通の決まり' : 'この入口の決まり'
      case 'when': return ruleScheduleText(rule)
      case 'condition': return ruleConditionText(rule, options.tags)
      case 'actions': return ruleActionsText(rule)
      case 'resend': return ruleResendText(rule)
    }
  }
  const value = (part: RulePart): string => part === 'greeting' ? entryMessageText(selections)
    : part === 'who' && usesOnlyCommon(selections) ? 'はじめての人・戻ってきた人' : combinedText(selections, read(part))
  const newHref = (kind: FriendAddRuleKind) => `${ENTRY_RULES_PATH}?view=new&kind=${kind}&route=${encodeURIComponent(entryId ?? 'all')}`
  const openRule = (rule: FriendAddRule) => `${ENTRY_RULES_PATH}?view=edit&id=${encodeURIComponent(rule.id)}`
  const paused = ENTRY_KINDS.flatMap((kind) => pausedRules(rules.rules, entryId, kind))

  return (
    <section className={frame} aria-label="詳しい決まり">
      {heading}
      {runsCommon ? null : <Notice tone="warn" message="「共通のあいさつ・シナリオも届ける」を外しているので、下の決まりは、この入口では動きません。" />}
      <p className={styles.note}>{entryId === null
        ? '決まりは上から順に見て、最初に合う1つだけが動きます。'
        : '決まりは、共通のあいさつ・シナリオに効きます。この入口で決めたタグ・メッセージ・シナリオ・クーポンには効きません。'}</p>
      <dl className={styles.rows}>
        {PARTS.map((part) => (
          <div key={part} className={styles.row} data-rule-part={part}>
            <dt>{PART_LABEL[part]}</dt>
            <dd className={styles.value}><TruncatedText value={value(part)} /></dd>
            <dd><Button variant="text" size="inline" disabled={!canEdit && !lock} lockedReason={lock} aria-label={`${PART_LABEL[part]}を変更する`} onClick={() => setChoosing(part)}>変更する</Button></dd>
          </div>
        ))}
      </dl>
      {ENTRY_KINDS.map((kind) => {
        const shown = shownRules(selections[kind])
        return (
          <div key={kind} className={styles.section}>
            <CardHeader headingLevel={3} size="stacked" title={`${ENTRY_KIND_LABEL[kind]}に動く決まり`}
              meta={shown.length > 1 ? '上から順に見て、最初に合う1つだけが動きます。' : undefined} />
            {shown.length === 0 ? <p className={styles.note}>有効な決まりがありません。友だち追加がきっかけの有効なシナリオが動きます。</p> : (
              <ol className={styles.order}>
                {shown.map((rule, index) => {
                  const notice = sharedRuleNotice(rule, entryId, options.routes)
                  return (
                    <li key={rule.id} className={styles.rule} data-rule-id={rule.id}>
                      <div className={styles.ruleText}>
                        <div className={styles.ruleName}>
                          <TruncatedText value={`${index + 1}. ${rule.name}`} />
                          {!rule.isFallback && !withinPeriod(rule, new Date()) ? <StatusBadge tone="neutral">期間の外</StatusBadge> : null}
                        </div>
                        <p className={styles.note}>{[ruleMessage(rule) ?? 'メッセージは届きません', rule.definition.actions.length > 0 ? ruleActionsText(rule) : null].filter(Boolean).join('・')}</p>
                        {notice ? <p className={styles.note}>{notice}</p> : null}
                      </div>
                      <RowMenu label={`決まり「${rule.name}」の操作`} items={[
                        { id: 'open', label: canEdit ? 'この決まりを全部見て直す' : 'この決まりを全部見る', onSelect: () => go(openRule(rule)) },
                        ...(canEdit ? [{ id: 'check', label: 'テスト送信・公開の前の確かめ', onSelect: () => go(`${ENTRY_PUBLISH_PATH}?id=${encodeURIComponent(rule.id)}`) }] : []),
                        { id: 'runs', label: '実行の記録を見る', onSelect: () => go(`${ENTRY_RUNS_PATH}?rule_id=${encodeURIComponent(rule.id)}`) },
                      ]} />
                    </li>
                  )
                })}
              </ol>
            )}
          </div>
        )
      })}
      {paused.length > 0 ? (
        <div className={styles.section}>
          <CardHeader headingLevel={3} size="stacked" title="いまは動いていない決まり" meta="下書きと停止中の決まりです。「有効にする」まで、直す前の内容も届きません。" />
          <ul className={styles.order}>
            {paused.map((rule) => (
              <li key={rule.id} className={styles.rule} data-paused-rule-id={rule.id}>
                <div className={styles.ruleText}>
                  <div className={styles.ruleName}>
                    <TruncatedText value={`${ENTRY_KIND_LABEL[rule.friendKind]}：${rule.name}`} />
                    <StatusBadge tone={rule.status === 'stopped' ? 'neutral' : 'caution'}>{rule.status === 'stopped' ? '停止中' : '下書き'}</StatusBadge>
                  </div>
                  <p className={styles.note}>{rule.isFallback ? '受け皿が止まっています。どの決まりにも当てはまらない人に、この内容は届きません。' : ruleMessage(rule) ?? 'メッセージは届きません'}</p>
                </div>
                <Button aria-label={`「${rule.name}」${canEdit ? 'を確かめて有効にする' : 'を見る'}`} onClick={() => go(canEdit && rule.status === 'draft' ? `${openRule(rule)}&step=preview` : openRule(rule))}>{canEdit && rule.status === 'draft' ? '確かめて有効にする' : canEdit ? '直して有効にする' : '見る'}</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className={styles.links}>
        <TextLink href={ENTRY_RULES_PATH}>すべての決まりと順番</TextLink>
        <TextLink href={ENTRY_RUNS_PATH}>実行の記録</TextLink>
      </div>

      <Dialog open={choosing !== null} title={choosing ? `「${PART_LABEL[choosing]}」を変える決まりを選ぶ` : ''} onCancel={() => setChoosing(null)}>
        {choosing ? (
          <div className={styles.choices}>
            {all.map((rule) => (
              <div key={rule.id} className={styles.rule}>
                <div className={styles.ruleText}>
                  <div className={styles.ruleName}><TruncatedText value={`${ENTRY_KIND_LABEL[rule.friendKind]}：${rule.name}`} /></div>
                  <p className={styles.note}>いま：{read(choosing === 'who' ? 'greeting' : choosing)(rule)}</p>
                  <p className={styles.note}>{sharedRuleNotice(rule, entryId, options.routes) ?? 'この入口だけで使う決まりです。'}</p>
                </div>
                <Button aria-label={`${ENTRY_KIND_LABEL[rule.friendKind]}の「${rule.name}」を変更する`} onClick={() => { setChoosing(null); setEditing({ rule, part: choosing }) }}>変更する</Button>
              </div>
            ))}
            <p className={styles.note}>{entryId === null ? '入口を選ばず、どこから追加した人にも効く決まりを新しく作ることもできます。' : 'ほかの入口を変えずに、この入口だけを変えるには、新しい決まりを作ります。'}</p>
            <div className={styles.links}>
              {ENTRY_KINDS.map((kind) => <TextLink key={kind} href={newHref(kind)}>{`${ENTRY_KIND_LABEL[kind]}の決まりを作る`}</TextLink>)}
            </div>
          </div>
        ) : null}
      </Dialog>
      {editing ? (
        <FriendAddEditorV8 key={`${editing.rule.id}:${editing.part}`} ruleId={editing.rule.id} panel={{
          part: editing.part,
          onClose: () => setEditing(null),
          onChanged: () => { rules.reload(); onChanged?.() },
          notice: (() => { const text = sharedRuleNotice(editing.rule, entryId, options.routes); return text ? <Notice tone="warn" message={text} /> : undefined })(),
        }} />
      ) : null}
    </section>
  )
}
