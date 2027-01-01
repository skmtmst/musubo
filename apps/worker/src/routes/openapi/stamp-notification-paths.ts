const setting = {
 type:'object', required:['version','enabled','enabledAt','consumesMessages','preview'],
 properties:{version:{type:'integer',minimum:0},enabled:{type:'boolean',default:false},enabledAt:{type:'string',format:'date-time',nullable:true},consumesMessages:{type:'integer',enum:[1]},preview:{type:'object',properties:{normal:{type:'string'},reward:{type:'string'}}}},
};
const responses = {
 '200':{description:'店舗別の設定と文面見本',content:{'application/json':{schema:{type:'object',properties:{success:{type:'boolean'},data:setting}}}}},
 '400':{description:'入力不正'},'401':{description:'未認証'},'403':{description:'権限不足・店舗不一致・閲覧のみ'},'409':{description:'版の競合。再読込が必要'},
};
export const stampNotificationPaths = {
 '/api/visit-stamps/notification-settings':{
  get:{tags:['Visit Stamps'],summary:'押印通知の店舗設定と通常・特典到達の文面見本',parameters:[{in:'query',name:'accountId',required:true,schema:{type:'string'}}],responses},
  put:{tags:['Visit Stamps'],summary:'押印通知のオン・オフ（owner/admin）。共通カードも店舗別、初期オフ、複製対象外',requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['accountId','expectedVersion','enabled'],properties:{accountId:{type:'string'},expectedVersion:{type:'integer',minimum:0},enabled:{type:'boolean'}}}}}},responses},
 },
};
