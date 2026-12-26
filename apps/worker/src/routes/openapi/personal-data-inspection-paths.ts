const inspectionResponse={description:'値を含まない点検結果。表・列と件数、次のページ位置だけを返す。'};
const denied={description:'運営管理者の認証が必要'};
export const personalDataInspectionPaths={
  '/api/ops/tenants/{tenantId}/personal-data-preview':{
    get:{tags:['Operations'],summary:'退会後に消す行と空にする行の件数を点検',security:[{bearerAuth:[]}],
      parameters:[{name:'tenantId',in:'path',required:true,schema:{type:'string'}},{name:'offset',in:'query',schema:{type:'integer',minimum:0}}],
      responses:{'200':inspectionResponse,'400':{description:'ページ指定が不正'},'403':denied,'404':{description:'対象なし'}}},
  },
  '/api/ops/personal-data-inspection':{
    post:{tags:['Operations'],summary:'保存済みの文字列を読むだけで点検し、一致した件数を返す',security:[{bearerAuth:[]}],
      requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['markers'],properties:{markers:{type:'array',minItems:1,maxItems:10,items:{type:'string',minLength:1,maxLength:200}},offset:{type:'integer',minimum:0}}}}},
      responses:{'200':inspectionResponse,'400':{description:'点検指定が不正'},'403':denied}},
  },
};
