'use client'
import { countInterpolationTemplateCharacters, maskInterpolationTokensForValidation } from '@line-crm/shared'

import { missingInputsReason, requiredInputReason } from '@/lib/required-input-reason'
import { useFormErrors } from '@/lib/use-form-errors'
import { scrollMotion } from '@/components/shared/overlay-utils'
import { useStaffRole } from '@/lib/staff-role'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { notifySaved } from '@/components/shared/toast'
import { createPageReturnHref } from '@/components/shared/create-page'
import { useEffect, useRef, useState } from 'react'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { Play } from 'lucide-react'
import { validateImagemapMessage, type Folder, type MessageTemplateMediaDefinition } from '@line-crm/shared'
import { api } from '@/lib/api'
import { describeApiFailure, japaneseDetailOf } from '@/components/shared/api-error-message'
import { useFeatureAccess } from '@/lib/use-feature-access'
import { useAccount } from '@/contexts/account-context'
import { usePageTitle, usePageCrumbs } from '@/components/shell/page-chrome'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import { AttachmentRow } from '@/components/shared/file-drop'
import MediaSlot from '@/components/shared/media-slot'
import FolderSelect, { folderById, hostFolderCreate } from '@/components/shared/folder-select'
import HelpTip from '@/components/shared/help-tip'
import LinePreview from '@/components/shared/line-preview'
import Select from '@/components/shared/select'
import Toggle from '@/components/shared/toggle'
import { TextField } from '@/components/shared/text-field'
import { useHqInterpolation } from '@/components/shared/hq-interpolation-context'
import { HqInterpolationIssues } from '@/components/shared/hq-interpolation-issues'
import InterpolationInput from '@/components/shared/interpolation-input'
import { MessageBody } from '@/components/shared/message-insert-row'
import { TemplateEditFrame } from './frame'
import type { TemplateEditHost } from './host'
import { RICH_VIDEO_BUTTON_LABELS, richVideoContent, richVideoDraftIssue, videoPreviewFile, type RichVideoDraft, type RichVideoIssue } from './rich-video-core'
import { resolveInheritedFolder } from '@/v8/templates/public/folder-handoff/index'
import styles from './edit.module.css'
import videoStyles from './rich-video.module.css'
import { Field, FieldError } from '@/components/shared/form-controls'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import ImageFrame from '@/components/shared/image-frame'
import Notice from '@/components/shared/notice'
import { SettingsFormRow } from '@/components/shared/settings-form-card'

const emptyDraft: RichVideoDraft = {name:'',folderId:'',originalContentUrl:'',previewImageUrl:'',height:1040,buttonEnabled:true,actionLabel:'詳しく見る',actionUrl:'',altText:''}

