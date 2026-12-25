import {StampError} from './visit-stamp-rules.js';
import {latestStampCard} from './visit-stamp-definition-read.js';
import {peekStampIssueContext} from './visit-stamp-issues.js';
export const STAMP_MILESTONE_CONTRACT='milestone-v1';
/** 旗が止めるのは、新ルールのカードを新しく作ることと、まだの組を切り替えることだけ。切り替え済みの組の保存は旗に関係なく通す。 */
/** 新しいスタンプカードの公開準備がまだの時の断り。画面は同時保存の競合と分けて、この言葉をそのまま出す。 */
export const STAMP_NOT_READY_CODE='milestone_not_ready';
export const STAMP_NEXT_TIER_NOT_READY='今は次の種類を足せません。新しいスタンプカードの公開準備ができるまでお待ちください';
export function requireStampPublication(enabled:unknown,contract:unknown,alreadySwitched=false,refusal='新しいスタンプカードの公開準備ができていません'){
 if(enabled!=='true'&&!alreadySwitched)throw new StampError(refusal,409,[],STAMP_NOT_READY_CODE);
 if(contract!==STAMP_MILESTONE_CONTRACT)throw new StampError('画面を更新して、新しいスタンプカードの設定を読み直してください',409);
}
/** 旧カードを持つ人には旧契約を保ち、新規の案A受取は書き込む前に再読込を求める。 */
export async function requireStampClient(db:D1Database,cardId:string,friendId:string,accountId:string,contract:unknown){
 if(await stampClientCompatible(db,cardId,friendId,accountId,contract))return;
 throw new StampError('画面を更新して、スタンプカードを読み直してください',409);
}
export async function stampClientCompatible(db:D1Database,cardId:string,friendId:string,accountId:string,contract:unknown){
 if(contract===STAMP_MILESTONE_CONTRACT)return true;
 if((await latestStampCard(db,cardId)).reward_rule==='milestone')return false;
 const existing=await peekStampIssueContext(db,cardId,friendId,accountId);
 return existing?.card.reward_rule!=='milestone';
}
