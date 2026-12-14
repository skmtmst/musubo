import { assertRecipientInterpolationPlacement, maskMessageTextPropertiesForValidation, hasRecipientReference } from './interpolation-placement.js';
import { validateCarousel } from './carousel-validation.js';
import { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';
import {
  TEMPLATE_TEXT_MAX_CHARACTERS,
  validateTapExtrasTree,
  countTemplateTextCharacters,
  maskInterpolationTokensForValidation,
  listInterpolations,
  validateFlexMessage,
  validateImagemapMessage,
  convertBroadcastAsset,
  isBroadcastAssetKind,
} from '@line-crm/shared';

export { TEMPLATE_TEXT_MAX_CHARACTERS } from '@line-crm/shared';

export type TemplateMessageValidationResult =
  | { ok: true }
  | {
      ok: false;
      code: 'TEMPLATE_TEXT_TOO_LONG' | 'INVALID_MESSAGE';
      error: string;
      field: 'messageContent';
      maxCharacters: number;
      actualCharacters: number;
    };

/**
 * テキストテンプレートを保存する前に、Worker側でもLINEの文字数上限を確かめる。
 *
 * 画面の maxlength だけでは、別のクライアントや古い画面から上限を超えた本文を
 * 保存できる。サロゲートペアの絵文字は1文字として数える。
 */
export function validateTemplateMessage(
  messageType: string | undefined,
  messageContent: string | undefined,
  checkFlex = true,
  mode:'template'|'resolved' = 'template',
): TemplateMessageValidationResult {
  let validationContent=messageContent;
  if(mode==='template'&&messageContent!==undefined) {
    try {
      assertRecipientInterpolationPlacement(messageContent,!checkFlex&&messageType==='flex'?'text':messageType);
      validationContent=messageType==='text'?maskInterpolationTokensForValidation(messageContent):messageContent;
    } catch {return {ok:false,code:'INVALID_MESSAGE',error:'差し込みは本文やボタンの文字に使ってください。URLや送信データには使えません',field:'messageContent',maxCharacters:0,actualCharacters:0};}
  }
  if (messageContent !== undefined && ((checkFlex && messageType === 'flex') || messageType === 'imagemap' || messageType === 'carousel' || isBroadcastAssetKind(messageType))) {
    let error: string | null = null;
    try {
      const raw = JSON.parse(messageContent);
      const parsed=mode==='template'?maskMessageTextPropertiesForValidation(raw,maskInterpolationTokensForValidation):raw;
      error = validateTapExtrasTree(parsed);
      if (error) throw new Error(error);
      if(messageType==='carousel')error=validateCarousel(Array.isArray(parsed)?parsed:parsed.columns).map(e=>e.message).join(' / ')||null;
      else if (messageType === 'flex') error = validateFlexMessage(parsed);
      else if (messageType === 'imagemap') error = validateImagemapMessage(parsed);
      else if (isBroadcastAssetKind(messageType)) {
        const converted = convertBroadcastAsset(messageType, parsed.assetName ?? '', parsed,{template:mode==='template'});
        if (!converted.ok) error = converted.error;
      }
    } catch { error = error || 'メッセージの中身を正しいJSON形式で入力してください'; }
    if (error) return { ok: false, code: 'INVALID_MESSAGE', error, field: 'messageContent', maxCharacters: 0, actualCharacters: 0 };
  }
  if (messageType !== 'text' || messageContent === undefined) return { ok: true };

  const actualCharacters = countTemplateTextCharacters(validationContent??messageContent);
  if (actualCharacters <= TEMPLATE_TEXT_MAX_CHARACTERS) return { ok: true };

  return {
    ok: false,
    code: 'TEMPLATE_TEXT_TOO_LONG',
    error: `本文は${TEMPLATE_TEXT_MAX_CHARACTERS.toLocaleString('ja-JP')}文字までです。いまは${actualCharacters.toLocaleString('ja-JP')}文字です。`,
    field: 'messageContent',
    maxCharacters: TEMPLATE_TEXT_MAX_CHARACTERS,
    actualCharacters,
  };
}

/** 展開後は札として数えず、実際にLINEへ渡る本文の制限を確認する。 */
export function assertResolvedRecipientMessage(messageType:string|undefined,original:string,rendered:string):void {
  if(maskInterpolationTokensForValidation(original)===original)return;
  // 旧い描画器は任意JSONの変換にも使われる。既存の構造検査は保存・送信口に保つ。
  if(messageType!=='text'&&!hasRecipientReference(original)&&!validateTemplateMessage(messageType,original).ok)return;
  const result=validateTemplateMessage(messageType,rendered,true,'resolved');
  if(!result.ok)throw new RecipientInterpolationError(listInterpolations(original).map(token=>({token,reason:result.code==='TEMPLATE_TEXT_TOO_LONG'?'message_too_long':'message_invalid'})));
}
