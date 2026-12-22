import { tapActionDef, tapActionFromUri } from './tap-actions'
import type {
  BroadcastBubble,
  BroadcastBubbleType,
  BroadcastMessageAsset,
  BroadcastMessageButton,
} from '@/lib/api'
import {
  validateImagemapMessage,
  convertBroadcastAsset,
  isBroadcastAssetKind,
  type BroadcastAssetKind,
  type TapExtras,
} from '@line-crm/shared'
import {
  serializeMessageKind,
  emptyMessageKindState,
  type MessageKind,
  type MessageKindState,
} from '@/components/scenarios/message-kind-fields'

export interface BroadcastTemplateOption {
  senderId?: string | null;
  id: string
  name: string
  category: string
  messageType: string
  messageContent: string
  /** 置き場。未分類は null。選択窓のフォルダ絞り込みに使う（IDEA-11）。 */
  folderId?: string | null
  /** 持ち主のLINEアカウント。アカウント切替で持ち主を追跡するために残す。 */
  accountId?: string | null
  carouselTapLimitMode?: string
  carouselTapLimitText?: string | null
  carouselActions?: unknown | null
  usageCount?: number
  updatedAt?: string
}

function bubbleId(): string {
  return crypto.randomUUID()
}

export function messageTemplateToBubble(template: BroadcastTemplateOption): BroadcastBubble | null {
  if (template.messageType === 'text') {
    return {
      id: bubbleId(),
      type: 'text',
      content: { text: template.messageContent, templateId: template.id, templateName: template.name },
    }
  }

  if (template.messageType === 'image' || template.messageType === 'video') {
    try {
      const image = JSON.parse(template.messageContent) as {
        originalContentUrl?: string
        previewImageUrl?: string
      }
      if (!image.originalContentUrl) return null
      return {
        id: bubbleId(),
        type: template.messageType,
        content: {
          originalContentUrl: image.originalContentUrl,
          previewImageUrl: image.previewImageUrl ?? image.originalContentUrl,
          templateId: template.id,
          templateName: template.name,
        },
      }
    } catch {
      return null
    }
  }


  if (template.messageType === 'carousel') {
    try {
      const columns = JSON.parse(template.messageContent)
      if (!Array.isArray(columns) || !columns.length) return null
      return { id: bubbleId(), type: 'carousel', content: { columnsJson: template.messageContent, templateId: template.id, templateName: template.name, carouselActions: template.carouselActions, tapLimitMode: template.carouselTapLimitMode ?? 'none', tapLimitText: template.carouselTapLimitText ?? '' } }
    } catch { return null }
  }
  if (['audio', 'sticker', 'location'].includes(template.messageType)) {
    try {
      const content = JSON.parse(template.messageContent)
      const state = emptyMessageKindState()
      if (template.messageType === 'audio') state.audio = { originalContentUrl: String(content.originalContentUrl ?? ''), duration: String(Number(content.duration) / 1000) }
      if (template.messageType === 'sticker') state.sticker = { packageId: String(content.packageId ?? ''), stickerId: String(content.stickerId ?? '') }
      if (template.messageType === 'location') state.location = { title: String(content.title ?? ''), address: String(content.address ?? ''), latitude: String(content.latitude ?? ''), longitude: String(content.longitude ?? '') }
      return { id: bubbleId(), type: template.messageType as BroadcastBubbleType, content: { state, templateId: template.id, templateName: template.name } }
    } catch { return null }
  }

  if (template.messageType === 'imagemap') {
    try {
      const parsed = JSON.parse(template.messageContent)
      if (parsed.video) return { id: bubbleId(), type: 'rich_video', content: { ...parsed, templateId: template.id, templateName: template.name } }
      const p = parsed as {baseUrl:string;baseSize:{width:number;height:number};altText?:string;actions:Array<{type:string;area:Record<string,number>;linkUri?:string;text?:string;tapExtras?:TapExtras}>}
      return {id:bubbleId(),type:'rich_message',content:{assetId:template.id,assetName:template.name,imageUrl:`${p.baseUrl}/1040`,baseUrl:p.baseUrl,baseSize:p.baseSize,description:p.altText,coordinateUnit:'px',tapAreas:p.actions.map(a=>({...a.area,actionType:a.type,uri:a.linkUri,text:a.text,...(a.tapExtras?{tapExtras:a.tapExtras}:{})}))}}
    } catch { return null }
  }

  if (template.messageType === 'flex') {
    try {
      JSON.parse(template.messageContent)
      return {
        id: bubbleId(),
        type: 'flex',
        content: {
          flexJson: template.messageContent,
          templateId: template.id,
          templateName: template.name,
        },
      }
    } catch {
      return null
    }
  }

  return null
}

export function contentTemplateToBubble(asset: BroadcastMessageAsset): BroadcastBubble {
  // 質問の押下は公開版へ固定する。下書きの選択肢と公開版の番号を混ぜない。
  const payload = asset.kind === 'research' ? asset.publishedPayload ?? asset.payload : asset.payload
  return {
    id: bubbleId(),
    type: asset.kind,
    content: { ...payload, assetId: asset.id, assetName: asset.name, ...(asset.kind === 'research' ? { assetVersion: asset.publishedVersion, ...(asset.publishedVersion === 0 ? { assetId: '' } : {}) } : {}) },
  }
}

