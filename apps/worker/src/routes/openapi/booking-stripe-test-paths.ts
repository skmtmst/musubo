const account={name:'account_id',in:'query',required:true,schema:{type:'string'}};
const target={name:'id',in:'path',required:true,schema:{type:'string'}};
const key={name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',maxLength:128}};
const responses={
 '200':{description:'保存済みの操作。testMode:true、simulation:false。支払確定と作成済みURLを区別する。notificationはdryRun:true/sent:false。'},
 '400':{description:'入力または返金二段確認が不正'},'401':{description:'認証が必要'},
 '403':{description:'有効なowner/adminと書込み権限が必要'},'404':{description:'所属する対象がない'},
 '409':{description:'確認版・元入金・本人・接続・冪等性の不一致、または照合待ち'},
 '503':{description:'stagingの専用test設定が揃わない、または安全に処理できない'}
};
const version={type:'integer',minimum:1};
const refundProperties={expectedVersion:version,reason:{type:'string',minLength:1,maxLength:500},confirmed:{const:true},confirmedIrreversible:{const:true}};
function action(summary:string,properties:Record<string,unknown>,required:string[]){return {
 tags:['Booking'],summary,
 description:'Stripe試験専用。stagingと明示ON、予約専用test鍵の種類を検査。本番不可。金額・通貨・外部IDはサーバの保存値を使用。決済・返金は50〜99,999,999円の整数のみ。結果不明は読取り照合まで保持し再送しない。期限切れ・確定失敗は外部の終了（請求は取消済み）を確認した後だけ新しいキーで再発行可能。元のキーは元の結果を返す。解放済みの予約枠は復活させず、新しい予約でやり直す。',
 parameters:[account,target,key],requestBody:{required:true,content:{'application/json':{schema:{type:'object',additionalProperties:false,required,properties}}}},responses
};}
export const bookingStripeTestPaths={
 '/api/booking/admin/stripe-test/bookings/{id}/setup':{post:action('凍結済みの同意に基づくカード登録の開始',{policyAccepted:{const:true}},['policyAccepted'])},
 '/api/booking/admin/stripe-test/payments/{id}/checkout':{post:action('保存済みの円額で試験Checkoutを作成',{expectedVersion:version},['expectedVersion'])},
 '/api/booking/admin/stripe-test/charges/{id}/charge':{post:action('取消・無断料の残額を手動で試験請求',{expectedVersion:version},['expectedVersion'])},
 '/api/booking/admin/stripe-test/charges/{id}/refund':{post:action('検証済みの取消・無断料を全額返金',refundProperties,Object.keys(refundProperties))},
 '/api/booking/admin/stripe-test/payments/{id}/refund':{post:action('検証済みの入金を全額返金',refundProperties,Object.keys(refundProperties))},
 '/api/booking/admin/stripe-test/operations/{id}':{get:{tags:['Booking'],summary:'保存済みの試験操作を取得',description:'外部へ通信しない。要確認の入金はreviewRequired:true。',parameters:[account,target],responses}},
 '/api/booking/admin/stripe-test/operations/{id}/reconcile':{post:{tags:['Booking'],summary:'結果不明・処理中の操作をStripeのGETだけで照合',description:'元のPOSTは再実行しない。対象が見つからなくても失敗と推測しない。',parameters:[account,target],responses}},
 '/api/booking/admin/stripe-test/auto-charge':{put:{tags:['Booking'],summary:'自動請求の予定を明示ON/OFF',description:'既定OFF。確定24時間後と23時間後の通知予定を記録する。通知は未送信固定なので自動請求は保留。',parameters:[account],requestBody:{required:true,content:{'application/json':{schema:{type:'object',additionalProperties:false,required:['enabled'],properties:{enabled:{type:'boolean'}}}}}},responses}}
};
