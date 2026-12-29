'use client'

import { useEffect, useState } from 'react'
import { SETUP_PRECHECK_QUESTIONS, type SetupPrecheckAnswers } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { api } from '@/lib/api'
import { GuidePrecheck } from '@/v8/onboarding/public/guide-precheck/index'
import styles from './screen.module.css'

/**
 * 事前確認の答え（A01）。はじめにやることで答えた4つを見て、後から変えられる。
 * 答えは、はじめにやることの手順と選択肢にだけ使う。機能のオン・オフや左メニューは変えない。
 */
export default function SetupPrecheckAnswersCard({ accountId, canManage, lockedReason }: { accountId: string; canManage: boolean; lockedReason?: string }) {
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; answers: SetupPrecheckAnswers | null; error: string }>({ status: 'loading', answers: null, error: '' })
  const [reloadKey, setReloadKey] = useState(0)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    let current = true
    setState({ status: 'loading', answers: null, error: '' })
    api.accountSettings.getSetupPrecheck(accountId).then(result => {
      if (!current) return
      setState(result.success ? { status: 'ready', answers: result.data.answers, error: '' } : { status: 'error', answers: null, error: '事前確認の答えを読み込めませんでした。' })
    }).catch(caught => { if (current) setState({ status: 'error', answers: null, error: describeApiFailure(caught, '事前確認の答えの読み込み') }) })
    return () => { current = false }
  }, [accountId, reloadKey])
  const answers = state.answers
  return (
    <Card as="section" aria-label="事前確認の答え" layout="vertical" data-setup-precheck-answers="">
      <div className={styles.precheckHead}>
        <h2 className={styles.groupTitle}>事前確認の答え</h2>
        {state.status === 'ready' ? <Button size="compact" disabled={!canManage} disabledReason={!canManage ? lockedReason ?? '管理者に頼んでください' : undefined}
          onClick={() => setEditing(true)}>{answers ? '変更する' : '答える'}</Button> : null}
      </div>
      {state.status === 'loading' ? <ListState kind="loading" /> : state.status === 'error'
        ? <ListState kind="error" description={state.error} onRetry={() => setReloadKey(key => key + 1)} />
        : answers ? <dl className={styles.precheckList}>
          {SETUP_PRECHECK_QUESTIONS.map(question => (
            <div key={question.key} className={styles.precheckRow}>
              <dt>{question.short}</dt>
              <dd>{answers[question.key] ? question.yes : question.no}</dd>
            </div>
          ))}
        </dl> : <p className={styles.precheckEmpty}>まだ答えていません</p>}
      {editing ? <GuidePrecheck accountId={accountId} confirmLabel="保存する" onClose={() => setEditing(false)}
        onSaved={saved => { setEditing(false); setState({ status: 'ready', answers: saved, error: '' }) }} /> : null}
    </Card>
  )
}