export function bubbleLegacyMessage(bubble: BroadcastBubble): {
  messageType: BroadcastMessageKind
  messageContent: string
} {
  if (bubble.type === 'text') {
    return { messageType: 'text', messageContent: String(bubble.content.text ?? '') }
  }
  if (bubble.type === 'image') {
    return { messageType: 'image', messageContent: JSON.stringify(bubble.content) }
  }
  if (bubble.type === 'flex') {
    return { messageType: 'flex', messageContent: String(bubble.content.flexJson ?? '') }
  }
  if (bubble.type === 'rich_video') return { messageType: 'imagemap', messageContent: JSON.stringify(bubble.content) }
  if (bubble.type === 'video') {
    return { messageType: 'video', messageContent: JSON.stringify(bubble.content) }
  }
  if (bubble.type === 'carousel') {
    // 中身そのもの（columns の配列）を渡す。テンプレートを消したあとも送れる。
    return { messageType: 'carousel', messageContent: String(bubble.content.columnsJson ?? '') }
  }
  if (KIND_FIELD_TYPES.has(bubble.type)) {
    // シナリオと同じ並べ方に直す。書けていなければ空（保存前に validate が止める）。
    const state = bubble.content.state as MessageKindState | undefined
    const json = state ? serializeMessageKind(bubble.type as MessageKind, state) : null
    return { messageType: bubble.type as BroadcastMessageKind, messageContent: json ?? '' }
  }
  if (isBroadcastAssetKind(bubble.type)) {
    /*
     * 配信用素材は、LINE へそのまま渡せる種別へ明示的に直す。
     * 中身の JSON を本文に落とすと、素材の管理名やIDがそのまま相手の
     * トークに届く（監査 R144）。直せない素材は空にして、保存の前に
     * assetBubbleError が止める。
     */
    const converted = convertBroadcastAsset(
      bubble.type as BroadcastAssetKind,
      String(bubble.content.assetName ?? ''),
      bubble.content as Record<string, unknown>,
    )
    if (!converted.ok) return { messageType: 'text', messageContent: '' }
    return { messageType: converted.message.messageType, messageContent: converted.message.messageContent }
  }
  return { messageType: 'text', messageContent: JSON.stringify(bubble.content) }
}

/**
 * 素材の吹き出しが送れる形になっているか。空文字なら問題なし。
 *
 * 選んでいない（assetId が無い）ときと、選んだ素材が送れる形に直せない
 * ときに、利用者への直し方を返す。保存の検査（bubblesError）と Worker の
 * 複数吹き出し解析が同じ変換を見るので、画面では通るのに送信で断られる
 * 形にならない。
 */
export function assetBubbleError(bubble: BroadcastBubble): string {
  if (bubble.type === 'rich_video') return !bubble.content.video ? 'リッチビデオのテンプレートを選択してください' : validateImagemapMessage(bubble.content) || ''
  if (!isBroadcastAssetKind(bubble.type)) return ''
  if (!bubble.content.assetId) return 'テンプレートを選択してください'
  const converted = convertBroadcastAsset(
    bubble.type as BroadcastAssetKind,
    String(bubble.content.assetName ?? ''),
    bubble.content as Record<string, unknown>,
  )
  return converted.ok ? '' : converted.error
}

/** 一斉配信が LINE へ渡せる種別。worker の `BroadcastMessageType` と同じ。 */
export type BroadcastMessageKind =
  | 'text'
  | 'image'
  | 'flex'
  | 'location'
  | 'video'
  | 'audio'
  | 'sticker'
  | 'carousel'
  | 'imagemap'

/** 位置情報・音声・スタンプ。シナリオと同じ入力欄・同じ並べ方を使う。 */
const KIND_FIELD_TYPES = new Set<BroadcastBubbleType>(['location', 'audio', 'sticker'])

/**
 * ボタンがそのまま保存できる形になっているか。空文字なら問題なし。
 *
 * 空の名前・空のURL・https でないURLを区別して返す。保存の検査と
 * 作成5段の帯が同じ関数を見る（監査 R206）。Worker 側の検査と文言を
 * そろえているので、画面で通ったものが保存で断られない。
 */
export function messageButtonsError(buttons: BroadcastMessageButton[], opts: { hasLiff?: boolean } = {}): string {
  if (buttons.length > 4) return 'ボタンは4つまでです'
  for (const [index, button] of buttons.entries()) {
    const number = index + 1
    if (!button.label.trim()) return `ボタン${number}の名前を入力してください`
    /* 予約・回答フォーム・予約履歴・来店スタンプ（LIFF のページ）は、アカウントに LIFF が無いと開けない。 */
    if (opts.hasLiff === false && button.type === 'url' && tapActionFromUri(button.value).kind !== 'uri') {
      return `ボタン${number}：このアカウントに LIFF が設定されていないため、「${tapActionDef(tapActionFromUri(button.value).kind)?.label}」は開けません`
    }
    if (button.type === 'url' && tapActionFromUri(button.value).kind === 'form' && !tapActionFromUri(button.value).refId) return `ボタン${number}の回答フォームを選んでください`
    if (!button.value.trim()) return `ボタン${number}のURLを入力してください`
    if (!/^https:\/\//i.test(button.value.trim())) return `ボタン${number}のURLは https:// から始めてください`
  }
  return ''
}

export function isContentTemplateType(type: BroadcastBubbleType): boolean {
  return ['rich_message', 'card_message', 'coupon', 'research'].includes(type)
}

/** 1通でも編集用の種類・素材参照・中身を保存する。 */
export function bubblesForSave(bubbles: BroadcastBubble[]): BroadcastBubble[] | undefined {
  return bubbles.length ? bubbles : undefined
}
