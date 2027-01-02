'use client'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { useListUrlValue } from '@/components/shared/list-url-state'
import { useEffect, useRef, useState } from 'react'
import type { HqFriendAttributeDetail, HqTemplateReceivedVersion } from '@line-crm/shared'
import { hqFriendAttributesApi as api, type HqAttributePreflight, type HqAttributeDistributionResult, type HqAttributeResolution } from '@/lib/hq-friend-attributes-api'
import type { DistributionMode, DistributionResult, Preflight } from '@/lib/hq-templates-api'
import { PageFrame } from '@/components/templates/page-frame'
import Button from '@/components/shared/button'
import Select from '@/components/shared/select'
import SavedDistributionDialog from './saved-distribution-dialog'
import { accountsInFolder, distributionFolderRows, DistributionFolderPanel, useDistributionFolders } from './distribution-accounts'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import DistributionWindowFlow from './distribution-window-flow'
import type { WindowAccount } from './distribution-window-steps'
import { choiceKey } from './definition'

const runKey = (id: string) => `lh_hq_attribute_distribution:${id}`

/** 統括のひな形と同じ「アカウントへ配る」窓（Pen hq-distribute-popup 配る⑤ m0vja）。選ぶ→確かめる→配る→結果をつなぐ。 */
export default function AttributeDistribution({ detail, saved = false, canEdit = true, onClose }: { detail: HqFriendAttributeDetail; saved?: boolean; canEdit?: boolean; onClose: () => void }) {
  const [stage, setStage] = useState<'saved' | 'accounts' | 'confirm' | 'result'>(saved ? 'saved' : 'accounts')
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string }> | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [search, setSearch] = useListUrlValue('q', '')
  const [filter, setFilter] = useListUrlValue('filter', 'all')
  const folders = useDistributionFolders(true)
  const [received, setReceived] = useState<HqTemplateReceivedVersion[] | null>(null)
  const [receivedFailed, setReceivedFailed] = useState(false)
  const [preflight, setPreflight] = useState<HqAttributePreflight | null>(null)
  const [choices, setChoices] = useState<Record<string, HqAttributeResolution['mode']>>({})
  const [result, setResult] = useState<HqAttributeDistributionResult | null>(null)
  const [pendingRun, setPendingRun] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  const lock = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void api.accounts().then((rows) => { if (alive.current) setAccounts(rows) }, () => { if (alive.current) setError('アカウントを読み込めませんでした。開き直してください。') })
    void api.receivedVersions(detail.template.id).then((rows) => { if (alive.current) setReceived(rows) }, () => { if (alive.current) setReceivedFailed(true) })
    const run = window.sessionStorage.getItem(runKey(detail.template.id))
    if (run) {
      setPendingRun(run); setStage('result'); setBusy(true); lock.current = true
      void api.result(detail.template.id, run).then((next) => {
        if (next.runId !== run) throw new Error('配布番号が一致しません。結果を再確認してください。')
        if (alive.current) setResult(next)
      }).catch((cause) => { if (alive.current) setError((describeApiFailure(cause, '読み込み', { scope: 'hq' }))) })
        .finally(() => { lock.current = false; if (alive.current) setBusy(false) })
    }
    return () => { alive.current = false }
  }, [detail.template.id])
  useEffect(() => { if (stage !== 'confirm') return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [stage])
  const perform = async (action: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try { await action() } catch (cause) { if (alive.current) setError((describeApiFailure(cause, '読み込み', { scope: 'hq' }))) }
    finally { lock.current = false; if (alive.current) setBusy(false) }
  }
  const refresh = (run = pendingRun) => perform(async () => {
    if (!run) return
    const next = await api.result(detail.template.id, run)
    if (next.runId !== run) throw new Error('配布番号が一致しません。結果を再確認してください。')
    if (alive.current) setResult(next)
  })
  const check = (ids: string[]) => perform(async () => {
    if (!canEdit || !ids.length) return
    const checked = await api.preflight(detail.template.id, ids)
    if (!alive.current) return
    setSelected(ids); setPreflight(checked); setChoices({}); setResult(null); setPendingRun(null); setStage('confirm'); setNow(Date.now())
  })
  const expiry = preflight ? Date.parse(preflight.expiresAt) : NaN
  const expired = !Number.isFinite(expiry) || expiry <= now
  const resolutions: HqAttributeResolution[] = preflight?.stores.flatMap((store) => store.items.map((item) => ({ accountId: store.accountId, sourceId: item.sourceId, mode: item.duplicate ? choices[choiceKey(store.accountId, item.sourceId)] : 'create' }))) ?? []
  const valid = Boolean(preflight?.stores.length) && preflight!.stores.every((store) => store.items.length > 0 && store.items.every((item) => item.allowedModes.includes(item.duplicate ? choices[choiceKey(store.accountId, item.sourceId)] : 'create')))
  const run = () => perform(async () => {
    if (!canEdit || !preflight || !valid || expired || pendingRun) return
    const id = preflight.preflightId
    // 結果不明では同じ配布をPOSTし直さない。GETだけで復元する。
    window.sessionStorage.setItem(runKey(detail.template.id), id)
    setPendingRun(id); setStage('result')
    try {
      const next = await api.distribute(detail.template.id, id, resolutions)
      if (next.runId !== id) throw new Error('配布番号が一致しません。')
      if (alive.current) setResult(next)
    } catch (cause) {
      try { const next = await api.result(detail.template.id, id); if (next.runId !== id) throw cause; if (alive.current) setResult(next) }
      catch { throw new Error('配った結果を確認できません。結果を再確認してください。確認できるまで再配布しません。') }
    }
  })
  const close = () => { if (busy) return; if (!pendingRun || result && result.status !== 'running') window.sessionStorage.removeItem(runKey(detail.template.id)); onClose() }
  if (!canEdit) return <PageFrame kind="wizard"><ReadOnlyNotice >閲覧のみで見ています。変える操作は管理者に頼んでください。</ReadOnlyNotice><Button onClick={close}>一覧へ</Button></PageFrame>
  if (stage === 'saved') return <SavedDistributionDialog accounts={accounts ?? []} folders={folders} selected={selected} onChange={setSelected} filter={filter} onFilter={setFilter} search={search} onSearch={setSearch} received={received} receivedFailed={receivedFailed} busy={busy} error={error} onLater={close} onDistribute={() => void check(selected)} />
  const visible = accountsInFolder(accounts ?? [], filter, folders.membership).filter((account) => account.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const folderRows = distributionFolderRows({ accounts: accounts ?? [], ...folders, selected, onChange: setSelected, disabled: busy || stage !== 'accounts' })
  const accountOf = (id: string): WindowAccount => ({ id, name: accounts?.find((account) => account.id === id)?.name ?? preflight?.stores.find((store) => store.accountId === id)?.accountName ?? id, folder: folders.membership?.get(id)?.folder })
  const receivedOf = (id: string) => {
    if (receivedFailed) return { label: '配布状況を確認できません', tone: 'neutral' as const }
    const row = received?.find((item) => item.accountId === id)
    if (!received) return null
    return !row || row.targetVersion.version == null ? { label: '未配布', tone: 'neutral' as const } : { label: `版${row.targetVersion.version}を配布済み`, tone: 'info' as const }
  }
  /* 窓の表は統括のひな形と同じ形。友だち情報欄・対応マークは上書き・別名で作る（配らないは選べる店だけ）。 */
  const windowPreflight: Preflight | null = preflight ? { ...preflight, stores: preflight.stores.map((store) => ({ ...store, items: store.items.map((item) => ({ ...item, allowedModes: item.allowedModes.filter((mode): mode is DistributionMode => mode !== 'skip') })) })) } : null
  const mainItem = (accountId: string) => preflight?.stores.find((store) => store.accountId === accountId)?.items[0]
  const storeMode = (accountId: string) => { const item = mainItem(accountId); return item ? (choices[choiceKey(accountId, item.sourceId)] ?? '') as DistributionMode | '' : '' }
  const duplicateKeys = preflight?.stores.flatMap((store) => store.items.filter((item) => item.duplicate).map((item) => ({ key: choiceKey(store.accountId, item.sourceId), allowed: item.allowedModes }))) ?? []
  const bulkValues = [...new Set(duplicateKeys.map((row) => choices[row.key] ?? ''))]
  const bulkMode = (bulkValues.length === 1 && (bulkValues[0] === 'overwrite' || bulkValues[0] === 'alias') ? bulkValues[0] : '') as '' | DistributionMode
  return <DistributionWindowFlow title={`アカウントへ配る：${detail.template.name}`}
    stage={stage === 'accounts' ? 'accounts' : stage === 'confirm' ? 'duplicates' : 'result'} busy={busy} error={error || undefined}
    accounts={visible.map((account) => accountOf(account.id))} accountsLoading={accounts === null && !error} accountOf={accountOf}
    selected={selected} onSelected={setSelected} search={search} onSearch={setSearch}
    folders={folderRows.length > 1 ? <DistributionFolderPanel rows={folderRows} activeId={filter} onSelect={setFilter} failed={Boolean(folders.failed)} /> : undefined}
    collapsedFolders={folderRows.length > 1 ? <Select aria-label="アカウントのフォルダ" label="フォルダ" value={filter} onChange={setFilter} options={folderRows.map((row) => ({ value: row.id, label: row.label }))} /> : undefined}
    received={receivedOf}
    itemLabel={(id) => mainItem(id)?.name ?? detail.template.name}
    preflight={windowPreflight} choices={choices as Record<string, DistributionMode>} onChoice={(key, mode) => setChoices((current) => ({ ...current, [key]: mode }))}
    storeMode={storeMode} onStoreMode={(accountId, mode) => { const item = mainItem(accountId); if (item) setChoices((current) => ({ ...current, [choiceKey(accountId, item.sourceId)]: mode })) }}
    bulkMode={bulkMode} onBulk={(mode) => { if (!mode) return; setChoices((current) => ({ ...current, ...Object.fromEntries(duplicateKeys.filter((row) => row.allowed.includes(mode)).map((row) => [row.key, mode])) })) }}
    expired={stage === 'confirm' && expired} resolvable={valid} pendingRun={stage === 'confirm' ? pendingRun : null} result={result as DistributionResult | null}
    onCheck={(ids) => void check(ids)} onBack={() => { setPreflight(null); setStage('accounts') }} onRun={() => void run()} onRecheckResult={() => void refresh()} onClose={close} />
}