export default function TemplateRichVideoEditor({ id = null, visual = false, initialFolder = null, initialFolderName = null, host, inFlightSaves: externalSaves }: { id?: string | null; visual?: boolean; initialFolder?: string | null; initialFolderName?: string | null; host?: TemplateEditHost; inFlightSaves?: Set<string> }) {
  const saveErrors = useSaveFormErrors()
  const router = useRouter()
  const { selectedAccountId, accounts } = useAccount()
  const role = useStaffRole()
  const hq = useHqInterpolation()
  const hqHost = Boolean(host && !host.composer)
  const scopeAccountId = hqHost ? null : selectedAccountId
  const featureAccess = useFeatureAccess('templates')
  const canMutate = host ? !host.readOnly : featureAccess
  usePageTitle(host?.composer ? null : id ? 'リッチビデオを編集' : 'リッチビデオを作る', !host?.composer)
  usePageCrumbs([{label:'ホーム',href:'/'},{label:'テンプレート',href:'/templates'}], !host)
  const [draft,setDraft] = useState<RichVideoDraft>(() => visual ? {...emptyDraft,name:'新メニュー紹介の動画',actionUrl:'https://example.com/new-menu',altText:'新メニューの動画が届きました'} : emptyDraft)
  const [folders,setFolders] = useState<Folder[]>([])
  const [folderState,setFolderState] = useState<{account: string; status: 'loading' | 'ready' | 'error'} | null>(null)
  const [folderRetry,setFolderRetry] = useState(0)
  const foldersReady = Boolean(host) || (folderState?.account === scopeAccountId && folderState.status === 'ready')
  const [error,setError] = useState('')
  const [issue,setIssue] = useState<RichVideoIssue | null>(null)
  const [localBusy,setBusy] = useState(false)
  const [savingMode, setSavingMode] = useState<'draft' | 'publish' | null>(null)
  const busy = localBusy || Boolean(host?.busy)
  const folderTouchedRef = useRef(false)
  const initialFolderAccountRef = useRef<string | null>(scopeAccountId)
  const inheritedFolderAppliedRef = useRef(false)
  if (initialFolderAccountRef.current === null && scopeAccountId !== null && !inheritedFolderAppliedRef.current) {
    initialFolderAccountRef.current = scopeAccountId
  } else if (initialFolderAccountRef.current !== null && scopeAccountId !== initialFolderAccountRef.current) {
    inheritedFolderAppliedRef.current = true
  }
  const media = useRef<MessageTemplateMediaDefinition[]>([])
  const baseUrl = useRef('')
  const [loading,setLoading] = useState(Boolean(id))
  const [loadFailed,setLoadFailed] = useState(false)
  const [loadRetry,setLoadRetry] = useState(0)
  const [needsImage,setNeedsImage] = useState(false)
  const [fileName,setFileName] = useState('')
  const [binding,setBinding] = useState<string | null>(null)
  const [savedId,setSavedId] = useState(id)
  const snapshotOf = (value: RichVideoDraft) => JSON.stringify(hqHost ? {...value,folderId:host!.folder} : value)
  const snapshot = snapshotOf(draft)
  const [clean,setClean] = useState(snapshot)
  const { leaveTarget,confirmLeave,cancelLeave,disarm,guarded } = useUnsavedGuard({dirty:snapshot !== clean,busy,subject:'リッチビデオの作成内容'})
  const generation = useRef(0)
  const saveLock = useRef<object | null>(null)
  const localSavesRef = useRef(new Set<string>())
  const inFlightSavesRef = { current: externalSaves ?? localSavesRef.current }
  const [loadedTargetKey, setLoadedTargetKey] = useState('')
  const targetKey = `${scopeAccountId ?? ''}:${id ?? ''}`
  const editVersion = useRef<{ expectedVersion: number; expectedDraftRevision: number } | null>(null)
  const patch = (next: Partial<RichVideoDraft>) => {setIssue(null);setDraft(current=>({...current,...next}))}
  /* H-18原文の再読込対策：入力が変わるたび呼ぶ側へ一時下書きを渡す。保存と同じ形。 */
  const richVideoDraftSnapshot = JSON.stringify([draft, media.current.map((item) => item.publicUrl)])
  useEffect(() => {
    if (!host?.onDraftChange) return
    try {
      host.onDraftChange({ kind: 'rich_video', name: draft.name, messageContent: JSON.stringify({ ...richVideoContent(draft), baseUrl: baseUrl.current }), media: [...media.current] })
    } catch { /* 組み立て不可の途中入力は通知しない */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [richVideoDraftSnapshot])

  useEffect(()=> {
    setFolders([])
    if (host || !scopeAccountId) return
    let cancelled = false
    const account = scopeAccountId
    setFolderState({account,status:'loading'})
    void api.folders.list('template',account).then(res=>{
      if(cancelled)return
      if(!res.success)throw new Error('folders unavailable')
      setFolders(res.data)
      setFolderState({account,status:'ready'})
      if (!id && !host && !inheritedFolderAppliedRef.current && account === initialFolderAccountRef.current) {
        inheritedFolderAppliedRef.current = true
        const matched = resolveInheritedFolder(res.data, initialFolder, initialFolderName)
        if (matched && !folderTouchedRef.current) {
          setDraft((current) => ({ ...current, folderId: matched.id }))
          setClean((prev) => snapshotOf({ ...(JSON.parse(prev) as RichVideoDraft), folderId: matched.id }))
        }
      }
    }).catch(()=>{if(!cancelled)setFolderState({account,status:'error'})})
    return ()=>{cancelled=true}
  },[scopeAccountId,Boolean(host),folderRetry])
  // アカウントを替えた後の動画・画像のアップロード結果を受け取らない。
  useEffect(()=>{generation.current++;saveLock.current=null;setBusy(false);setSavingMode(null);if(!id){setDraft(visual ? {...emptyDraft,name:'新メニュー紹介の動画',actionUrl:'https://example.com/new-menu',altText:'新メニューの動画が届きました'} : emptyDraft);setSavedId(null);setFileName('');setNeedsImage(false);setClean(snapshotOf(visual ? {...emptyDraft,name:'新メニュー紹介の動画',actionUrl:'https://example.com/new-menu',altText:'新メニューの動画が届きました'} : emptyDraft));setIssue(null);setError('')}},[scopeAccountId,id,visual])
  useEffect(()=> {
    const current = ++generation.current
    const currentTargetKey = `${scopeAccountId ?? ''}:${id ?? ''}`
    if (!id) {
      const initial = host?.initialContent
      if (initial?.kind === 'rich_video' || (initial?.kind === 'message' && initial.messageType === 'imagemap')) {
        try { const p = JSON.parse(initial.messageContent); if (p.video) { baseUrl.current = p.baseUrl; media.current = initial.kind === 'rich_video' ? [...initial.media] : []; const next: RichVideoDraft = {name:initial.name,folderId:'',originalContentUrl:p.video.originalContentUrl,previewImageUrl:p.video.previewImageUrl,height:p.baseSize.height,buttonEnabled:Boolean(p.video.externalLink),actionLabel:p.video.externalLink?.label??'詳しく見る',actionUrl:p.video.externalLink?.linkUri??'',altText:p.altText??''};setDraft(next);setClean(snapshotOf(next));setLoadedTargetKey(currentTargetKey);setLoading(false);return ()=>{generation.current++} } } catch (saveFailure) {
          const fieldFailure = saveErrors.capture(saveFailure)
 { if (!fieldFailure)

 setError('動画の中身を読み込めませんでした。') } }
      }
      setDraft(visual ? {...emptyDraft,name:'新メニュー紹介の動画',actionUrl:'https://example.com/new-menu',altText:'新メニューの動画が届きました'} : emptyDraft)
      media.current = []; baseUrl.current = ''; setBinding(null); setSavedId(null); setLoadedTargetKey(currentTargetKey); setLoading(false)
      return ()=>{generation.current++}
    }
    setLoading(true); setLoadFailed(false); setError(''); setSavedId(null)
    void api.templates.get(id).then(res=> {
      if(current !== generation.current)return
      if(!res.success)throw new Error('読み込めませんでした')
      editVersion.current = { expectedVersion: res.data.publishedVersion, expectedDraftRevision: res.data.draftRevision }
      const p=JSON.parse(res.data.messageContent)
      if(res.data.messageType !== 'imagemap' || !p.video || validateImagemapMessage({ ...p, altText: typeof p.altText === 'string' ? maskInterpolationTokensForValidation(p.altText) : p.altText }))throw new Error('リッチビデオではありません')
      const next: RichVideoDraft={name:res.data.name,folderId:res.data.folderId??'',originalContentUrl:p.video.originalContentUrl,previewImageUrl:p.video.previewImageUrl,height:p.baseSize.height,buttonEnabled:Boolean(p.video.externalLink),actionLabel:p.video.externalLink?.label??'詳しく見る',actionUrl:p.video.externalLink?.linkUri??'',altText:p.altText??''}
      setDraft(next);setClean(snapshotOf(next));setBinding(res.data.accountId??null);setSavedId(id);setLoadedTargetKey(currentTargetKey)
    }).catch(()=>{if(current===generation.current){setLoadedTargetKey(currentTargetKey);setLoadFailed(true);setError('読み込めませんでした。一覧から開き直してください。')}}).finally(()=>{if(current===generation.current)setLoading(false)})
    return ()=>{generation.current++}
  },[id,visual,scopeAccountId,loadRetry])

  const effectiveLoading = loading || Boolean(id && loadedTargetKey !== targetKey)

  const upload = async (file: File, image = false) => {
    const uploadKey = `upload:${scopeAccountId ?? 'host'}:${id ?? savedId ?? host?.targetId ?? 'new'}`
    if(!canMutate || (!hqHost && !selectedAccountId) || busy || effectiveLoading || inFlightSavesRef.current.has(uploadKey))return
    if(image ? !['image/jpeg','image/png'].includes(file.type) || file.size>1024*1024 : file.type!=='video/mp4' || file.size>200*1024*1024){setIssue({field:image?'preview':'video',message:image?'プレビュー画像はJPEG・PNG、1MBまでです。':'動画はMP4・200MBまでです。'});return}
    const current = generation.current
    inFlightSavesRef.current.add(uploadKey)
    setBusy(true);setError('')

    try {
      if (hqHost) {
        if (!host?.uploadRichVideo || !host.uploadRichVideoPreview) throw new Error('統括の動画取り込みを確認してください。')
        const uploadPreview = async (preview: File) => {
          const uploaded = await host.uploadRichVideoPreview!(preview)
          if (current !== generation.current) return
          media.current = [...media.current.filter(item => item.kind === 'video'), ...uploaded.media]
          baseUrl.current = String(uploaded.payload.baseUrl)
          patch({previewImageUrl:String(uploaded.payload.imageUrl),height:Number((uploaded.payload.baseSize as {height:number}).height)})
          setNeedsImage(false)
        }
        if (image) { await uploadPreview(file); return }
        const video = await host.uploadRichVideo(file)
        if (current !== generation.current) return
        media.current = [video]; baseUrl.current = ''
        patch({originalContentUrl:video.publicUrl ?? '',previewImageUrl:''});setFileName(file.name)
        try {
          const preview = await videoPreviewFile(file)
          if (current === generation.current) await uploadPreview(preview.file)
        } catch { if (current === generation.current) setNeedsImage(true) }
        return
      }
      const res=await api.broadcastMessageAssets.upload(file,selectedAccountId!)
      if(current!==generation.current)return
      if(!res.success)throw new Error(res.error||'アップロードできませんでした。時間をおいて、もう一度お試しください。')
      if(image){patch({previewImageUrl:res.data.url});setNeedsImage(false);return}
      patch({originalContentUrl:res.data.url,previewImageUrl:''});setNeedsImage(false);setFileName(file.name)
      try {
        const preview = await videoPreviewFile(file)
        if(current!==generation.current)return
        const uploaded = await api.broadcastMessageAssets.upload(preview.file,selectedAccountId!)
        if(current!==generation.current)return
        if(!uploaded.success)throw new Error('画像を追加してください')
        patch({previewImageUrl:uploaded.data.url,height:preview.height})
      } catch (saveFailure) {
        saveErrors.capture(saveFailure);
if(current===generation.current)setNeedsImage(true)}
    } catch(cause){
      const fieldFailure = saveErrors.capture(cause);
if(current===generation.current){ if (!fieldFailure)

setError(describeApiFailure(cause, '画像の登録')) }}
    finally{inFlightSavesRef.current.delete(uploadKey);if(current===generation.current)setBusy(false)}
  }
  const inputReason = effectiveLoading || loadFailed ? null : requiredInputReason([
    { label: 'テンプレート名', value: draft.name },
    { label: '動画', value: draft.originalContentUrl, select: true },
    { label: 'プレビュー画像', value: draft.previewImageUrl, select: true },
    { label: 'リンク先URL', value: !draft.buttonEnabled || draft.actionUrl },
    { label: '通知に出る文', value: draft.altText },
  ])
  /*
   * 押せる保存：必須が空でも主保存を押せ、押すと送らずに足りない欄を全部赤くして
   * 最初の欄へ移り、「保存できません。〜」を出す（共通の useFormErrors と Button の missingInput）。
   * 形式の誤り（URL・文字数・画像の組）は今までどおり保存の時に1つずつ知らせる（issue）。
   */
  const fields = useFormErrors()
  fields.define('name', 'テンプレート名', () => (draft.name.trim() ? null : 'テンプレート名を入力してください。'), { required: true })
  fields.define('video', '動画', () => (draft.originalContentUrl ? null : '動画を選んでください。'), { required: true })
  fields.define('preview', 'プレビュー画像', () => (!draft.originalContentUrl || draft.previewImageUrl ? null : 'プレビュー画像を選んでください。'), { required: true })
  fields.define('actionUrl', 'リンク先URL', () => (!draft.buttonEnabled || draft.actionUrl.trim() ? null : 'リンク先URLを入力してください。'), { required: true })
  fields.define('altText', '通知に出る文', () => (draft.altText.trim() ? null : '通知に出る文を入力してください。'), { required: true })
  const missingReason = inputReason ? missingInputsReason([
    { label: 'テンプレート名', value: draft.name },
    { label: '動画', value: draft.originalContentUrl, select: true },
    { label: 'プレビュー画像', value: !draft.originalContentUrl || draft.previewImageUrl, select: true },
    { label: 'リンク先URL', value: !draft.buttonEnabled || draft.actionUrl },
    { label: '通知に出る文', value: draft.altText },
  ]) : null
  const missingInput = { reason: missingReason, onPress: () => { setError(''); setIssue(null); fields.submit() } }
  const fieldProblem = (field: RichVideoIssue['field']) => fields.error(field) ?? (issue?.field === field ? issue.message : null)
  const mismatch = Boolean(id && !effectiveLoading && !loadFailed && binding !== selectedAccountId)
  const save = async (alsoSave = false, distribute = true) => {
    const activeTargetId = id ?? savedId
    const saveKey = `${scopeAccountId ?? 'host'}:${activeTargetId ?? host?.targetId ?? 'new'}`
    if(saveLock.current || inFlightSavesRef.current.has(saveKey) || !canMutate || busy || effectiveLoading || loadFailed || mismatch || (id && savedId !== id) || (!hqHost && !selectedAccountId))return
    const validation = richVideoDraftIssue(draft)
    if(validation){
      setError('');setIssue(validation)
      requestAnimationFrame(()=>{const element=document.getElementById(`rv-${validation.field}`);element?.focus();element?.scrollIntoView?.({block:'center',behavior: scrollMotion()})})
      return
    }
    const current = generation.current
    if (hqHost && host) {
      const content = {...richVideoContent(draft),baseUrl:baseUrl.current}
      if (!media.current.some(item => item.kind === 'video' && item.publicUrl === draft.originalContentUrl) || !media.current.some(item => item.publicUrl === draft.previewImageUrl) || validateImagemapMessage({ ...content, altText: maskInterpolationTokensForValidation(content.altText) })) {
        setError('統括の動画とプレビュー画像を取り込み直してください。');return
      }
      const lockToken = {}
      saveLock.current = lockToken;inFlightSavesRef.current.add(saveKey);setBusy(true);setSavingMode(distribute ? 'publish' : 'draft');setError('')
      try {
        const saved = await host.onSave({kind:'rich_video',name:draft.name.trim(),messageContent:JSON.stringify(content),media:[...media.current]},distribute)
        if (current === generation.current && saved !== false) {setClean(snapshot);disarm()}
      } catch (cause) { if (current === generation.current && !saveErrors.capture(cause))
 setError(japaneseDetailOf(cause) || '保存できませんでした。もう一度お試しください。') }
      finally {inFlightSavesRef.current.delete(saveKey);if(saveLock.current===lockToken)saveLock.current=null;if(current===generation.current&&saveLock.current===null){setBusy(false);setSavingMode(null)}}
      return
    }
    if (host?.composer && !alsoSave) {
      const initial = host.initialContent
      let content: ReturnType<typeof richVideoContent> | null = null
      if (initial?.kind === 'message') {
        try { content = JSON.parse(initial.messageContent) } catch (saveFailure) {
          saveErrors.capture(saveFailure) /* 保存済みの画像の組を読めない。 */ }
      }
      if (initial?.kind !== 'message' || !content?.video || content.video.originalContentUrl !== draft.originalContentUrl || content.video.previewImageUrl !== draft.previewImageUrl || content.baseSize.height !== draft.height) {
        setError('新しいリッチビデオを入れるには「テンプレートとしても保存する」にチェックを入れてください。');return
      }
      const lockToken = {}
      saveLock.current = lockToken;inFlightSavesRef.current.add(saveKey);setBusy(true);setError('')
      try {
        const inserted = await host.onSave({...initial,name:draft.name.trim(),messageContent:JSON.stringify({...content,altText:draft.altText.trim(),video:richVideoContent(draft).video})},false)
        if (current === generation.current && inserted !== false) disarm()
      } catch (saveFailure) {
        const fieldFailure = saveErrors.capture(saveFailure);
 if(current===generation.current){ if (!fieldFailure)

setError('この吹き出しに入れられませんでした。もう一度お試しください。') } }
      finally {inFlightSavesRef.current.delete(saveKey);if(saveLock.current===lockToken)saveLock.current=null;if(current===generation.current&&saveLock.current===null)setBusy(false)}
      return
    }
    const lockToken = {}
    saveLock.current=lockToken;inFlightSavesRef.current.add(saveKey);setBusy(true);setSavingMode('publish');setError('')
    try{
      const data = {category:'general',name:draft.name.trim(),folderId:draft.folderId||null,messageType:'imagemap',messageContent:JSON.stringify(richVideoContent(draft))}
      const res = activeTargetId ? await api.templates.update(activeTargetId,{...data,...editVersion.current}) : await api.templates.create({...data,accountId:selectedAccountId!})
      if(current !== generation.current)return
      if(!res.success)throw new Error(res.error||'保存できませんでした。時間をおいて、もう一度お試しください。')
      editVersion.current = { expectedVersion: res.data.publishedVersion, expectedDraftRevision: res.data.draftRevision }
      setSavedId(res.data.id)
      if (host?.composer) {
        const saved = await api.templates.get(res.data.id)
        if(current !== generation.current)return
        if (!saved.success) throw new Error('保存した動画を確認できませんでした。もう一度お試しください。')
        const inserted = await host.onSave({kind:'message',name:draft.name.trim(),messageType:'imagemap',messageContent:saved.data.messageContent}, alsoSave)
        if (inserted === false) return
      }
      setClean(snapshot);
      if (host) disarm()
      else { notifySaved(); if (!id) { disarm(); router.push(createPageReturnHref('/templates', res.data.id)) } }
    }catch(cause){
      const fieldFailure = saveErrors.capture(cause);
if(current===generation.current){ if (!fieldFailure)

setError(describeApiFailure(cause, '保存')) }}
    finally{inFlightSavesRef.current.delete(saveKey);if(saveLock.current===lockToken)saveLock.current=null;if(current===generation.current&&saveLock.current===null){setBusy(false);setSavingMode(null)}}
  }
  const activeHostMode = hqHost ? (savingMode ?? host?.savingMode ?? null) : null
  const hostOrLocalBusy = busy || Boolean(host?.busy)
  const draftBusy = hostOrLocalBusy && activeHostMode === 'draft'
  const primaryBusy = hqHost
    ? (hostOrLocalBusy && (activeHostMode === 'publish' || (activeHostMode === null && host?.savingMode !== 'draft')))
    : (busy && savingMode === 'publish')
  const fieldError=(field:RichVideoIssue['field'])=>fieldProblem(field)?<FieldError id={`rv-${field}-error`}>{fieldProblem(field)}</FieldError>:null
  const accountName=accounts.find(a=>a.id===selectedAccountId)?.name??'公式アカウント'
  const phone=<LinePreview title={null} note="リッチビデオの見え方" accountName={accountName}>
    <div className={styles.assetRow}><span className={styles.assetAvatar} aria-hidden="true">{accountName.slice(0,1)}</span><div className={videoStyles.bubble}>
      <div className={videoStyles.video}>{draft.previewImageUrl ? <video src={draft.originalContentUrl} poster={draft.previewImageUrl} controls playsInline aria-label="動画のプレビュー"/> : <span className={videoStyles.play}><Play size={20} aria-hidden="true"/></span>}</div>
      {draft.buttonEnabled?<span className={videoStyles.action}>{draft.actionLabel}</span>:null}
    </div></div>
  </LinePreview>
  const side=(inDialog:boolean)=><><h2 className={styles.previewHead}>届き方</h2><div className={inDialog ? styles.previewDialog : styles.phone}>{phone}</div></>
  return <SaveErrorScope errors={saveErrors}><>
    <TemplateEditFrame inputReason={inputReason} missingInput={missingInput} composerHost={host ? { ...host, busy: busy || effectiveLoading || Boolean(host.busy), onCancel: () => guarded(host.onCancel) } : undefined} onComposerInsert={(alsoSave)=>void save(alsoSave)} boardId={hqHost?'Ni0V8':'oIFk7'} title={id?'リッチビデオを編集':'リッチビデオを作る'} description={host?.description ?? 'トーク画面で自動で流れる動画。見終わったらボタンで案内'} side={side}
      band={!canMutate && role ? <ReadOnlyNotice />:undefined}
      footerActions={canMutate?<>{hqHost && host ? <Button disabled={busy} onClick={()=>guarded(host.onCancel)}>キャンセル</Button> : <Button href="/templates">キャンセル</Button>}{hqHost?<Button key={`draft:${targetKey}`} widthReserve="idle" busy={draftBusy} busyLabel="保存中…" onClick={()=>save(false,false)} disabled={busy||effectiveLoading||loadFailed}>下書きを保存</Button>:null}<Button key={`save:${targetKey}`} variant="primary" widthReserve="idle" onClick={()=>save()} disabled={busy||effectiveLoading||loadFailed||mismatch||(!hqHost&&!selectedAccountId)} missingInput={missingInput} busy={primaryBusy} busyLabel="保存中…">{hqHost?host?.primaryLabel??'保存して配る':'保存する'}</Button></>:undefined}>
      {host?.notice}
      {error?<Notice tone="danger" action={loadFailed && id ? <Button size="compact" onClick={()=>setLoadRetry(count=>count+1)}>もう一度読み込む</Button> : undefined}>{error}</Notice>:null}
      {mismatch?<Notice tone="info" role="status">このテンプレートのLINEアカウントに切り替えてから保存してください。</Notice>:null}
      {effectiveLoading?<p className="text-body" role="status">読み込み中…</p>:null}
      <Card layout="vertical" contentPadding="var(--tpl-section-pad)" gap="var(--polish-space-card)"><h2 className={styles.cardTitle}>名前とフォルダ</h2><SettingsFormRow layout="name-folder"><div className={styles.field}><Field label="テンプレート名" htmlFor="rv-name" requirement={{ required: true }}><SaveErrorField names={["name","draft.name"]}><TextField {...fields.bind('name')} id="rv-name" aria-required="true" invalid={Boolean(fieldProblem('name'))} aria-describedby={fieldProblem('name')?'rv-name-error':undefined} value={draft.name} onChange={e=>patch({name:e.target.value})} disabled={!canMutate||busy||effectiveLoading||loadFailed}/></SaveErrorField>{fieldError('name')}</Field></div><div className={styles.field}><Field label="フォルダ" htmlFor="rv-folder">{canMutate?<SaveErrorField names={["folderId","draft.folderId","folder_id","draft.folder_id"]}><FolderSelect size="full" id="rv-folder" aria-label="フォルダ" value={hqHost?host!.folder:draft.folderId} onChange={hqHost?host!.onFolderChange:value=>{folderTouchedRef.current=true;patch({folderId:value})}} folders={hqHost?host!.folders:foldersReady?folders.map(folderById):[]} onCreate={hqHost?hostFolderCreate(host!):undefined} disabled={busy||effectiveLoading||loadFailed||!foldersReady}/></SaveErrorField>:<span className="text-body">{hqHost?host!.folders.find(f=>f.value===host!.folder)?.label??'未分類':foldersReady?(folders.find(f=>f.id===draft.folderId)?.name??'未分類'):'—'}</span>}{!host && folderState?.account === scopeAccountId && folderState.status === 'error' ? <Notice tone="danger">フォルダを読み込めませんでした。 <Button variant="text" size="inline" onClick={() => setFolderRetry(value => value + 1)}>もう一度読み込む</Button></Notice> : null}</Field></div></SettingsFormRow></Card>
      <Card layout="vertical" contentPadding="var(--tpl-section-pad)" gap="var(--polish-space-card)"><div className={styles.cardHead}><h2 className={styles.cardTitle}>動画</h2><p className={styles.cardNote}>縦長・横長・正方形のどれでも。トーク画面では自動で流れます</p></div>
        <div id="rv-video" tabIndex={-1} {...fields.bind('video')}>{canMutate && !loadFailed ? <SaveErrorField names={["originalContentUrl","draft.originalContentUrl","original_content_url","draft.original_content_url"]}><MediaSlot kind="video" title="動画を追加" value={draft.originalContentUrl||null} valueName={fileName||undefined} accept="video/mp4" maxBytes={200 * 1024 * 1024} limitText="1ファイル200メガバイト以内・MP4・縦長 / 横長 / 正方形" busy={busy} error={fieldProblem('video')??undefined} disabled={effectiveLoading||mismatch} onFile={file=>void upload(file)} onRemove={()=>{patch({originalContentUrl:'',previewImageUrl:''});setFileName('');setNeedsImage(false);media.current=[];baseUrl.current=''}}/></SaveErrorField>:null}</div>
        {fileName?<AttachmentRow name={fileName} meta={draft.previewImageUrl?'プレビュー画像も作りました':'プレビュー画像を追加してください'}/>:null}
        {(needsImage || Boolean(fieldProblem('preview')))?<div id="rv-preview" tabIndex={-1} className={videoStyles.previewSlot} {...fields.bind('preview')}>{canMutate?<SaveErrorField names={["previewImageUrl","draft.previewImageUrl","preview_image_url","draft.preview_image_url"]}><ImageFrame title="プレビュー画像を追加" previewAlt="動画のプレビュー画像" value={draft.previewImageUrl||null} accept="image/png,image/jpeg" maxBytes={1 * 1024 * 1024} error={fieldProblem('preview')??undefined} disabled={busy||effectiveLoading||mismatch} onFile={file=>void upload(file,true)}/></SaveErrorField>:fieldError('preview')}{needsImage?<p className={styles.cardNote}>動画から画像を作れませんでした。動画と同じ縦横比の JPEG・PNG（1MBまで）を入れてください。</p>:null}</div>:null}
      </Card>
      <Card layout="vertical" contentPadding="var(--tpl-section-pad)" gap="var(--polish-space-card)"><div className={styles.toggleRow}><h2 className={styles.cardTitle}>見終わったあとのボタン</h2><HelpTip label="見終わったあとのボタンの説明">動画の再生が終わったあとに、リンクを開くボタンを出します。</HelpTip><span className={styles.spacer}/><span className={styles.toggleLabelSmall}>{draft.buttonEnabled?'出す':'出さない'}</span>{canMutate?<SaveErrorField names={["buttonEnabled","draft.buttonEnabled","button_enabled","draft.button_enabled"]}><Toggle checked={draft.buttonEnabled} label="見終わったあとのボタンを出す" onChange={value=>patch({buttonEnabled:value})} disabled={busy||effectiveLoading||loadFailed}/></SaveErrorField>:null}</div>
        {draft.buttonEnabled?<SettingsFormRow layout="columns"><div className={styles.field}><Field label="ボタンの文字" htmlFor="rv-label">{canMutate?<SaveErrorField names={["actionLabel","draft.actionLabel","action_label","draft.action_label"]}><Select size="full" id="rv-label" aria-label="ボタンの文字" value={draft.actionLabel} onChange={value=>patch({actionLabel:value})} options={RICH_VIDEO_BUTTON_LABELS.map(label=>({value:label,label}))} disabled={busy||effectiveLoading||loadFailed}/></SaveErrorField>:<span className="text-body">{draft.actionLabel}</span>}</Field></div><div className={styles.field}><Field label="リンク先URL" htmlFor="rv-actionUrl"><SaveErrorField names={["actionUrl","draft.actionUrl","action_url","draft.action_url"]}><TextField {...fields.bind('actionUrl')} id="rv-actionUrl" type="url" invalid={Boolean(fieldProblem('actionUrl'))} aria-describedby={fieldProblem('actionUrl')?'rv-actionUrl-error':undefined} value={draft.actionUrl} onChange={e=>patch({actionUrl:e.target.value})} placeholder="https://…" disabled={!canMutate||busy||effectiveLoading||loadFailed}/></SaveErrorField>
{fieldError('actionUrl')}</Field></div></SettingsFormRow>:null}
      </Card>
      <Card layout="vertical" contentPadding="var(--tpl-section-pad)" gap="var(--polish-space-card)"><div className={styles.toggleRow}><h2 className={styles.cardTitle}>通知に出る文（代わりの文）</h2><HelpTip label="通知に出る文の説明">通知やトーク一覧に、動画の代わりに出る文です。</HelpTip></div><div {...fields.bind('altText')}><MessageBody><SaveErrorField names={["altText","draft.altText","alt_text","draft.alt_text"]}><InterpolationInput interpolation={hq?.interpolation} accountId={hq ? hq.accountId : host?.composer?.accountId ?? (id ? binding : scopeAccountId)} permissionKey={String(canMutate)} surface={hq?.surface ?? "template"} countCharacters={countInterpolationTemplateCharacters} singleLine rows={1} lockedReason={hqHost && !hq?.accountId ? '配る先のお店を選んでから差し込みを選んでください。' : undefined} aria-required="true" id="rv-altText" aria-invalid={Boolean(fieldProblem('altText')) || undefined} aria-describedby={fieldProblem('altText')?'rv-altText-error':undefined} aria-label="通知に出る文" value={draft.altText} onValueChange={altText=>patch({altText})} maxLength={1500} disabled={!canMutate||busy||effectiveLoading||loadFailed}/></SaveErrorField><HqInterpolationIssues value={draft.altText} /></MessageBody></div>{fieldError('altText')}</Card>
    </TemplateEditFrame>
    <UnsavedLeaveDialog open={leaveTarget !== null} subject="リッチビデオの変更" onConfirm={confirmLeave} onCancel={cancelLeave}/>
  </></SaveErrorScope>
}
