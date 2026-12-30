const responses={'200':{description:'成功。success:true,data を返す'},'400':{description:'入力または冪等キーなし'},'401':{description:'未認証'},'403':{description:'権限なし・閲覧のみ・代理操作'},'404':{description:'対象店舗・友だちなし'},'409':{description:'版競合、キー不一致、使用不可、取り消し済み'},'500':{description:'処理障害。操作キーを保持して照合・再試行する'}};
const account={name:'account_id',in:'query',required:true,schema:{type:'string'}};
const store={name:'storeId',in:'query',required:true,schema:{type:'string'}};
const friend={name:'friendId',in:'query',required:true,schema:{type:'string'}};
const key={name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',maxLength:128}};
const id={name:'id',in:'path',required:true,schema:{type:'string'}};
const operator={name:'X-Store-Device-Operator-Id',in:'header',description:'店舗端末は既存の担当者選択ヘッダーを必須とする',schema:{type:'string'}};
const body={required:true,content:{'application/json':{schema:{type:'object',required:['storeId','friendId'],properties:{storeId:{type:'string'},friendId:{type:'string'}}}}}};
export const storePassPaths={
 '/api/restaurant-test/reservations/customer-passes':{get:{summary:'自店のお客さまの店頭回数券',description:'data:券の配列。id,name,remaining,valid_from,expires_at,status,billing_status,version,unusableReason。uses:未取消の使用一覧（id,entitlement_id,created_at,operator_staff_id,remaining_before,remaining_after）。販売停止・業種変更で発行済み券の残数を消さない。',parameters:[account,store,friend],responses}},
 '/api/restaurant-test/reservations/customer-passes/{id}/use':{post:{summary:'店頭で1回使用',description:'同じキーの再送は同じ操作を返す。data:{operation,replayed}。operation.idを取消時に使用。端末を変えても同じキーを保持する。',parameters:[account,id,key,operator],requestBody:body,responses}},
 '/api/restaurant-test/reservations/customer-passes/{id}/operations/{operationId}/reverse':{post:{summary:'店頭利用の取り消し',description:'別の冪等キーと元のoperationId必須。元の利用と同じ店・友だち・券のみ。取り消しは1回だけ。発行枚数を超える場合は409。BRIEFの明示依頼により店舗担当者でも取消可能。',parameters:[account,id,{name:'operationId',in:'path',required:true,schema:{type:'string'}},key,operator],requestBody:body,responses}},
};
