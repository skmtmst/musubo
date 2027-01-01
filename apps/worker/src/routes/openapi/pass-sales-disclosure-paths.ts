const responses={'200':{description:'成功。success:true,data を返す'},'400':{description:'入力または冪等キーなし'},'401':{description:'未認証'},'403':{description:'権限なし・閲覧のみ・代理操作'},'404':{description:'対象店舗・友だちなし'},'409':{description:'版競合、キー不一致、使用不可、取り消し済み'},'500':{description:'処理障害。操作キーを保持して照合・再試行する'}};
const account={name:'account_id',in:'query',required:true,schema:{type:'string'}};
export const passSalesDisclosurePaths={
 '/api/booking/admin/pass-sales-disclosure':{
 get:{summary:'店舗の販売事業者表記',parameters:[account],responses},
 put:{summary:'販売事業者表記の保存',description:'owner/admin・予約管理権限。expectedVersion:初回0、更新は読んだversion。seller_name,responsible_name,address,phone,email,refund_policy は非空文字列（最大2000）。LINE販売するプランの作成前に保存する。',parameters:[account],responses}},
};
