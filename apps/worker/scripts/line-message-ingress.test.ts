import ts from 'typescript';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {matchesLineMessageSaveRoute} from '../src/middleware/line-message-save-routes.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../src/routes');
const payload=/\b(?:messageContent|messageBubbles|onSubmitMessageContent|responseContent)\b/;
/** 登録時のshape/handlerがLINE本文を受け取る新しいHTTP入口を一覧へ戻す。 */
function inspect(path:string,text:string,load=(p:string)=>existsSync(p)?readFileSync(p,'utf8'):'') {
 const file=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true), findings:{method:string;path:string}[]=[];
 const handlers=new Map<string,string>(), imports=new Map<string,{path:string;name:string}>();
 for(const statement of file.statements) {
  if(ts.isFunctionDeclaration(statement)&&statement.name)handlers.set(statement.name.text,statement.getText(file));
  if(ts.isVariableStatement(statement))for(const declaration of statement.declarationList.declarations)if(ts.isIdentifier(declaration.name)&&declaration.initializer)handlers.set(declaration.name.text,declaration.initializer.getText(file));
  if(ts.isImportDeclaration(statement)&&ts.isStringLiteral(statement.moduleSpecifier)&&statement.moduleSpecifier.text.startsWith('.')&&statement.importClause?.namedBindings&&ts.isNamedImports(statement.importClause.namedBindings)){
   const source=resolve(dirname(path),statement.moduleSpecifier.text.replace(/\.js$/,'.ts'));
   for(const name of statement.importClause.namedBindings.elements)imports.set(name.name.text,{path:source,name:(name.propertyName??name.name).text});
  }
 }
 const imported=(name:string)=>{
  const binding=imports.get(name);if(!binding)return handlers.get(name)??'';
  const source=load(binding.path);if(!source)return '';
  const parsed=ts.createSourceFile(binding.path,source,ts.ScriptTarget.Latest,true);
  for(const statement of parsed.statements){
   if(ts.isFunctionDeclaration(statement)&&statement.name?.text===binding.name)return statement.getText(parsed);
   if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(d.name.getText(parsed)===binding.name)return d.initializer?.getText(parsed)??'';
  }
  return '';
 };
 const visit=(node:ts.Node)=>{
  if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&['post','put','patch'].includes(node.expression.name.text)){
   const first=node.arguments[0],route=first&&ts.isStringLiteralLike(first)?first.text:undefined;
   const code=node.arguments.slice(1).map(arg=>ts.isIdentifier(arg)?imported(arg.text):arg.getText(file)).join('\n');
   if(route&&payload.test(code)&&/req\.json|validatedInputBody|inputJsonBoundary/.test(code))findings.push({method:node.expression.name.text.toUpperCase(),path:route});
  }
  ts.forEachChild(node,visit);
 };visit(file);return findings;
}
it('LINE本文を直接受ける保存ルートは共通境界の一覧に登録されている',()=>{
 const findings:{method:string;path:string}[]=[];
 const walk=(dir:string)=>{for(const entry of readdirSync(dir,{withFileTypes:true})){const path=join(dir,entry.name);if(entry.isDirectory())walk(path);else if(entry.name.endsWith('.ts')&&!entry.name.endsWith('.test.ts'))findings.push(...inspect(path,readFileSync(path,'utf8')));}};walk(root);
 expect(findings.filter(route=>!matchesLineMessageSaveRoute(route.method,route.path))).toEqual([]);
});
it('一覧にない本文の保存ルートを追加すると検査対象になり、登録漏れを検出する',()=>{
 const found=inspect('/synthetic.ts',`app.post('/api/new-line-message',inputJsonBoundary({messageContent:['string']}),async c=>{const body=await c.req.json();return save(body.messageContent);});`,()=> '');
 expect(found).toEqual([{method:'POST',path:'/api/new-line-message'}]);expect(matchesLineMessageSaveRoute(found[0].method,found[0].path)).toBe(false);
});
