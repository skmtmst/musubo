const inspectionResponse={description:'値を含まない点検結果。表・列と件数、次のページ位置だけを返す。'};
const denied={description:'運営管理者の認証が必要'};
export const personalDataInspectionPaths={
  '/api/ops/tenant-retention-preview':{
    get:{tags:['Operations'],summary:'終了済み会社の保存期限と削除件数を点検（会社1件・表20件ずつ）',security:[{bearerAuth:[]}],
      parameters:[{name:'after',in:'query',schema:{type:'string',maxLength:128}},{name:'currentTenantId',in:'query',schema:{type:'string',maxLength:128}},
        {name:'tableOffset',in:'query',schema:{type:'integer',minimum:0,maximum:10000}}],
      responses:{'200':{description:'companiesに会社名・終了日時・保存起点・丸1日残る最終日・早期要請有無・再開手続き中の印と開始日時・表ごとの削除/空化件数を返す。deleteRowsOnPage/clearRowsOnPageはこのページだけの合計。nextのafter/currentTenantId/tableOffsetで続行。対象会社が変わった場合は表の先頭から返す。tableOffsetが1以上のときはcurrentTenantIdが必須。顧客の値は返さない。'},'400':{description:'ページ指定が不正'},'403':denied}},
  },
  '/api/ops/tenants/{tenantId}/personal-data-preview':{
    get:{tags:['Operations'],summary:'退会後に消す行と空にする行の件数を点検',security:[{bearerAuth:[]}],
      parameters:[{name:'tenantId',in:'path',required:true,schema:{type:'string'}},{name:'offset',in:'query',schema:{type:'integer',minimum:0}}],
      responses:{'200':inspectionResponse,'400':{description:'ページ指定が不正'},'403':denied,'404':{description:'対象なし'}}},
  },
};
