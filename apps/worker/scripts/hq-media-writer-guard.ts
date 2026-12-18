/** HQの保存関数の追加・変更をレビューへ戻す。migrationの一覧やbytesは生成しない。 */
import ts from 'typescript';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join,posix,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
export type Writer={id:string;digest:string;targets:string[];r2:boolean;readsR2:boolean};
const printer=ts.createPrinter({removeComments:true});
const seed=(path:string,text:string)=>/\/(?:hq-media-(?:upload|library|content|delivery|storage|stream)|banner-jobs)\.ts$/.test(path)
 || path.includes('/hq-templates/') || /packages\/db\/src\/(?:banner-generation|hq-templates|media\/|forms\/(?:definitions|versions))/.test(path)
 || /private\/hq-media|hq-templates\/|\bhq_media\b|\bHqMediaRow\b|\/api\/hq\/(?:media|banners|templates)/.test(text);
function callable(node:ts.Node):node is ts.FunctionDeclaration|ts.FunctionExpression|ts.ArrowFunction|ts.MethodDeclaration{
 return ts.isFunctionDeclaration(node)||ts.isFunctionExpression(node)||ts.isArrowFunction(node)||ts.isMethodDeclaration(node);
}
function label(node:ts.Node,file:ts.SourceFile):string{
 if((ts.isFunctionDeclaration(node)||ts.isFunctionExpression(node)||ts.isMethodDeclaration(node))&&node.name)return node.name.getText(file);
 if(ts.isVariableDeclaration(node.parent))return node.parent.name.getText(file);
 if(ts.isCallExpression(node.parent)){
  const p=node.parent,route=p.arguments.find(ts.isStringLiteralLike);
  if(route)return p.expression.getText(file)+':'+route.text;
 }
 let p:ts.Node|undefined=node.parent;
 while(p && !callable(p))p=p.parent;
 return (p?label(p,file):'module')+'/callback';
}
export function inspectHqMediaWriters(sources:Record<string,string>):Writer[]{
 const parsed=new Map(Object.entries(sources).filter(([p])=>/\.tsx?$/.test(p)&&!/[.](test|spec)[.]tsx?$/.test(p)).map(([path,text])=>[path,ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true)]));
 const watched=new Set([...parsed].filter(([p,f])=>seed(p,f.text)).map(([p])=>p));
 // 参照/鍵/定義を渡すlocal helperを追う。無関係なbilling等の全import閉包へ広げない。
 const pending=[...watched];
 for(let i=0;i<pending.length;i++){
  const path=pending[i],file=parsed.get(path)!;
  const calls=new Set<string>();
  const discover=(n:ts.Node)=>{if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.arguments.some(a=>/media|r2|key|definition|payload|source/i.test(a.getText(file))))calls.add(n.expression.text);ts.forEachChild(n,discover);};discover(file);
  for(const stmt of file.statements){
   if(!ts.isImportDeclaration(stmt)||!ts.isStringLiteral(stmt.moduleSpecifier)||stmt.importClause?.isTypeOnly)continue;
   const bindings=stmt.importClause?.namedBindings;
   if(!bindings||!ts.isNamedImports(bindings)||!bindings.elements.some(e=>!e.isTypeOnly&&calls.has(e.name.text)))continue;
   const spec=stmt.moduleSpecifier.text;if(!spec.startsWith('.'))continue;
   const base=posix.normalize(posix.join(posix.dirname(path),spec.replace(/\.js$/,'')));
   const found=[base+'.ts',base+'/index.ts'].find(p=>parsed.has(p));
   if(found&&!watched.has(found)){watched.add(found);pending.push(found);}
  }
 }
 const writers:Writer[]=[];
 for(const path of [...watched].sort()){
  const file=parsed.get(path)!,ordinals=new Map<string,number>();
  const visit=(node:ts.Node)=>{
   if(callable(node)&&node.body){
    const targets=new Set<string>();let r2=false,readsR2=false,dynamic=false;
    const own=(part:ts.Node)=>{
     if(part!==node && callable(part))return;
     if(ts.isStringLiteralLike(part)||ts.isTemplateExpression(part)){
      const value=ts.isTemplateExpression(part)?part.getText(file):part.text;
      if(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s*\$\{|\bUPDATE\s*\$\{/i.test(value))dynamic=true;
      for(const match of value.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`]?([a-z_][a-z0-9_]*)|\bUPDATE\s+["`]?([a-z_][a-z0-9_]*)["`]?\s+SET\b/gi))targets.add((match[1]??match[2]).toLowerCase());
     }
     if(ts.isPropertyAssignment(part)&&part.name.getText(file)==='sql'&&!ts.isStringLiteralLike(part.initializer)&&!ts.isTemplateExpression(part.initializer))dynamic=true;
     if(ts.isPropertyAccessExpression(part)&&part.name.text==='put')r2=true;
     if(ts.isElementAccessExpression(part)&&ts.isStringLiteralLike(part.argumentExpression)&&part.argumentExpression.text==='put')r2=true;
     if(ts.isCallExpression(part)){
      const name=ts.isPropertyAccessExpression(part.expression)?part.expression.name.text:ts.isIdentifier(part.expression)?part.expression.text:'';
      if(name==='put'||name==='copyHqMediaStream')r2=true;
      if(ts.isPropertyAccessExpression(part.expression)&&['get','head','list','text','arrayBuffer'].includes(name)&&/bucket|IMAGES|r2|object/i.test(part.expression.expression.getText(file)))readsR2=true;
      if(name==='prepare' && part.arguments[0] && !ts.isStringLiteralLike(part.arguments[0]))dynamic=true;
     }
     ts.forEachChild(part,own);
    };own(node);
    if(targets.size||r2||readsR2||dynamic){
     const name=label(node,file),ordinal=ordinals.get(name)??0;ordinals.set(name,ordinal+1);
     writers.push({id:`${path}#${name}${ordinal?':'+ordinal:''}`,digest:createHash('sha256').update(printer.printNode(ts.EmitHint.Unspecified,node,file)).digest('hex'),targets:[...targets].sort().concat(dynamic?['<sql-plan-executor>']:[]),r2,readsR2});
    }
   }
   ts.forEachChild(node,visit);
  };visit(file);
 }
 return writers.sort((a,b)=>a.id.localeCompare(b.id));
}
export function auditHqMediaWriters(sources:Record<string,string>,expected:Writer[]):string[]{
 const actual=inspectHqMediaWriters(sources),known=new Map(expected.map(w=>[w.id,w])),errors:string[]=[];
 // 明示的な定義JSONをR2 putの本文へ渡す経路は、登録済み関数でも認めない。
 for(const writer of actual.filter(w=>w.r2)){
  const [path]=writer.id.split('#'),file=ts.createSourceFile(path,sources[path],ts.ScriptTarget.Latest,true);
  const visit=(n:ts.Node)=>{
   if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='put'){
    const body=n.arguments[1];
    if(body&&ts.isCallExpression(body)&&body.expression.getText(file)==='JSON.stringify')errors.push(`structured R2 body requires an explicit separate design: ${path}`);
   }
   ts.forEachChild(n,visit);
  };visit(file);
 }
 for(const writer of actual){const old=known.get(writer.id);if(!old)errors.push(`new HQ writer: ${writer.id}`);else if(JSON.stringify(writer)!==JSON.stringify(old))errors.push(`changed HQ writer: ${writer.id}`);known.delete(writer.id);}
 for(const id of known.keys())errors.push(`removed HQ writer: ${id}`);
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
