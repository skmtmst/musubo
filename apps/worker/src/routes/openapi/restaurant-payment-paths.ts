const account={name:'account_id',in:'query',required:true,schema:{type:'string'}};
const id={name:'id',in:'path',required:true,schema:{type:'string'}};
const key={name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',maxLength:128}};
const version={type:'integer',minimum:1};
const responses={'200':{description:'保存した試験決済。testMode:true、simulation:false。取消と返金を別状態で返す。'},'201':{description:'試験Checkout開始。入金済みではない。'},'400':{description:'入力・円整数額・同意・二段確認が不正'},'403':{description:'権限不足。代理操作不可'},'404':{description:'所属対象なし'},'409':{description:'版・接続・金額・冪等性の不一致または照合待ち'},'503':{description:'試験設定不足。本番では利用不可'}};
function endpoint(summary:string,properties?:Record<string,unknown>,required:string[]=[],parameter=id,write=true){return {
 tags:['Restaurant'],summary,
 description:'stagingで明示的に有効にしたStripe試験のみ。書込みはowner/admin。金額は税込コース単価×人数から計算した50〜99,999,999円の整数。予約金は取消料の上限。追加請求・一部返金なし。期限内・店都合・席確保失敗は全額返金。現地残額は記録のみ。通知は送らない。',
 parameters:[account,parameter,...(write?[key]:[])],
 ...(properties?{requestBody:{required:true,content:{'application/json':{schema:{type:'object',additionalProperties:false,properties,required}}}}}:{}),responses
};}
const policy={type:'object',required:['kind','value','conditions','cancellation'],properties:{kind:{enum:['full','amount','percent']},value:{type:'integer',minimum:1,maximum:99999999},conditions:{type:'object',required:['minPeople','weekdays','timeBand'],properties:{minPeople:{type:['integer','null'],minimum:1,maximum:100},weekdays:{type:['array','null'],items:{type:'integer',minimum:0,maximum:6}},timeBand:{type:['string','null']}}},cancellation:{type:'object',description:'時間で区切る取消料。すべての有料段と無断料が予約金以上であること。'}}};
export const restaurantPaymentPaths={
 '/api/restaurant-test/payments/stores/{storeId}/policy':{put:endpoint('店・コースの予約金設定を版つき保存',{expectedVersion:{type:'integer',minimum:0},policy,courseId:{type:'string'}},['expectedVersion','policy'],{...id,name:'storeId'})},
 '/api/restaurant-test/payments/reservations/{id}/quote':{get:endpoint('税込料金・予約金・現地残額の見積',undefined,[],id,false)},
 '/api/restaurant-test/payments/reservations/{id}/checkout':{post:endpoint('同意済みの席予約に試験Checkoutを開始',{expectedVersion:version,policyAccepted:{const:true}},['expectedVersion','policyAccepted'])},
 '/api/restaurant-test/payments/{id}':{get:endpoint('予約金台帳の保存状態を取得',undefined,[],id,false)},
 '/api/restaurant-test/payments/{id}/cancel':{post:endpoint('入金済み予約の取消・無断を記録',{expectedVersion:version,kind:{enum:['customer','store','no_show']}},['expectedVersion','kind'])},
 '/api/restaurant-test/payments/{id}/refund':{post:endpoint('二段確認後に予約金を全額返金',{expectedVersion:version,reason:{type:'string',minLength:1,maxLength:500},confirmed:{const:true},confirmedIrreversible:{const:true}},['expectedVersion','reason','confirmed','confirmedIrreversible'])},
 '/api/restaurant-test/payments/{id}/onsite':{post:endpoint('来店時の残額を現地支払済みとして記録',{expectedVersion:version},['expectedVersion'])},
 '/api/restaurant-test/payments/{id}/reconcile':{post:endpoint('保存済み操作を外部GETのみで照合',{operationId:{type:'string'}},['operationId'])}
};
