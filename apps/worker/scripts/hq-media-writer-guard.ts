/** HQ原本の保存先（表・列の集合）だけを確認する。関数名・本文・migrationは固定しない。 */
import ts from 'typescript';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {referenceSchema,REFERENCE_TABLE_EXCLUSIONS} from '../src/services/hq-media-reference-plan.js';
export type Writer={table:string;column:string};
const referenceTables=new Set(Object.keys(referenceSchema));
// 原本の鍵だけでなく、本文・一覧から受け取った統括メディアIDも新しい保存先の候補にする。
const HQ_REFERENCE_CONTEXT=/private\/hq-media|\bHqMedia(?:Row|Item|LibraryItem)\b|\bhqMediaIds?\b|\bhq_media_id\b|\bhqm-|\b(?:get|list|serialize)HqMedia\b/;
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
 if(ts.isStringLiteralLike(node))return node.text;
 if(ts.isTemplateExpression(node))return node.head.text+node.templateSpans.map(span=>{
  const expression=span.expression;
  if(ts.isCallExpression(expression)&&ts.isPropertyAccessExpression(expression.expression)&&expression.expression.name.text==='join'&&ts.isIdentifier(expression.expression.expression)){
   const name=expression.expression.expression.text,parts:string[]=[];let scope:ts.Node=node;while(scope.parent&&!callable(scope))scope=scope.parent;
   const visit=(part:ts.Node)=>{if(part!==scope&&callable(part))return;if(ts.isCallExpression(part)&&ts.isPropertyAccessExpression(part.expression)&&part.expression.name.text==='push'&&part.expression.expression.getText(file)===name)for(const value of part.arguments){if(ts.isStringLiteralLike(value))parts.push(value.text);else parts.push('__DYNAMIC__');}ts.forEachChild(part,visit);};visit(scope);
   if(parts.length)return parts.join(', ')+span.literal.text;
  }
  return '__DYNAMIC__'+span.literal.text;
 }).join('');
 if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.PlusToken){const a=sqlText(node.left,file),b=sqlText(node.right,file);return a===null&&b===null?null:(a??'__DYNAMIC__')+(b??'__DYNAMIC__');}
 return null;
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
  const structured=(node:ts.Node,seen=new Set<string>()):boolean=>{
   // R2/生成結果のbytes・bodyはバイナリ。受け手のmetadataや入力JSONとは混ぜない。
   if(ts.isPropertyAccessExpression(node)&&['bytes','body','buffer'].includes(node.name.text)){
    const owner=ts.isIdentifier(node.expression)?variables.get(node.expression.text):undefined;
    if(owner&&ts.isObjectLiteralExpression(owner)){const member=owner.properties.find(p=>ts.isPropertyAssignment(p)&&p.name.getText(file)===node.name.text);if(member&&ts.isPropertyAssignment(member))return structured(member.initializer,seen);}
    return false;
   }
   if(ts.isIdentifier(node)&&variables.has(node.text)&&!seen.has(node.text)){seen.add(node.text);return structured(variables.get(node.text)!,seen);}
   if(ts.isIdentifier(node)&&/definition|json|manifest|payload/i.test(node.text))return true;
   if(ts.isCallExpression(node)&&node.expression.getText(file)==='JSON.stringify')return true;
   if(ts.isStringLiteralLike(node)&&/^\s*[\[{]/.test(node.text))return true;
   let found=false;ts.forEachChild(node,child=>{if(structured(child,new Set(seen)))found=true;});return found;
  };
  const isPut=(expression:ts.Expression,seen=new Set<string>()):boolean=>{
   if(memberName(expression)==='put')return true;
   if(ts.isIdentifier(expression)&&variables.has(expression.text)&&!seen.has(expression.text)){
    seen.add(expression.text);const bound=variables.get(expression.text)!;
    if(ts.isCallExpression(bound)&&ts.isPropertyAccessExpression(bound.expression)&&bound.expression.name.text==='bind')return isPut(bound.expression.expression,seen);
    return ts.isPropertyAccessExpression(bound)||ts.isElementAccessExpression(bound)?memberName(bound)==='put':false;
   }return false;
  };
  const add=(table:string,column:string,privateContext:boolean)=>{
   table=table.toLowerCase();column=column.toLowerCase();
   if(REFERENCE_TABLE_EXCLUSIONS[table])return;
   if(!table.startsWith('hq_media')&&!privateContext&&!(referenceTables.has(table)&&(referenceSchema[table].includes(column)||/(?:media|image|r2|definition|reference|content)|_(?:json|key)$/.test(column))))return;
   destinations.set(`${table}.${column}`,{table,column});
  };
  const visit=(node:ts.Node)=>{
   const sql=sqlText(node,file);
   // 親の結合文字列で処理する。SQL断片を「未知」と誤認しない。
   if(sql!==null&&/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE)\b/i.test(sql)&&!(ts.isBinaryExpression(node.parent)&&node.parent.operatorToken.kind===ts.SyntaxKind.PlusToken)){
    const own=context(node,file),privateContext=hasHqMediaReference(own);
    for(const match of sql.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`]?([a-z_][\w]*)["`]?\s*\(([^)]+)\)/gi)){
     for(const name of match[2].split(',')){
      const column=name.trim().replace(/["`]/g,'');
      if(/^\w+$/.test(column))add(match[1],column,privateContext);
      else if(privateContext||match[1].startsWith('hq_media'))errors.add(`unresolved HQ INSERT columns: ${path}`);
     }
    }
    for(const match of sql.matchAll(/\bUPDATE\s+["`]?([a-z_][\w]*)["`]?\s+SET\s+([\s\S]*?)(?=;|$)/gi)){
     for(const assignment of splitTopLevel(match[2])){
      const name=/^\s*["`]?([a-z_][\w]*)["`]?\s*=/i.exec(assignment);
      if(name)add(match[1],name[1],privateContext);
      else if(/__DYNAMIC__/.test(assignment)&&(privateContext||match[1].startsWith('hq_media')))errors.add(`unresolved HQ UPDATE columns: ${path}`);
     }
    }
    if(privateContext&&/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE)\s+__DYNAMIC__/i.test(sql))errors.add(`unresolved HQ destination: ${path}`);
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
     if(!resolveSql(argument))errors.add(`unresolved HQ SQL body: ${path}`);
    }
   }
   if(ts.isCallExpression(node)&&isPut(node.expression)&&node.arguments[1]){
    const own=context(node,file),hq=hasHqMediaReference(own)||/hq-templates\/|hq_media/.test(own)||/\/hq-templates\//.test(path);
    if(hq&&structured(node.arguments[1]))errors.add(`structured R2 body requires an explicit separate design: ${path}`);
   }
   ts.forEachChild(node,visit);
  };visit(file);
 }
 return {writers:[...destinations.values()].sort((a,b)=>`${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`)),errors:[...errors].sort()};
}
export function inspectHqMediaWriters(sources:Record<string,string>):Writer[]{return analyze(sources).writers;}
export function auditHqMediaWriters(sources:Record<string,string>,expected:Writer[]):string[]{
 const {writers,errors}=analyze(sources),known=new Set(expected.map(w=>`${w.table}.${w.column}`));
 for(const writer of writers){const key=`${writer.table}.${writer.column}`;if(!known.delete(key))errors.push(`new HQ destination: ${key}`);}
 for(const key of known)errors.push(`removed HQ destination: ${key}`);
 return errors;
}
export function readHqWriterSources(root=join(dirname(fileURLToPath(import.meta.url)),'../../..')){
 const result:Record<string,string>={};
 for(const directory of ['apps/worker/src','packages/db/src']){
  const visit=(path:string)=>{for(const entry of readdirSync(path,{withFileTypes:true})){
   const full=join(path,entry.name);if(entry.isDirectory()){if(!['test-utils','__tests__','__fixtures__','fixtures','client'].includes(entry.name))visit(full);}
   else if(/[.]tsx?$/.test(entry.name)&&!/[.](test|spec)[.]tsx?$/.test(entry.name)&&!entry.name.endsWith('.d.ts'))result[relative(root,full).split('\\').join('/')]=readFileSync(full,'utf8');
  }};visit(join(root,directory));
 }return result;
}
