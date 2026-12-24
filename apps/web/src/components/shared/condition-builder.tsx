'use client'

import Checkbox from './checkbox'
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useAccount } from '@/contexts/account-context';
import { useFeatureVisibility } from '@/lib/use-feature-visibility';
import DateField from './date-field';
import { TextField } from './text-field';
import Card, { CardHeader } from './card';
import Select from './select';
import { findInvalidRangeIssue, isStructurallyEmpty, pruneCondition, type FieldOperator, type SegmentCondition, type SegmentRule } from '@/lib/segment-condition';
import { formatNumber } from '@/lib/format';
import Button from '@/components/shared/button';
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select';
import { supportMarkPill } from './status-pill';
import EntityRemoteField from './entity-remote-field';
import { type RuleKind, type Option, KindPicker, TagPicker, MemberTierRule } from "./condition-builder-gap-parts"
/*
 * 友だちの絞り込み条件を作る部品。
 *
 * 3か所から同じものを呼ぶ。
 *   - シナリオ全体の配信対象
 *   - 1通ごとの配信対象
 *   - アクション1つごとの実行条件
 *
 * 条件の形は worker の `SegmentCondition` と同じ。画面側で別の形にして
 * 変換すると、増やすたびに2か所直すことになり、必ずどちらかがずれる。
 *
 * 「すべて満たす」を親に置き、その下に「いずれか1つ以上を満たす」の
 * かたまりをぶら下げる形にしている。総当たりの論理式を書かせるより、
 * 運用で実際に要る形に絞ったほうが間違えにくい。
 */

// これまでどおりこのファイルからも取れるようにしておく。呼び出し側が多い。
export {
  isRuleComplete,
  isEmptyCondition,
  isStructurallyEmpty,
  pruneCondition,
  findConditionDraftIssue,
  findInvalidRangeIssue,
} from '@/lib/segment-condition'
export type { FieldOperator, SegmentCondition, SegmentRule } from '@/lib/segment-condition'

const TAG_OPS: { value: string; label: string }[] = [
  { value: 'tag_exists', label: '選択したタグのいずれか1つ以上を含む人' },
  { value: 'tag_all', label: '選択したタグをすべて含む人' },
  { value: 'tag_not_exists', label: '選択したタグを1つ以上含む人を除外' },
  { value: 'tag_not_all', label: '選択したタグをすべて含む人を除外' },
]

const FIELD_OPS: { value: FieldOperator; label: string }[] = [
  { value: 'equals', label: '完全一致' },
  { value: 'contains', label: '部分一致' },
  { value: 'exists', label: '登録あり' },
  { value: 'not_exists', label: '登録なし' },
  { value: 'not_equals', label: '完全一致除外' },
  { value: 'not_contains', label: '部分一致除外' },
  { value: 'gte', label: '以上（≧）' },
  { value: 'gt', label: 'より大きい（＞）' },
  { value: 'lte', label: '以下（≦）' },
  { value: 'lt', label: 'より小さい（＜）' },
]

const REACTION_STATES: { value: string; label: string }[] = [
  { value: 'reply_or_postback', label: 'メッセージ返信・ボタン応答のある友だち' },
  { value: 'reply', label: 'メッセージ返信のある友だち' },
  { value: 'postback', label: 'ボタン応答のみある友だち' },
  { value: 'none', label: '返信・応答の無い友だち' },
]

const SCENARIO_STATES: { value: string; label: string }[] = [
  { value: 'subscribed', label: 'を購読中の人' },
  { value: 'not_subscribed', label: 'を購読していない人' },
  { value: 'completed', label: 'を読み終えた人' },
  { value: 'ever', label: 'を1度でも購読した人' },
]

export interface ConditionBuilderProps {
  disabled?: boolean
  lockedReason?: string
  value: SegmentCondition | null
  onChange: (next: SegmentCondition | null) => void
  /** 見出しに出す言葉。「この通の配信対象」など。 */
  label?: string
  /**
   * 該当件数を出すか。既定は出す。
   *
   * 呼び出し側が自分で人数を出している場合は消す。一斉配信の作成画面は
   * 節の右上に「送信対象 ◯人」を出していて、そちらはアカウントの絞り込みも
   * 掛かっている。並べると**違う数字が2つ**見え、どちらが送られるのか
   * 分からなくなる。
   */
  showCount?: boolean
  /**
   * 候補を呼ぶ側から渡す（統括の一括配信：複数のアカウントのタグ・シナリオを名前でまとめたもの）。
   * 渡したときは今のアカウントの候補を読まず、kinds の種類だけを足せる。友だち情報・対応マークの候補は空。
   */
  options?: { tags: Option[]; scenarios: Option[]; kinds?: readonly string[] }
}

