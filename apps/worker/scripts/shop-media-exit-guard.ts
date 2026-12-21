import ts from 'typescript';
export type ReadSite={path:string;internal:number;deliver:number;direct:number};
/** 新しいR2読取り・実行入口・モジュール初期化時のfetch退避をレビューへ戻す。 */
export function inspectShopMediaExits(sources:Record<string,string>){
 const reads:ReadSite[]=[],errors:string[]=[];
 for(const [path,code] of Object.entries(sources)){
  if(!path.startsWith('apps/worker/src/')||path.includes('.test.'))continue;
  const file=ts.createSourceFile(path,code,ts.ScriptTarget.Latest,true),site:ReadSite={path,internal:0,deliver:0,direct:0};
  const aliases=new Set<string>();
  const isBucket=(n:ts.Node)=>/(?:^|\.)(?:IMAGES|bucket|[A-Za-z]*Bucket)$/.test(n.getText(file))||aliases.has(n.getText(file));
  const inFunction=(n:ts.Node)=>{for(let p=n.parent;p;p=p.parent)if(ts.isFunctionLike(p))return true;return false;};
  const visit=(n:ts.Node)=>{
   if(ts.isVariableDeclaration(n)&&n.initializer&&ts.isIdentifier(n.name)){
    if(isBucket(n.initializer))aliases.add(n.name.text);
    if(!inFunction(n)&&/^(?:globalThis\.)?fetch$/.test(n.initializer.getText(file)))errors.push(`captured native fetch: ${path}`);
   }
   if(ts.isCallExpression(n)){
    const name=n.expression.getText(file);
    if(name==='getPinnedMediaObject'){
     const purpose=n.arguments[3];let kind='';if(purpose&&ts.isObjectLiteralExpression(purpose))for(const p of purpose.properties)if(ts.isPropertyAssignment(p)&&p.name.getText(file)==='kind'&&ts.isStringLiteralLike(p.initializer))kind=p.initializer.text;
     if(kind==='internal')site.internal++;else if(kind==='deliver')site.deliver++;else errors.push(`unclassified pinned read: ${path}`);
    }else if(name==='getShopDeliveryObject')site.deliver++;
    else if(ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='get'&&isBucket(n.expression.expression))site.direct++;
   }
   ts.forEachChild(n,visit);
  };visit(file);
  if(site.internal+site.deliver+site.direct)reads.push(site);
  if(/extends\s+WorkflowEntrypoint/.test(code)){
   let guarded=false;const find=(n:ts.Node)=>{if(ts.isCallExpression(n)&&n.expression.getText(file)==='withShopMediaOutbound')guarded=true;ts.forEachChild(n,find);};find(file);
   if(!guarded)errors.push(`workflow without outbound context: ${path}`);
  }
 }
 return {reads:reads.sort((a,b)=>a.path.localeCompare(b.path)),errors};
}
export function auditShopMediaExits(sources:Record<string,string>,approved:ReadSite[]){
 const actual=inspectShopMediaExits(sources),expected=new Map(approved.map(x=>[x.path,x]));
 for(const row of actual.reads){const before=expected.get(row.path);if(!before||['internal','deliver','direct'].some(k=>row[k as keyof ReadSite]!==before[k as keyof ReadSite]))actual.errors.push(`R2 read classification changed: ${row.path}`);expected.delete(row.path);}
 for(const path of expected.keys())actual.errors.push(`R2 read classification removed: ${path}`);
 return actual.errors;
}
