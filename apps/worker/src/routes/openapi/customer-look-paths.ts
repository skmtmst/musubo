export const customerLookPaths = {
  '/api/account-settings/customer-look': {
    get: { tags:['Account Settings'], summary:'店のお客さまのデザインを読む', parameters:[{name:'accountId',in:'query',required:true,schema:{type:'string'}}], responses:{'200':{description:'保存した版とデザイン'},'403':{description:'担当外'}} },
    put: { tags:['Account Settings'], summary:'店のお客さまのデザインを保存（オーナー・管理者）', requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['accountId','expectedVersion','look'],properties:{accountId:{type:'string'},expectedVersion:{type:'integer',minimum:0},look:{type:'object'}}}}}}, responses:{'200':{description:'保存した版とデザイン'},'403':{description:'変更権限なし・担当外'},'409':{description:'保存の版が競合'},'422':{description:'色・型・書体が不正'}} },
  },
  '/api/account-settings/allergy-options': {
    get: { tags:['Account Settings'],summary:'店のアレルギー選択肢',parameters:[{name:'accountId',in:'query',required:true,schema:{type:'string'}}],responses:{'200':{description:'選択肢と版'},'403':{description:'担当外'}} },
    put: { tags:['Account Settings'],summary:'店のアレルギー選択肢を保存',requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['accountId','expectedVersion','options'],properties:{accountId:{type:'string'},expectedVersion:{type:'integer',minimum:0},options:{type:'array',maxItems:32,items:{type:'string',maxLength:100}}}}}}},responses:{'200':{description:'選択肢を保存'},'403':{description:'変更権限なし・担当外'},'409':{description:'保存の版が競合'},'422':{description:'選択肢が不正'}} },
  },
  '/api/account-settings/setup-precheck': {
    get: { tags:['Account Settings'],summary:'はじめにやることの事前確認の答え',parameters:[{name:'accountId',in:'query',required:true,schema:{type:'string'}}],responses:{'200':{description:'答えと版（まだ答えていない店は answers が null）'},'403':{description:'担当外'}} },
    put: { tags:['Account Settings'],summary:'はじめにやることの事前確認の答えを保存（オーナー・管理者）',requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['accountId','expectedVersion','answers'],properties:{accountId:{type:'string'},expectedVersion:{type:'integer',minimum:0},answers:{type:'object',required:['coupons','visitStamps','bookingSites','googleBusiness'],properties:{coupons:{type:'boolean'},visitStamps:{type:'boolean'},bookingSites:{type:'boolean'},googleBusiness:{type:'boolean'}}}}}}}},responses:{'200':{description:'保存した版と答え'},'403':{description:'担当外'},'409':{description:'ほかの人が先に保存'},'422':{description:'4つそろっていない'}} },
  },
  '/api/account-settings/hotel-stay-times': {
    get: { tags:['Account Settings'],summary:'ホテルのチェックイン・チェックアウトの時刻',parameters:[{name:'accountId',in:'query',required:true,schema:{type:'string'}}],responses:{'200':{description:'店の時間帯の時刻。チェックアウトは翌日'},'404':{description:'使い方がホテルでない・担当外'}} },
    put: { tags:['Account Settings'],summary:'ホテルの時刻を保存（オーナー・管理者）',requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['accountId','checkIn','checkOut'],properties:{accountId:{type:'string'},checkIn:{type:'string'},checkOut:{type:'string'}}}}}},responses:{'200':{description:'保存した時刻'},'404':{description:'使い方がホテルでない・担当外'},'422':{description:'時刻の誤り'}} },
  },
  '/api/liff/customer-look': {get:{tags:['LIFF'],summary:'保存済みのお客さまのデザイン（予約機能に依存しない）',security:[],parameters:[{name:'liffId',in:'query',required:true,schema:{type:'string'}}],responses:{'200':{description:'保存した版・型・公開用の色と書体'},'400':{description:'LIFF IDなし'},'404':{description:'不明なLIFF ID'}}}},
};
