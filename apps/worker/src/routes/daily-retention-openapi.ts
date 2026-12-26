const count = { type:'integer', minimum:0 };
const id = [{name:'id',in:'path',required:true,schema:{type:'string'}}];
const datedCount = { type:'object', properties:{ count,oldestAt:{type:'string',format:'date-time',nullable:true} } };
const review = {reviewedAt:{type:'string',format:'date-time',nullable:true},reviewedByName:{type:'string',nullable:true}};
const json = (properties: Record<string,unknown>) => ({description:'成功',content:{'application/json':{schema:{type:'object',properties:{success:{type:'boolean'},data:{type:'object',properties}}}}}});
const forbidden = {description:'運営権限が必要。件数・確認・ヘッダは書込み権限も必要'};
export const dailyRetentionPaths = {
  '/api/ops/retention/counts': { get:{tags:['Ops Console'],summary:'保存期限を過ぎた対象の件数と最古の日時を読む',
    description:'書込み可能な運営のみ。閲覧を監査する。個人情報は返さず、旧管理者は件数のみ。削除/匿名化の実行は承認設定が有効なcronだけ。',
    responses:{'200':json({support:datedCount,emails:datedCount,login:datedCount,auditCopies:datedCount,legacyAdmins:{type:'object',properties:{count}}}),'403':forbidden}} },
  '/api/ops/retention/unattributed/summary': {get:{tags:['Ops Console'],summary:'所属不明メールの運営ダッシュボード用件数',
    description:'一覧と同じ全対象（原文削除済みを含む）を数える。expiringSoonは未確認かつ残り14日以下（期限超過を含む）。reviewedは確認済み、totalは全部。閲覧を監査する。',
    responses:{'200':json({unreviewed:count,expiringSoon:count,reviewed:count,total:count}),'403':forbidden}}},
  '/api/ops/retention/unattributed': {get:{tags:['Ops Console'],summary:'所属不明メールを個人情報を伏せて一覧する',
    description:'件名と送り元は台帳に元値がなく、どちらも全体を●●で伏せる。一覧のためにR2は取得しない。全件に絞り込みと並びを適用した後にページを切る。同時刻はID昇順で一意。',
    parameters:[{name:'filter',in:'query',schema:{type:'string',enum:['all','unreviewed','expiring','reviewed'],default:'all'}},{name:'sort',in:'query',schema:{type:'string',enum:['expiring','newest'],default:'expiring'}},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:50}},{name:'offset',in:'query',schema:{type:'integer',minimum:0,default:0}}],
    responses:{'200':json({total:count,items:{type:'array',items:{type:'object',properties:{id:{type:'string'},subject:{type:'string',enum:['●●'],description:'顧客名を含み得る件名全体を伏せる'},sender:{type:'string',enum:['●●']},receivedAt:{type:'string'},reason:{type:'string'},remainingDays:count,rawAvailable:{type:'boolean'},...review}}}}),'400':{description:'件数・開始位置・絞り込み・並びが不正'},'403':forbidden}}},
  '/api/ops/retention/unattributed/{id}/review': {post:{tags:['Ops Console'],summary:'所属不明メールに確認済みの印を付ける',parameters:id,
    description:'要求本文は不要。最初の確認日時と担当者を保持し、再送で上書きしない。メール行削除時は印も消える。取り消し後の確認は新しい日時と担当者。応答は同一トランザクション内の保存結果。',
    responses:{'200':json(review),'403':forbidden,'404':{description:'所属不明メールがない'},'410':{description:'原文消失。code=RAW_EMAIL_GONE、reason=raw_gone'}}},
    delete:{tags:['Ops Console'],summary:'所属不明メールを未確認に戻す',parameters:id,
    description:'書込み可能な運営のみ。本文不要。取り消しを監査し、再送も未確認の同じ結果。原文消失時は印を変えない。200のreviewedAtとreviewedByNameはnull。',
    responses:{'200':json(review),'403':forbidden,'404':{description:'所属不明メールがない'},'410':{description:'原文消失。code=RAW_EMAIL_GONE、reason=raw_gone'}}}},
  '/api/ops/retention/unattributed/{id}/headers': {get:{tags:['Ops Console'],summary:'本人確認後に件名・送り元・中略した配送先・文字だけの本文を見る',
    description:'privacy.retentionのstep-upを要求する。理由は不要。監査の保存後だけ取得し、HTMLは文字へ変換し画像・リンク・添付・R2キーを返さない。本文1万文字、原文読込1MiB。recipientはR2の受信メタデータだけから取得し、14字超のlocal-partは先頭6字と末尾4字を残して中を...で省く。欠損や不正はnull、Toヘッダで補わない。本文は監査・ログへ残さずno-store。本文だけ抽出不能の場合はbodyText=nullとbodyUnavailableReason=unreadable。',
    parameters:[...id,{name:'X-Step-Up-Token',in:'header',required:false,schema:{type:'string'}}],
    responses:{'200':json({subject:{type:'string',maxLength:500},sender:{type:'string',maxLength:320},recipient:{type:'string',nullable:true,maxLength:320},bodyText:{type:'string',nullable:true,maxLength:10000},bodyTruncated:{type:'boolean'},bodyUnavailableReason:{type:'string',nullable:true,description:'本文を取り出せない場合はunreadable'}}),'401':{description:'STEP_UP_REQUIRED (privacy.retention)'},'403':forbidden,'404':{description:'所属不明メールがない'},'410':{description:'原文消失。code=RAW_EMAIL_GONE、reason=raw_gone'},'422':{description:'読取不能または上限超過。code=RAW_EMAIL_UNREADABLE、reason=unreadable'}}}},
};