export default function ConditionBuilder({ value, onChange, label, showCount = true, options, disabled = false, lockedReason }: ConditionBuilderProps) {
  const blocked = disabled || Boolean(lockedReason)
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const { selectedAccountId } = useAccount()
  // 対応マーク・友だち情報は任意機能。オフのaccountでは条件の選択肢ごと出さない。
  const featureVisibility = useFeatureVisibility(selectedAccountId)
  const marksEnabled = featureVisibility.enabled('support_marks')
  const fieldsEnabled = featureVisibility.enabled('friend_fields')
  const [tags, setTags] = useState<Option[]>([])
  const [fields, setFields] = useState<Option[]>([])
  const [marks, setMarks] = useState<Option[]>([])
  const [scenarios, setScenarios] = useState<Option[]>([])
  const [count, setCount] = useState<number | null>(null)
  const [counting, setCounting] = useState(false)
  /* WEB067：候補（タグ・シナリオ・友だち情報・対応マーク）が読めなかったこと。読み直せる。 */
  const [optionsFailed, setOptionsFailed] = useState(false)
  const [optionsLoading, setOptionsLoading] = useState(!options)
  const [optionsAttempt, setOptionsAttempt] = useState(0)

  const condition: SegmentCondition = value ?? { operator: 'AND', rules: [], groups: [] }

  useEffect(() => {
    let cancelled = false
    if (options) {
      setTags(options.tags)
      setScenarios(options.scenarios)
      setFields([])
      setMarks([])
      setOptionsLoading(false)
      return () => { cancelled = true }
    }
    /*
     * WEB067：アカウントが変わったら、前のアカウントの候補を消してから読む。
     * B の読み込みが失敗したときに、A のタグ・シナリオを選べるまま残さない。
     */
    setTags([])
    setFields([])
    setMarks([])
    setScenarios([])
    setOptionsFailed(false)
    if (!selectedAccountId) {
      setOptionsLoading(false)
      return () => { cancelled = true }
    }
    setOptionsLoading(true)
    void (async () => {
      try {
        const [tagRes, fieldRes, markRes, scenarioRes] = await Promise.all([
          // R23横展開: 条件の選択肢は今のアカウントだけ（別アカウント混入防止）。
          api.tags.list({ accountId: selectedAccountId }),
          fieldsEnabled
            ? api.friendFields.list(selectedAccountId, undefined, { suppressFeatureDisabledEvent: true })
            : Promise.resolve({ success: true as const, data: [] }),
          marksEnabled
            ? api.supportMarks.list(selectedAccountId, { suppressFeatureDisabledEvent: true })
            : Promise.resolve({ success: true as const, data: [] }),
          api.scenarios.list({ accountId: selectedAccountId }),
        ])
        if (cancelled) return
        if (tagRes.success && Array.isArray(tagRes.data)) setTags(tagRes.data.map((t) => ({ id: t.id, name: t.name, color: t.color, groupId: t.groupId })))
        if (fieldRes.success && Array.isArray(fieldRes.data)) setFields(fieldRes.data.map((f) => ({ id: f.id, name: f.name })))
        if (markRes.success && Array.isArray(markRes.data)) setMarks(markRes.data.map((m) => ({ id: m.id, name: m.name, color: m.color })))
        if (scenarioRes.success && Array.isArray(scenarioRes.data)) setScenarios(scenarioRes.data.map((s) => ({ id: s.id, name: s.name, folderId: s.folderId })))
        if (!tagRes.success || !fieldRes.success || !markRes.success || !scenarioRes.success) setOptionsFailed(true)
      } catch {
        if (!cancelled) setOptionsFailed(true)
        /*
         * 選択肢の読み込みが丸ごと失敗しても、条件の入力行自体は残す。
         * 名前・日付・スコアのような選択肢を使わない条件は組めるままにする。
         */
      } finally {
        if (!cancelled) setOptionsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // 渡された候補は中身が変わったときだけ入れ直す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId, fieldsEnabled, marksEnabled, options ? JSON.stringify(options) : '', optionsAttempt])

  /*
   * 該当件数。条件を書きながら人数が見えないと、絞りすぎ・絞り足りないに
   * 気づけない。打つたびに叩くと重いので、少し待ってから数える。
   */
  useEffect(() => {
    // 出さないなら数えない。打つたびに使われない問い合わせが飛ぶ。
    if (!showCount) return
    const usable = pruneCondition(condition)
    /* WEB065：数え直す間は前の数を出さない（別のアカウント・条件の数を残さない）。 */
    setCount(null)
    if (!usable) {
      setCounting(false)
      return
    }
    /* WEB066：条件・アカウントが変わったら、飛んでいる数え上げの結果は捨てる。 */
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        setCounting(true)
        try {
          // WEB065：選んでいるアカウントの友だちで数える（統括の候補を渡す画面はアカウントを付けない）。
          const res = await api.segments.count(usable as never, options ? undefined : (selectedAccountId ?? undefined))
          if (cancelled) return
          setCount(res.success ? (res.count ?? 0) : null)
        } catch {
          if (!cancelled) setCount(null)
        } finally {
          if (!cancelled) setCounting(false)
        }
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(condition), showCount, selectedAccountId])

  /*
   * S4-OR: 足したばかりの空のかたまりは下書きとして残す。
   * isEmptyCondition（実質空）は保存・数え上げの「絞り込みなし」の
   * 意味であって、編集中の表示を消す理由にしない。何も足して
   * いない素の空のときだけ null へ戻す。
   */
  const update = (next: SegmentCondition) => {
    if (blockedRef.current) return
    onChange(isStructurallyEmpty(next) ? null : next)
  }

  const addRule = (kind: (typeof RULE_KINDS)[number], groupIndex: number | null) => {
    if (groupIndex === null) {
      update({ ...condition, rules: [...condition.rules, kind.make()] })
      return
    }
    const groups = [...(condition.groups ?? [])]
    groups[groupIndex] = { ...groups[groupIndex], rules: [...groups[groupIndex].rules, kind.make()] }
    update({ ...condition, groups })
  }

  const setRule = (index: number, rule: SegmentRule, groupIndex: number | null) => {
    if (groupIndex === null) {
      const rules = [...condition.rules]
      rules[index] = rule
      update({ ...condition, rules })
      return
    }
    const groups = [...(condition.groups ?? [])]
    const rules = [...groups[groupIndex].rules]
    rules[index] = rule
    groups[groupIndex] = { ...groups[groupIndex], rules }
    update({ ...condition, groups })
  }

  const removeRule = (index: number, groupIndex: number | null) => {
    if (groupIndex === null) {
      update({ ...condition, rules: condition.rules.filter((_, i) => i !== index) })
      return
    }
    const groups = [...(condition.groups ?? [])]
    groups[groupIndex] = {
      ...groups[groupIndex],
      rules: groups[groupIndex].rules.filter((_, i) => i !== index),
    }
    update({ ...condition, groups })
  }

  const renderRules = (rules: SegmentRule[], groupIndex: number | null) => (
    <div className="space-y-2">
      {rules.map((rule, i) => (
        <div
          key={`${groupIndex ?? 'root'}-${i}`}
          className="border-hairline bg-canvas rounded-card flex flex-wrap items-start gap-2 border p-3"
        >
          <Button variant="secondary" disabled={disabled} lockedReason={lockedReason} className="text-ink-faint hover:text-danger h-9 shrink-0 px-2 text-xs whitespace-normal" type="button" onClick={() => removeRule(i, groupIndex)} aria-label="この条件を外す">
            外す
          </Button>
          <div className="min-w-0 flex-1 space-y-2">
            <fieldset disabled={blocked} className="contents" aria-label="条件の入力">
            <RuleEditor
              key={blocked ? 'locked' : 'editable'}
              rule={rule}
              onChange={(next) => setRule(i, next, groupIndex)}
              tags={tags}
              fields={fields}
              marks={marks}
              scenarios={scenarios}
              optionsLoading={optionsLoading}
              optionsFailed={optionsFailed}
            /></fieldset>
          </div>
        </div>
      ))}
    </div>
  )

  /*
   * 条件の足し口。15個の札を並べっぱなしにすると1440pxでも3行に
   * 折れて、どれがどれだか探せない。共通の選ぶ窓で検索し、
   * まとまり名（友だちの情報・タグ・行動など）を確かめてから足す。
   */
  const kindButtons = (groupIndex: number | null) => (
    <div className="mt-1">
      <KindPicker
        disabled={disabled} lockedReason={lockedReason}
        kinds={RULE_KINDS.filter((kind) => (options?.kinds ? options.kinds.includes(kind.type) : !kind.feature || featureVisibility.enabled(kind.feature)))}
        onPick={(kind) => addRule(kind, groupIndex)}
      />
    </div>
  )

  return (
    <div className="w-full min-w-0 space-y-4">
      {optionsFailed ? (
        <p className="text-ink-secondary text-xs" role="status">
          タグ・シナリオなどの候補を読み込めませんでした。{' '}
          <button type="button" className="font-semibold underline" onClick={() => setOptionsAttempt((n) => n + 1)}>読み直す</button>
        </p>
      ) : null}
      <Card surface="muted" corner="control" padding="compact" layout="vertical" gap="var(--polish-space-field)">
        <CardHeader size="stacked" headingLevel={3} title="すべて満たす条件" meta={label} />
        {condition.rules.length > 0 ? renderRules(condition.rules, null) : null}
        <p className="text-ink-faint text-xs">絞り込む項目を更に追加できます</p>
        {kindButtons(null)}
      </Card>

      {(condition.groups ?? []).map((group, gi) => (
        <Card key={gi} surface="muted" corner="control" padding="compact" layout="vertical" gap="var(--polish-space-field)">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardHeader headingLevel={3} size="stacked" title="いずれか1つ以上を満たす条件" />
            <Button variant="secondary" disabled={disabled} lockedReason={lockedReason} className="text-ink-faint hover:text-danger h-9 px-3 text-xs whitespace-normal" type="button" onClick={() =>
                update({ ...condition, groups: (condition.groups ?? []).filter((_, i) => i !== gi) })
              }>
              このかたまりを外す
            </Button>
          </div>
          {group.rules.length > 0 ? renderRules(group.rules, gi) : null}
          {kindButtons(gi)}
        </Card>
      ))}

      <Button variant="secondary" fullWidth disabled={disabled} lockedReason={lockedReason} aria-label="いずれか条件のかたまりを足す" className="text-ink-secondary whitespace-normal" type="button" onClick={() =>
          update({
            ...condition,
            groups: [...(condition.groups ?? []), { operator: 'OR', rules: [] }],
          })
        }>
        ＋いずれか1つ以上を満たす条件を足す
      </Button>

      {showCount && (
        <div className="bg-canvas-sunken rounded-card flex items-baseline justify-between px-4 py-3">
          <span className="text-ink-secondary text-xs">該当件数</span>
          <span className="text-ink text-lg font-bold tabular-nums">
            {isStructurallyEmpty(condition)
              ? '絞り込みなし'
              : !pruneCondition(condition)
                ? '入力するとここに出ます'
                : counting
                  ? '…'
                  : count === null
                    ? '—'
                    : `${formatNumber(count)} 人`}
          </span>
        </div>
      )}
    </div>
  )
}

interface RuleEditorProps {
  rule: SegmentRule
  onChange: (next: SegmentRule) => void
  tags: Option[]
  fields: Option[]
  marks: Option[]
  scenarios: Option[]
  /** 候補の読み込みの状態。読めた候補が1件でもあれば選ばせ、空で失敗がある時だけ読めなかったと出す。 */
  optionsLoading: boolean
  optionsFailed: boolean
}

const inputClass =
  'border-hairline rounded-control text-ink h-9 border px-3 text-sm min-w-0 flex-1'

function RuleEditor({ rule, onChange, tags, fields, marks, scenarios, optionsLoading, optionsFailed }: RuleEditorProps) {
  const v = rule.value as Record<string, unknown>
  const pickStatus = (items: Option[]): 'loading' | 'ready' | 'error' => optionsLoading ? 'loading' : optionsFailed && items.length === 0 ? 'error' : 'ready'
  /*
   * R258: 名前の検索対象は1つ以上必要。最後の1つを外そうとしたら
   * 外さずに欄の下で理由を知らせる（曜日・受信元と同じ扱い）。
   * 外したまま保存されると判定側が全欄へ広げていた。
   */
  const [nameTargetsNotice, setNameTargetsNotice] = useState(false)

  // タグは4つの演算子で type そのものが変わる。1つの行として扱う。
  if (rule.type.startsWith('tag_')) {
    const selected = Array.isArray(rule.value)
      ? (rule.value as string[])
      : typeof rule.value === 'string' && rule.value
        ? [rule.value]
        : []
    const isMulti = rule.type === 'tag_all' || rule.type === 'tag_not_all'
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">タグ</span>
          <Select
            aria-label="タグの条件"
            value={rule.type}
            onChange={(value) => {
              const nextType = value
              const nextMulti = nextType === 'tag_all' || nextType === 'tag_not_all'
              onChange({
                type: nextType,
                value: nextMulti ? selected : (selected[0] ?? ''),
              })
            }}
            options={TAG_OPS.map((op) => ({ value: op.value, label: op.label }))}
          />
        </div>
        <TagPicker
          tags={tags}
          candidatesStatus={pickStatus(tags)}
          selected={selected}
          multiple={isMulti}
          onChange={(next) =>
            onChange({ type: rule.type, value: isMulti ? next : (next[0] ?? '') })}
        />
      </>
    )
  }

  switch (rule.type) {
    case 'name': {
      const nameTargets = Array.isArray(v.targets) ? (v.targets as string[]) : []
      const nameText = String(v.text ?? '')
      const changeName = (next: Record<string, unknown>) => {
        setNameTargetsNotice(false)
        onChange({ type: rule.type, value: next })
      }
      return (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink text-sm font-semibold">名前</span>
            <input
              value={nameText}
              onChange={(e) => changeName({ ...v, text: e.target.value })}
              placeholder="半角スペースで区切るといずれかに一致"
              aria-label="名前に含む文字"
              className={inputClass}
            />
          </div>
          <div className="flex flex-wrap gap-3">
            {[
              { key: 'display', label: 'LINE登録名' },
              { key: 'real', label: '本名' },
              { key: 'system', label: 'システム表示名' },
            ].map((t) => {
              return (
                <Checkbox
                  key={t.key}
                  checked={nameTargets.includes(t.key)}
                  onCheckedChange={(checked) => {
                    // 最後の1つは外さない。外したまま保存されると
                    // 判定側が全欄へ広げてしまう（R258）。
                    if (!checked && nameTargets.length === 1 && nameTargets.includes(t.key)) {
                      setNameTargetsNotice(true)
                      return
                    }
                    changeName({
                      ...v,
                      targets: checked
                        ? [...nameTargets, t.key]
                        : nameTargets.filter((x) => x !== t.key),
                    })
                  }}
                >
                  {t.label}
                </Checkbox>
              )
            })}
            <span className="text-ink-faint text-xs">から検索</span>
          </div>
          {nameTargetsNotice || (nameTargets.length === 0 && nameText.trim() !== '') ? (
            <p role="status" className="text-ink-secondary text-xs">
              検索対象は1つ以上必要です。探す欄を1つ以上選んでください。
            </p>
          ) : null}
        </>
      )
    }

    case 'private_memo':
    case 'status_message':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">
            {rule.type === 'private_memo' ? 'メモ' : 'ステータスメッセージ'}
          </span>
          <input
            value={String(rule.value ?? '')}
            onChange={(e) => onChange({ type: rule.type, value: e.target.value })}
            aria-label={rule.type === 'private_memo' ? 'メモに含む文字' : 'ステータスメッセージに含む文字'}
            className={inputClass}
          />
        </div>
      )

    case 'visit_count':
    case 'purchase_amount': {
      const visit = rule.type === 'visit_count'
      const name = visit ? '来店の回数' : '購入の合計金額'
      const num = (x: unknown) => (typeof x === 'number' ? x : '')
      const put = (key: 'min' | 'max', text: string) => {
        const next: Record<string, unknown> = { ...v }
        if (text === '') delete next[key]
        else next[key] = Number(text)
        onChange({ type: rule.type, value: next })
      }
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">{name}</span>
          <TextField type="number" min={0} step={1} value={num(v.min)} onChange={(e) => put('min', e.target.value)} placeholder="下限なし" aria-label={`${name}の下限`} />
          <span className="text-ink-faint text-sm">{visit ? '回以上〜' : '円以上〜'}</span>
          <TextField type="number" min={0} step={1} value={num(v.max)} onChange={(e) => put('max', e.target.value)} placeholder="上限なし" aria-label={`${name}の上限`} />
          <span className="text-ink-faint text-sm">{visit ? '回以下' : '円以下'}</span>
        </div>
      )
    }
    case 'member_tier':
      return <MemberTierRule value={typeof rule.value === 'string' ? rule.value : ''} onChange={(next) => onChange({ type: 'member_tier', value: next })} />
    case 'last_activity_at':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">最後の来店・購入の日</span>
          <DateField value={String(v.from ?? '')} onChange={(next) => onChange({ type: rule.type, value: { ...v, from: next } })} aria-label="最後の来店・購入の日の開始" className="w-48" />
          <span className="text-ink-faint text-sm">〜</span>
          <DateField value={String(v.to ?? '')} onChange={(next) => onChange({ type: rule.type, value: { ...v, to: next } })} aria-label="最後の来店・購入の日の終了" className="w-48" />
        </div>
      )
    case 'registered_at':
    case 'last_reaction_at':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">
            {rule.type === 'registered_at' ? '友だち登録日' : '最終反応日'}
          </span>
          <DateField
            value={String(v.from ?? '')}
            onChange={(next) => onChange({ type: rule.type, value: { ...v, from: next } })}
            aria-label={rule.type === 'registered_at' ? '友だち登録日の開始' : '最終反応日の開始'}
            className="w-48"
          />
          <span className="text-ink-faint text-sm">〜</span>
          <DateField
            value={String(v.to ?? '')}
            onChange={(next) => onChange({ type: rule.type, value: { ...v, to: next } })}
            aria-label={rule.type === 'registered_at' ? '友だち登録日の終了' : '最終反応日の終了'}
            className="w-48"
          />
        </div>
      )

    case 'support_mark': {
      const selected = Array.isArray(v.markIds) ? (v.markIds as string[]) : []
      return (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink text-sm font-semibold">対応マーク</span>
            <Select
              aria-label="マークの含め方"
              value={v.exclude ? 'exclude' : 'include'}
              onChange={(value) =>
                onChange({ type: rule.type, value: { ...v, exclude: value === 'exclude' } })
              }
              options={[
                { value: 'include', label: '選択したマークのいずれかに一致' },
                { value: 'exclude', label: '選択したマークを除外' },
              ]}
            />
          </div>
          <EntitySelect aria-label="条件の対応マーク" noun="対応マーク" size="full" candidatesStatus={pickStatus(marks)} values={selected}
            options=
            {marks.map((mark) =>({ ...entityOptionMetadata(mark), value:mark.id, label: mark.name, pill: supportMarkPill(mark) }))}
            onChange={(markIds) =>
                    onChange({
                      type: rule.type,
                      value: {
                        ...v,
                        markIds
                      }
                    })
                  }/>
        </>
      )
    }

    case 'friend_field': {
      const op = String(v.op ?? 'contains') as FieldOperator
      const needsText = op !== 'exists' && op !== 'not_exists'
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">友だち情報</span>
          <EntitySelect
            kind="friend_field" aria-label="友だち情報の項目"
            value={String(v.fieldId ?? '')}
            candidatesStatus={pickStatus(fields)}
            onChange={(value) => onChange({ type: rule.type, value: { ...v, fieldId: value } })}
            options={[{ value: '', label: '項目を選ぶ' }, ...fields.map((f) => ({ ...entityOptionMetadata(f), value: f.id, label: f.name }))]}
          />
          <Select
            aria-label="項目の比べ方"
            value={op}
            onChange={(value) => onChange({ type: rule.type, value: { ...v, op: value } })}
            options={FIELD_OPS.map((o) => ({ value: o.value, label: o.label }))}
          />
          {needsText && (
            <input
              value={String(v.text ?? '')}
              onChange={(e) => onChange({ type: rule.type, value: { ...v, text: e.target.value } })}
              aria-label="比べる値"
              className={inputClass}
            />
          )}
        </div>
      )
    }

    case 'scenario_subscribed':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">シナリオ購読</span>
          <EntitySelect kind="scenario"
            aria-label="購読中のシナリオ"
            value={String(rule.value ?? '')}
            candidatesStatus={pickStatus(scenarios)}
            onChange={(value) => onChange({ type: rule.type, value: value })}
            options={[{ value: '', label: 'シナリオを選ぶ' }, ...scenarios.map((sc) => ({ ...entityOptionMetadata(sc), value: sc.id, label: sc.name }))]}
          />
        </div>
      )

    case 'scenario_state':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">シナリオ</span>
          <EntitySelect kind="scenario"
            aria-label="シナリオ"
            value={String(v.scenarioId ?? '')}
            candidatesStatus={pickStatus(scenarios)}
            onChange={(value) => onChange({ type: rule.type, value: { ...v, scenarioId: value } })}
            options={[{ value: '', label: 'シナリオを選ぶ' }, ...scenarios.map((sc) => ({ ...entityOptionMetadata(sc), value: sc.id, label: sc.name }))]}
          />
          <Select
            aria-label="シナリオの状態"
            value={String(v.state ?? 'subscribed')}
            onChange={(value) => onChange({ type: rule.type, value: { ...v, state: value } })}
            options={SCENARIO_STATES.map((st) => ({ value: st.value, label: st.label }))}
          />
        </div>
      )

    case 'form_answered':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">回答フォーム</span>
          <EntityRemoteField kind="form" label="回答フォーム"
            value={String(rule.value ?? '')}
            emptyLabel="いずれかのフォームに回答した人"
            onChange={(value) => onChange({ type: rule.type, value })}
          />
        </div>
      )

    case 'reaction_state':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">反応状態</span>
          <Select
            aria-label="反応の種類"
            value={String(rule.value ?? 'reply_or_postback')}
            onChange={(value) => onChange({ type: rule.type, value: value })}
            options={REACTION_STATES.map((st) => ({ value: st.value, label: st.label }))}
          />
        </div>
      )

    case 'score_range': {
      /*
       * R247: 上下限の逆転は「書きかけ」と分け、両欄の近くに理由を示す。
       * 黙って落として全員対象にしない。保存は呼び出し側で止める。
       */
      const rangeIssue = findInvalidRangeIssue({ operator: 'AND', rules: [rule] })
      return (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink text-sm font-semibold">行動スコア</span>
            <TextField
              type="number"
              step={1}
              invalid={Boolean(rangeIssue)}
              value={typeof v.min === 'number' ? v.min : ''}
              onChange={(e) => onChange({ type: rule.type, value: { ...v, min: e.target.value === '' ? null : Number(e.target.value) } })}
              placeholder="下限なし"
              aria-label="行動スコアの下限"
            />
            <span className="text-ink-faint text-sm">点以上〜</span>
            <TextField
              type="number"
              step={1}
              invalid={Boolean(rangeIssue)}
              value={typeof v.max === 'number' ? v.max : ''}
              onChange={(e) => onChange({ type: rule.type, value: { ...v, max: e.target.value === '' ? null : Number(e.target.value) } })}
              placeholder="上限なし"
              aria-label="行動スコアの上限"
            />
            <span className="text-ink-faint text-sm">点以下</span>
          </div>
          {rangeIssue && (
            <p role="alert" className="text-danger text-xs">
              {rangeIssue}
            </p>
          )}
        </div>
      )
    }

    case 'is_following':
    case 'is_hidden':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink text-sm font-semibold">
            {rule.type === 'is_following' ? 'ブロック状態' : '表示状態'}
          </span>
          <Select
            aria-label={rule.type === 'is_following' ? '友だちの状態' : '一覧での表示'}
            value={rule.value === true ? 'true' : 'false'}
            onChange={(value) => onChange({ type: rule.type, value: value === 'true' })}
            options={rule.type === 'is_following'
              ? [
                { value: 'true', label: '友だちのまま（ブロックしていない）' },
                { value: 'false', label: 'ブロック中' },
              ]
              : [
                { value: 'false', label: '表示中の友だち' },
                { value: 'true', label: '非表示にした友だち' },
              ]}
          />
        </div>
      )

    case 'analytics_audience':
      return <span className="text-ink-faint text-xs">分析で作った一時対象者（この画面では編集できません）</span>

    case 'broadcast_link_clicked': {
      // 配信詳細の「押していない人へ追送」で来る条件。対象の配信を
      // この場で変えると「届いた人」の母集団も変わるので、ここでは
      // 編集させない（違う配信にしたいときは、その配信の詳細から開く）。
      const clicked = (rule.value as { clicked?: boolean } | null)?.clicked === true
      return (
        <span className="text-ink-faint text-xs">
          {clicked ? 'その配信の計測リンクを押した人' : 'その配信の計測リンクを押していない人'}（この画面では編集できません）
        </span>
      )
    }

    default:
      return <span className="text-ink-faint text-xs">この条件はこの画面では編集できません。条件を作った画面で直してください。</span>
  }
}

