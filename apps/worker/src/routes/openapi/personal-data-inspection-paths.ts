const inspectionResponse={description:'値を含まない点検結果。表・列と件数、次のページ位置だけを返す。'};
const denied={description:'運営管理者の認証が必要'};
export const personalDataInspectionPaths={
  '/api/ops/tenants/{tenantId}/personal-data-preview':{
    get:{tags:['Operations'],summary:'退会後に消す行と空にする行の件数を点検',security:[{bearerAuth:[]}],
      parameters:[{name:'tenantId',in:'path',required:true,schema:{type:'string'}},{name:'offset',in:'query',schema:{type:'integer',minimum:0}}],
      responses:{'200':inspectionResponse,'400':{description:'ページ指定が不正'},'403':denied,'404':{description:'対象なし'}}},
  },
};
