import {mediaReplacementDestinations} from '../../../packages/db/src/media/reference-destinations.js';
import {staticSql} from './shop-sql-static.js';
/** 店の参照保存先を実SQLから抽出する。候補の除外も承認一覧で明示する。 */
import ts from 'typescript';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import approved from '../src/services/shop-media-destinations.json';
const referenceSchema:Record<string,string[]>=Object.fromEntries(approved.map(r=>[r.table,r.columns]));
const REFERENCE_TABLE_EXCLUSIONS:Record<string,string>={};
export type Writer={table:string;column:string};
const referenceTables=new Set(Object.keys(referenceSchema));
// 原本の鍵だけでなく、本文・一覧から受け取った統括メディアIDも新しい保存先の候補にする。
const HQ_REFERENCE_CONTEXT=/\b(?:mediaId|media_id|mediaVersionId|r2Key|r2_key|imageUrl|image_url|photoMediaId)\b|media\//;
function hasHqMediaReference(code:string):boolean{return HQ_REFERENCE_CONTEXT.test(code);}
function callable(node:ts.Node):node is ts.FunctionDeclaration|ts.FunctionExpression|ts.ArrowFunction|ts.MethodDeclaration {
 return ts.isFunctionDeclaration(node)||ts.isFunctionExpression(node)||ts.isArrowFunction(node)||ts.isMethodDeclaration(node);
}
function context(node:ts.Node,file:ts.SourceFile):string {
 let parent:ts.Node=node;while(parent.parent&&!callable(parent))parent=parent.parent;
 return parent.getText(file);
}
function splitTopLevel(value:string):string[] {
 let depth=0,quote='',start=0;const parts:string[]=[];
 for(let i=0;i<value.length;i++){
  const c=value[i];if(quote){if(c===quote){if(value[i+1]===quote)i++;else quote='';}continue;}
  if(c==="'"||c==='"'||c==='`'){quote=c;continue;}
  if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&depth===0){parts.push(value.slice(start,i));start=i+1;}
 }
 parts.push(value.slice(start));return parts;
}
function sqlText(node:ts.Node,file:ts.SourceFile):string|null {
 if(!ts.isStringLiteralLike(node)&&!ts.isTemplateExpression(node)&&!ts.isBinaryExpression(node))return null;
 return staticSql(node,file).join(';');
}
function memberName(node:ts.Expression):string|undefined {
 if(ts.isPropertyAccessExpression(node))return node.name.text;
 if(ts.isElementAccessExpression(node)&&node.argumentExpression&&ts.isStringLiteralLike(node.argumentExpression))return node.argumentExpression.text;
 return ts.isIdentifier(node)?node.text:undefined;
}
function analyze(sources:Record<string,string>) {
 const destinations=new Map<string,Writer>(),errors=new Set<string>();
 for(const [path,text] of Object.entries(sources)){
  if(!/\.tsx?$/.test(path)||/[.](test|spec)[.]tsx?$/.test(path))continue;
  const file=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true),variables=new Map<string,ts.Expression>();
  const declarations=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer)variables.set(node.name.text,node.initializer);ts.forEachChild(node,declarations);};declarations(file);
  const add=(table:string,column:string,privateContext:boolean)=>{
   table=table.toLowerCase();column=column.toLowerCase();
   if(table==='__dynamic__'||column==='__dynamic__')return;
   if(REFERENCE_TABLE_EXCLUSIONS[table])return;
   if(!privateContext && !/(?:media|r2_key|image|photo|thumbnail|video|audio|avatar|attachment|content|body|payload|snapshot|definition|message|response|action|[a-z_]+_json|data|metadata|value|fields|layout|steps_json|url)/.test(column) && !(referenceTables.has(table)&&referenceSchema[table].includes(column)))return;
   destinations.set(`${table}.${column}`,{table,column});
  };
  const visit=(node:ts.Node)=>{
   const sql=sqlText(node,file);
   // 親の結合文字列で処理する。SQL断片を「未知」と誤認しない。
   if(sql!==null&&/\b(?:(?:INSERT\s+(?:OR\s+\w+\s+)?|REPLACE\s+)INTO|UPDATE)\b/i.test(sql)&&!(ts.isBinaryExpression(node.parent)&&node.parent.operatorToken.kind===ts.SyntaxKind.PlusToken)){
    const own=context(node,file),privateContext=hasHqMediaReference(own);
    const blocks:ts.Block[]=[];for(let parent:ts.Node|undefined=node;parent&&!callable(parent);parent=parent.parent)if(ts.isBlock(parent))blocks.push(parent);
    const bounded=path==='packages/db/src/media/references.ts' && blocks.some(block=>block.statements.some(statement=>{
     if(statement.end>node.pos||!ts.isExpressionStatement(statement)||!ts.isCallExpression(statement.expression))return false;
     const call=statement.expression;return call.expression.getText(file)==='assertMediaReplacementDestination'&&call.arguments.map(a=>a.getText(file)).join(',')==='targetTable,column';
    }));
    if(bounded)for(const [table,columns] of Object.entries(mediaReplacementDestinations))for(const column of columns)add(table,column,true);
    for(const match of sql.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?|REPLACE\s+)INTO\s+["`]?([a-z_][\w]*)["`]?\s*\(([^)]+)\)/gi)){
     for(const name of match[2].split(',')){
      const column=name.trim().replace(/["`]/g,'');
      if(/^\w+$/.test(column)&&column!=='__DYNAMIC__')add(match[1],column,privateContext);
      else if(privateContext||match[1].startsWith('hq_media'))errors.add(`unresolved shop INSERT columns: ${path}`);
     }
    }
    for(const match of sql.matchAll(/\bUPDATE\s+["`]?([a-z_][\w]*)["`]?\s+SET\s+([\s\S]*?)(?=;|$)/gi)){
     for(const assignment of splitTopLevel(match[2])){
      const name=/^\s*["`]?([a-z_][\w]*)["`]?\s*=/i.exec(assignment);
      if(name&&name[1]!=='__DYNAMIC__')add(match[1],name[1],privateContext);
      else if(!bounded&&!/^\s*__DYNAMIC__\s*=\s*NULL\b/i.test(assignment)&&/__DYNAMIC__/.test(assignment)&&(privateContext||match[1].startsWith('hq_media')))errors.add(`unresolved shop UPDATE columns: ${path}`);
     }
    }
    if(privateContext&&!/\bSET\s+__DYNAMIC__\s*=\s*NULL\b/i.test(sql)&&/\b(?:(?:INSERT\s+(?:OR\s+\w+\s+)?|REPLACE\s+)INTO|UPDATE)\s+__DYNAMIC__/i.test(sql))errors.add(`unresolved shop destination: ${path}`);
   }
   if(ts.isCallExpression(node)&&memberName(node.expression)==='prepare'&&node.arguments[0]){
    const own=context(node,file),argument=node.arguments[0];
    if(hasHqMediaReference(own)){
     const resolveSql=(value:ts.Node,seen=new Set<string>()):boolean=>{
      if(sqlText(value,file)!==null)return true;
      if(ts.isIdentifier(value)&&variables.has(value.text)&&!seen.has(value.text)){seen.add(value.text);return resolveSql(variables.get(value.text)!,seen);}
      if(ts.isConditionalExpression(value))return resolveSql(value.whenTrue,new Set(seen))&&resolveSql(value.whenFalse,new Set(seen));
      return false;
     };
     if(!resolveSql(argument))errors.add(`unresolved shop SQL body: ${path}`);
    }
   }
   ts.forEachChild(node,visit);
  };visit(file);
 }
 return {writers:[...destinations.values()].sort((a,b)=>`${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`)),errors:[...errors].sort()};
}
export function inspectShopMediaWriters(sources:Record<string,string>):Writer[]{return analyze(sources).writers;}
export function auditShopMediaWriters(sources:Record<string,string>,expected:Writer[]):string[]{
 const {writers,errors}=analyze(sources),known=new Set(expected.map(w=>`${w.table}.${w.column}`));
 for(const writer of writers){const key=`${writer.table}.${writer.column}`;if(!known.delete(key))errors.push(`new shop destination: ${key}`);}
 for(const key of known)errors.push(`removed shop destination: ${key}`);
 return errors;
}
export function readShopWriterSources(root=join(dirname(fileURLToPath(import.meta.url)),'../../..')){
 const result:Record<string,string>={};
 for(const directory of ['apps/worker/src','packages/db/src']){
  const visit=(path:string)=>{for(const entry of readdirSync(path,{withFileTypes:true})){
   const full=join(path,entry.name);if(entry.isDirectory()){if(!['test-utils','__tests__','__fixtures__','fixtures','client'].includes(entry.name))visit(full);}
   else if(/[.]tsx?$/.test(entry.name)&&!/[.](test|spec)[.]tsx?$/.test(entry.name)&&!entry.name.endsWith('.d.ts'))result[relative(root,full).split('\\').join('/')]=readFileSync(full,'utf8');
  }};visit(join(root,directory));
 }return result;
}