const RULE_KINDS: RuleKind[] = [
  { type: 'name', label: '名前', group: '友だちの情報', make: () => ({ type: 'name', value: { text: '', targets: ['display', 'real', 'system'] } }) },
  { type: 'private_memo', label: 'メモ', group: '友だちの情報', make: () => ({ type: 'private_memo', value: '' }) },
  { type: 'status_message', label: 'ステータスメッセージ', group: '友だちの情報', make: () => ({ type: 'status_message', value: '' }) },
  { type: 'registered_at', label: '友だち登録日', group: '友だちの情報', make: () => ({ type: 'registered_at', value: { from: '', to: '' } }) },
  { type: 'support_mark', label: '対応マーク', group: 'タグ・記入欄', feature: 'support_marks' as const, make: () => ({ type: 'support_mark', value: { markIds: [], exclude: false } }) },
  { type: 'tag_exists', label: 'タグ', group: 'タグ・記入欄', make: () => ({ type: 'tag_exists', value: '' }) },
  { type: 'friend_field', label: '友だち情報', group: 'タグ・記入欄', feature: 'friend_fields' as const, make: () => ({ type: 'friend_field', value: { fieldId: '', op: 'contains', text: '' } }) },
  { type: 'scenario_subscribed', label: 'シナリオ購読', group: '参加', make: () => ({ type: 'scenario_subscribed', value: '' }) },
  { type: 'scenario_state', label: 'シナリオ', group: '参加', make: () => ({ type: 'scenario_state', value: { scenarioId: '', state: 'subscribed' } }) },
  { type: 'form_answered', label: '回答フォーム', group: '行動', make: () => ({ type: 'form_answered', value: '' }) },
  { type: 'last_reaction_at', label: '最終反応日', group: '行動', make: () => ({ type: 'last_reaction_at', value: { from: '', to: '' } }) },
  { type: 'reaction_state', label: '反応状態', group: '行動', make: () => ({ type: 'reaction_state', value: 'reply_or_postback' }) },
  { type: 'score_range', label: '行動スコア', group: '行動', make: () => ({ type: 'score_range', value: { min: 30, max: 69 } }) },
  { type: 'visit_count', label: '来店の回数', group: '来店・購入', make: () => ({ type: 'visit_count', value: { min: 1 } }) },
  { type: 'purchase_amount', label: '購入の合計金額', group: '来店・購入', make: () => ({ type: 'purchase_amount', value: { min: 1 } }) },
  { type: 'last_activity_at', label: '最後の来店・購入の日', group: '来店・購入', make: () => ({ type: 'last_activity_at', value: { from: '', to: '' } }) },
  { type: 'member_tier', label: '会員ランク', group: '来店・購入', make: () => ({ type: 'member_tier', value: '' }) },
  { type: 'is_following', label: 'ブロック状態', group: '友だちの情報', make: () => ({ type: 'is_following', value: true }) },
  { type: 'is_hidden', label: '表示状態', group: '友だちの情報', make: () => ({ type: 'is_hidden', value: false }) },
]
