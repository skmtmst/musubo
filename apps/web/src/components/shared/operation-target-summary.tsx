'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import * as accountContext from '@/contexts/account-context'
import { loadLineAccounts } from '@/lib/line-accounts-cache'
import { DetailContent, DetailFields, DetailSection } from './detail-content'
import { deployEnvLabel } from '@/lib/deploy-info'
import { useRunningVersion } from '@/lib/use-running-version'

export type OperationAccountTarget = { id: string; name?: string | null; label?: string }
export type OperationStoreTarget = { id: string; name?: string | null }

type AccountContextSnapshot = ReturnType<typeof accountContext.useOptionalAccount>

/** 試験の部分モックや Provider 外でも壊れずに AccountContext を参照する。 */
function useOptionalAccountSafe(): AccountContextSnapshot {
  let hook: (() => AccountContextSnapshot) | undefined
  try { hook = accountContext.useOptionalAccount } catch { hook = undefined }
  if (typeof hook !== 'function') {
    try { hook = accountContext.useAccount } catch { hook = undefined }
  }
  if (typeof hook !== 'function') return null
  try { return hook() ?? null } catch { return null }
}

/** 操作先を呼び出し側から受け取り、現在選択中の別の対象で穴埋めしない。 */
export default function OperationTargetSummary({ accounts, allAccounts = false, showAccountCount = false, compactAccounts = false, showEnvironment = true, store, externalTarget }: {
  accounts: OperationAccountTarget[]
  allAccounts?: boolean
  showAccountCount?: boolean
  compactAccounts?: boolean
  showEnvironment?: boolean
  store?: OperationStoreTarget
  externalTarget?: { label: string; name?: string | null }
}) {
  const accountCtx = useOptionalAccountSafe()
  const contextNames = useMemo(() => {
    const map: Record<string, string> = {}
    if (Array.isArray(accountCtx?.accounts)) {
      for (const account of accountCtx.accounts) {
        if (account?.id && account.name?.trim()) map[account.id] = account.name.trim()
      }
    }
    // 選択中のアカウントの名前を使うのは、アカウントの一覧に名前が無い時だけ（一覧の名前が正）。
    if (accountCtx?.selectedAccount?.id && accountCtx.selectedAccount.name?.trim() && !map[accountCtx.selectedAccount.id]) {
      map[accountCtx.selectedAccount.id] = accountCtx.selectedAccount.name.trim()
    }
    return map
  }, [accountCtx?.accounts, accountCtx?.selectedAccount])
  const [names, setNames] = useState<Record<string, string>>({})
  const missingKey = JSON.stringify(
    accounts
      .filter(account => account.id && !account.name?.trim() && !contextNames[account.id])
      .map(account => account.id),
  )
  useEffect(() => {
    let active = true
    if (missingKey === '[]') return
    void Promise.resolve().then(() => loadLineAccounts()).then(response => {
      if (active && response.success) setNames(Object.fromEntries(response.data.map(account => [account.id, account.name])))
    }).catch(() => { if (active) setNames({}) })
    return () => { active = false }
  }, [missingKey])
  const version = useRunningVersion()
  const environment = deployEnvLabel(version.detail?.deploy_env)
    ?? (version.statusText === '確認中' ? '確認中' : '確認できません')
  const resolveName = (account: OperationAccountTarget) => account.name?.trim() || contextNames[account.id] || names[account.id]
  const accountNames = accounts.map(account => resolveName(account) || '名前を確認できません')
  return <DetailContent><DetailSection label="操作の対象"><DetailFields>
    {allAccounts ? <div><dt>LINEアカウント</dt><dd>すべてのLINEアカウント</dd></div> : null}
    {showAccountCount && !compactAccounts ? <div><dt>対象アカウント数</dt><dd>{accounts.some(account => !account.id) ? '確認できません' : `${accounts.length}件`}</dd></div> : null}
    {compactAccounts && accounts.length ? <div><dt>{accounts.length > 1 && accounts.every(account => account.id) ? `LINEアカウント（${accounts.length}件）` : 'LINEアカウント'}</dt><dd title={accountNames.join('、')}>{accountNames.slice(0, 5).map((name, index) => <Fragment key={`${accounts[index].id}:${index}`}>{index ? '、' : ''}<span>{name}</span></Fragment>)}{accountNames.length > 5 ? <>、<span>{`ほか${accountNames.length - 5}件`}</span></> : null}</dd></div> : null}
    {!compactAccounts && accounts.map((target, index) => { const account = { ...target, name: resolveName(target) }; return <div key={`${account.id}:${index}`}>
      <dt>{account.label ?? 'LINEアカウント'}</dt>
      <dd><span className={showAccountCount ? 'block min-w-0 break-all' : 'block min-w-0 truncate'} title={account.name?.trim() ? `${account.name}（${account.id}）` : account.id}>{account.name?.trim() || '名前を確認できません'}</span></dd>
    </div>})}
    {store ? <div><dt>店舗</dt><dd><span className="block min-w-0 truncate" title={store.name?.trim() ? `${store.name}（${store.id}）` : store.id}>{store.name?.trim() || '名前を確認できません'}</span></dd></div> : null}
    {externalTarget ? <div><dt>{externalTarget.label}</dt><dd><span className="block min-w-0 truncate" title={externalTarget.name?.trim() || undefined}>{externalTarget.name?.trim() || '名前を確認できません'}</span></dd></div> : null}
    {showEnvironment ? <div><dt>環境</dt><dd><span className="block min-w-0 truncate" title={environment}>{environment}</span></dd></div> : null}
  </DetailFields></DetailSection></DetailContent>
}
